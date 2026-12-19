"""Only explicitly published, recently verified public facilities. No join with requests."""
from datetime import datetime, timedelta, timezone
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field, ConfigDict
from sqlalchemy import select, DateTime, String, Float, ForeignKey, update
from sqlalchemy.orm import mapped_column, Mapped
from main import Base, CurrentUser, Db
from .rooms import require_admin, now

router = APIRouter()
DAYS = 30


class AidPoint(Base):
    __tablename__ = "rz_aid_points"
    id: Mapped[int] = mapped_column(primary_key=True)
    title: Mapped[str] = mapped_column(String(120))
    city: Mapped[str] = mapped_column(String(90))
    address: Mapped[str] = mapped_column(String(200))
    hours: Mapped[str] = mapped_column(String(150))
    services: Mapped[str] = mapped_column(String(500))
    lat: Mapped[float] = mapped_column(Float)
    lng: Mapped[float] = mapped_column(Float)
    active: Mapped[bool] = mapped_column(default=False)
    confirmed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    editor_id: Mapped[int] = mapped_column(ForeignKey("users.id"))
    revision: Mapped[int] = mapped_column(default=1)


class PointInput(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid", allow_inf_nan=False)
    title: str = Field(min_length=2, max_length=120)
    city: str = Field(min_length=2, max_length=90)
    address: str = Field(min_length=2, max_length=200)
    hours: str = Field(min_length=2, max_length=150)
    services: str = Field(min_length=2, max_length=500)
    lat: float = Field(ge=-90, le=90)
    lng: float = Field(ge=-180, le=180)
    publish: bool = Field(strict=True, default=False)
    revision: int = Field(default=0, ge=0)


def point(p, admin=False):
    dt = p.confirmed_at
    if dt and not dt.tzinfo:
        dt = dt.replace(tzinfo=timezone.utc)
    end = dt + timedelta(days=DAYS) if dt else None
    data = {k: getattr(p, k) for k in ("id", "title", "city", "address", "hours", "services", "lat", "lng")}
    data.update(confirmed_at=dt, expires_at=end)
    if admin:
        data.update(revision=p.revision, visible=bool(p.active and end and end > now()))
    return data


@router.get("/points")
def published(db: Db):
    stmt = select(AidPoint).where(AidPoint.active.is_(True),
                    AidPoint.confirmed_at > now() - timedelta(days=DAYS)).order_by(AidPoint.city, AidPoint.title)
    return [point(p) for p in db.scalars(stmt)]


@router.get("/admin/points")
def list_points(user: CurrentUser, db: Db):
    require_admin(user)
    return [point(p, True) for p in db.scalars(select(AidPoint).order_by(AidPoint.city, AidPoint.title))]


def fields(data, user):
    return dict(**data.model_dump(exclude={"publish", "revision"}), active=data.publish,
                confirmed_at=now() if data.publish else None, editor_id=user.id)


@router.post("/admin/points", status_code=201)
def add(data: PointInput, user: CurrentUser, db: Db):
    require_admin(user)
    item = AidPoint(**fields(data, user))
    db.add(item)
    db.commit()
    return point(item, True)


@router.patch("/admin/points/{pid}")
def edit(pid: int, data: PointInput, user: CurrentUser, db: Db):
    require_admin(user)
    r = db.execute(update(AidPoint).where(AidPoint.id == pid, AidPoint.revision == data.revision)
                   .values(**fields(data, user), revision=data.revision + 1))
    if r.rowcount != 1:
        raise HTTPException(409, "Дані точки змінилися. Оновіть мапу.")
    db.commit()
    return point(db.get(AidPoint, pid), True)


@router.delete("/admin/points/{pid}")
def remove(pid: int, revision: int, user: CurrentUser, db: Db):
    require_admin(user)
    r = db.execute(update(AidPoint).where(AidPoint.id == pid, AidPoint.revision == revision)
                   .values(active=False, revision=revision + 1, editor_id=user.id))
    if r.rowcount != 1:
        raise HTTPException(409, "Оновіть список пунктів.")
    db.commit()
    return {"hidden": True}
