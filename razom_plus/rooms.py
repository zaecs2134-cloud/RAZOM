"""Private threads and a separate recipient acknowledgement for each delivery attempt."""
import hashlib
import secrets
from datetime import datetime, timezone
from typing import Literal
from fastapi import APIRouter, BackgroundTasks, HTTPException, Request
from pydantic import BaseModel, Field, ConfigDict
from sqlalchemy import select, update, UniqueConstraint, DateTime, ForeignKey, String, Text
from sqlalchemy.orm import Mapped, mapped_column
from sqlalchemy.exc import IntegrityError
import main as m
from main import Base, Db, CurrentUser, HelpRequest as H, GuestReceipt, Role, User

router = APIRouter()


def now():
    return datetime.now(timezone.utc)


class ThreadMessage(Base):
    __tablename__ = "rz_thread_messages"
    id: Mapped[int] = mapped_column(primary_key=True)
    request_id: Mapped[int] = mapped_column(ForeignKey("help_requests.id"), index=True)
    cycle: Mapped[int]
    author: Mapped[str] = mapped_column(String(16))
    body: Mapped[str] = mapped_column(Text)
    sent_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class Delivery(Base):
    __tablename__ = "rz_delivery_answers"
    __table_args__ = (UniqueConstraint("request_id", "cycle"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    request_id: Mapped[int] = mapped_column(ForeignKey("help_requests.id"), index=True)
    cycle: Mapped[int]
    outcome: Mapped[str] = mapped_column(String(12))
    answered_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    reopened_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    reopened_by: Mapped[int | None] = mapped_column(ForeignKey("users.id"))


class Action(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    action: Literal["read", "send", "answer"] = "read"
    cycle: int | None = Field(default=None, ge=1)
    message: str | None = Field(default=None, min_length=1, max_length=1000)
    outcome: Literal["full", "partial", "none"] | None = None
    before: int | None = Field(default=None, ge=1)


class GuestAction(Action):
    tracking_code: str = Field(min_length=25, max_length=128)


def require_admin(user):
    m.require(user, Role.admin)
    if not user.is_verified:
        raise HTTPException(403, "Потрібен підтверджений адміністратор.")


def current_cycle(db, rid):
    last = db.scalar(select(Delivery).where(Delivery.request_id == rid)
                     .order_by(Delivery.cycle.desc()).limit(1))
    if not last:
        return 1, None
    if last.reopened_at is not None:
        return last.cycle + 1, None
    return last.cycle, last


def alert_problem(rid):
    # No conversation, contact or receipt content is sent to a messenger.
    if m.telegram_bot.enabled():
        with m.SessionLocal() as db:
            chats = list(db.scalars(select(User.telegram_chat_id).where(
                User.role == "admin", User.is_verified.is_(True),
                User.telegram_chat_id.is_not(None))))
        for chat in chats:
            m.telegram_bot.send_message(chat, f"Заявка №{rid} потребує повторної перевірки.",
                                        m.telegram_bot.request_link(rid))


def room(rid, payload, db, req, tasks, user=None, *, device=False):
    writing = payload.action != "read"
    if device:
        m.require_device_access(req, db, rid)
    elif user is None:
        receipt = db.scalar(select(GuestReceipt).where(GuestReceipt.request_id == rid))
        sig = hashlib.sha256(payload.tracking_code.encode()).hexdigest()
        if not receipt or not secrets.compare_digest(sig, receipt.token_sha256):
            m._limit_anonymous(req, "thread_unknown", 30, 600)
            raise HTTPException(404, "Перевірте номер та код заявки.")
    if user is None:
        m._limit_anonymous(req, f"thread_guest_{rid}", 180, 600)
    query = select(H).where(H.id == rid)
    # A reassignment must not advance the cycle between the access check and message retrieval.
    item = db.scalar(query.with_for_update(read=not writing))
    if not item:
        raise HTTPException(404, "Заявку не знайдено.")
    if user is None:
        who = "applicant"
    elif user.role == "applicant" and user.id == item.applicant_id and not db.scalar(
            select(GuestReceipt.id).where(GuestReceipt.request_id == rid)):
        who = "applicant"
    elif user.role == "volunteer" and user.is_verified and item.assigned_volunteer_id == user.id:
        who = "volunteer"
    else:
        raise HTTPException(403, "Цей чат доступний лише заявнику та його волонтеру.")
    cycle, answer = current_cycle(db, rid)
    if writing and cycle != payload.cycle:
        raise HTTPException(409, "Заявка змінилась. Оновіть сторінку.")
    active = item.status in ("assigned", "completed") and item.assigned_volunteer_id is not None
    can_chat = active and (not answer or answer.outcome != "full")
    can_answer = who == "applicant" and item.status == "completed" and not answer
    if payload.action == "send":
        m._limit_anonymous(req, f"thread_{who}_{rid}", 25, 60)
        if not can_chat:
            raise HTTPException(409, "Чат зараз закрито.")
        if not payload.message:
            raise HTTPException(422, "Введіть повідомлення.")
        db.add(ThreadMessage(request_id=rid, cycle=cycle, author=who, body=payload.message))
        db.flush()
    if payload.action == "answer":
        if who != "applicant":
            raise HTTPException(403, "Відповідь надає заявник.")
        if not can_answer:
            raise HTTPException(409, "Відповідь уже збережена або волонтер ще працює.")
        if not payload.outcome:
            raise HTTPException(422, "Виберіть результат.")
        answer = Delivery(request_id=rid, cycle=cycle, outcome=payload.outcome)
        db.add(answer)
        try:
            db.flush()
        except IntegrityError:
            db.rollback()
            raise HTTPException(409, "Відповідь уже збережено.") from None
        can_chat, can_answer = active and payload.outcome != "full", False
        if payload.outcome != "full":
            tasks.add_task(alert_problem, rid)
    msgs = []
    if active:
        stmt = select(ThreadMessage).where(ThreadMessage.request_id == rid, ThreadMessage.cycle == cycle)
        if payload.before and not writing:
            stmt = stmt.where(ThreadMessage.id < payload.before)
        msgs = list(db.scalars(stmt.order_by(ThreadMessage.id.desc()).limit(51)))
    result = {"cycle": cycle, "role": who, "status": item.status, "can_chat": can_chat,
              "can_answer": can_answer, "outcome": answer.outcome if answer else None,
              "has_older": len(msgs) > 50,
              "messages": [{"id": x.id, "role": x.author, "text": x.body, "at": x.sent_at}
                            for x in reversed(msgs[:50])]}
    if writing:
        db.commit()
    return result


@router.post("/device/{rid}/room")
def device_room(rid: int, payload: Action, db: Db, request: Request, background_tasks: BackgroundTasks):
    return room(rid, payload, db, request, background_tasks, device=True)


@router.post("/guest/{rid}/room")
def guest_room(rid: int, payload: GuestAction, db: Db, request: Request, background_tasks: BackgroundTasks):
    return room(rid, payload, db, request, background_tasks)


@router.post("/requests/{rid}/room")
def member_room(rid: int, payload: Action, user: CurrentUser, db: Db, request: Request,
                background_tasks: BackgroundTasks):
    return room(rid, payload, db, request, background_tasks, user)


@router.get("/admin/answers")
def follow_up(user: CurrentUser, db: Db):
    require_admin(user)
    stmt = (select(Delivery, H.city, H.category).join(H, H.id == Delivery.request_id)
            .where(Delivery.reopened_at.is_(None), H.status == "completed")
            .order_by((Delivery.outcome == "full").asc(), Delivery.answered_at.desc()))
    return [{"id": a.id, "request_id": a.request_id, "outcome": a.outcome, "city": city,
             "category": cat, "at": a.answered_at} for a, city, cat in db.execute(stmt.limit(250))]


@router.post("/admin/answers/{aid}/reopen")
def reopen(aid: int, user: CurrentUser, db: Db, background_tasks: BackgroundTasks):
    require_admin(user)
    a = db.get(Delivery, aid)
    if not a:
        raise HTTPException(404)
    if a.outcome == "full":
        raise HTTPException(409, "Допомогу отримано повністю.")
    rid = a.request_id
    touched = db.execute(update(H).where(H.id == rid, H.status == "completed")
                         .values(status="new", assigned_volunteer_id=None))
    flagged = db.execute(update(Delivery).where(Delivery.id == aid, Delivery.reopened_at.is_(None))
                         .values(reopened_at=now(), reopened_by=user.id))
    if touched.rowcount != 1 or flagged.rowcount != 1:
        db.rollback()
        raise HTTPException(409, "Цю відповідь вже опрацьовано.")
    db.commit()
    background_tasks.add_task(m.telegram_bot.notify_volunteers_visible, rid)
    return {"status": "new", "request_id": rid}
