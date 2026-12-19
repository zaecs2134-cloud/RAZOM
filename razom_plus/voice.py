"""Voice handoff. A secret fragment, a single redemption and no audio files on disk."""
import hashlib
import re
import secrets
from datetime import datetime, timedelta
from urllib import request as http
from urllib.parse import urlsplit
from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import String, DateTime, select, delete
from sqlalchemy.orm import Mapped, mapped_column
import main as m
from main import Base, Db, telegram_bot as tg
from .rooms import now

router = APIRouter()
LIMIT = 2_000_000
DURATION = 30


class Ticket(Base):
    __tablename__ = "rz_voice_tickets"
    digest: Mapped[str] = mapped_column(String(64), primary_key=True)
    reference: Mapped[str] = mapped_column(String(512))
    sender_hash: Mapped[str] = mapped_column(String(64), index=True)
    expires: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)


def digest(s):
    return hashlib.sha256(s.encode()).hexdigest()


def receive(msg):
    if (msg.get("chat") or {}).get("type") != "private":
        return
    chat = str(msg["chat"]["id"])
    voice = msg.get("voice")
    if not voice:
        tg.send_message(chat, "Надішліть сюди голосове до 30 секунд. Скажіть населений пункт, "
                        "потребу та кількість людей без контактів. Для демонстрації використовуйте "
                        "вигадані дані. Чернетку перевірите на сайті.")
        return
    site = tg.SITE_URL.rstrip("/")
    if not site.startswith("https://") or not urlsplit(site).hostname:
        tg.send_message(chat, "Для голосових потрібна налаштована HTTPS адреса сайту. Відкрийте форму RAZOM.")
        return
    ref = voice.get("file_id", "")
    if (not ref or len(ref) > 512 or not 0 < voice.get("duration", 0) <= DURATION
            or voice.get("file_size", 0) > LIMIT):
        tg.send_message(chat, "Запишіть коротше голосове, до 30 секунд і до 2 МБ.")
        return
    secret = secrets.token_urlsafe(32)
    sender = digest(m.JWT_SECRET + ":" + chat)
    with m.SessionLocal() as db:
        db.execute(delete(Ticket).where((Ticket.expires <= now()) | (Ticket.sender_hash == sender)))
        db.add(Ticket(digest=digest(secret), reference=ref, sender_hash=sender,
                      expires=now() + timedelta(minutes=10)))
        db.commit()
    tg.send_message(chat, "Відкрийте чернетку й розпізнайте запис на пристрої. Заявку ще не подано. "
                    "Посилання одноразове, діє 10 хвилин. Нікому його не пересилайте.",
                    site + "/#voice-" + secret)


class Access(BaseModel):
    ticket: str = Field(pattern=r"^[a-zA-Z0-9_-]{43}$")


def download(ref):
    info = tg._api("getFile", {"file_id": ref})
    meta = info["result"]
    path = meta["file_path"]
    if (not re.fullmatch(r"voice/[A-Za-z0-9_-]+\.(?:oga|ogg|opus)", path)
            or meta.get("file_size", 0) > LIMIT):
        raise ValueError("unsupported")
    with http.urlopen("https://api.telegram.org/file/bot" + tg.TOKEN + "/" + path, timeout=12) as response:
        audio = response.read(LIMIT + 1)
    if not audio.startswith(b"OggS") or len(audio) > LIMIT:
        raise ValueError("invalid")
    return audio


@router.post("/voice/redeem")
def redeem(payload: Access, db: Db, request: Request):
    m._limit_anonymous(request, "voice_ticket", 20, 600)
    key = digest(payload.ticket)
    db.execute(delete(Ticket).where(Ticket.expires <= now()))
    ref = db.scalar(select(Ticket.reference).where(Ticket.digest == key))
    if not ref:
        db.commit()
        raise HTTPException(404, "Посилання недійсне. Надішліть голосове ще раз.")
    take = db.execute(delete(Ticket).where(Ticket.digest == key, Ticket.expires > now()))
    db.commit()
    if take.rowcount != 1:
        raise HTTPException(409, "Посилання вже використане.")
    try:
        body = download(ref)
    except Exception:
        raise HTTPException(502, "Не вдалося отримати запис. Надішліть його ще раз.") from None
    return Response(body, media_type="audio/ogg", headers={"Cache-Control": "no-store",
                    "X-Content-Type-Options": "nosniff"})
