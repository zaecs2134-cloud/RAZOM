"""A small supervised intent classifier and a read-only constrained request planner."""
import math
import re
from collections import Counter
from typing import Literal
from fastapi import APIRouter, Request
from pydantic import BaseModel, Field, ConfigDict
from sqlalchemy import select
import main as m
from main import CurrentUser, Db, Role, Resource, HelpRequest, GuestReceipt
from razom_features import CITY_COORDS, city_key
from .rooms import require_admin

router = APIRouter()

# Synthetic labelled examples. No user questions or descriptions are retained for training.
EXAMPLES = {
    "food": ["продукти харчування", "продуктові набори продуктових наборів", "питна вода води воду",
             "їжа їжі їжу", "продуктів", "харчі харчових пакунків", "хліб крупа консерви молоко суміш", "їжу продуктовий набір",
             "food grocery groceries water bread food packages", "woda wodę jedzenie żywność paczki żywnościowe"],
    "medicine": ["ліки медикаменти ліків медикаментів", "аптека аптечки медичні засоби", "інсулін таблетки",
                 "medicine medication pharmacy insulin", "leki leku apteka apteczka"],
    "evacuation": ["евакуація евакуації евакуювати евакуюватися", "вивезти виїхати виїзд",
                   "перевезти транспорт машина водій автомобіль авто", "evacuate evacuation transport", "ewakuacja ewakuacji wyjazd"],
    "other": ["ковдри одяг теплі речі взуття", "підгузки засоби гігієни", "зарядка ліхтарі генератор",
              "blankets clothes hygiene", "ubrania koce odzież"]
}


def grams(s):
    return Counter(t[i:i+n] for word in re.findall(r"[^\W\d_]+", s.casefold()) if len(word) >= 3
                   for t in ["^" + word + "$"] for n in (3, 4) for i in range(len(t) - n + 1))


corpus = [(cat, grams(t)) for cat, examples in EXAMPLES.items() for t in examples]
df = Counter(k for cat, row in corpus for k in row)
idf = {k: math.log((len(corpus) + 1) / (v + 1)) + 1 for k, v in df.items()}


def vector(bag):
    w = {k: (1 + math.log(count)) * idf[k] for k, count in bag.items() if k in idf}
    norm = math.sqrt(sum(x*x for x in w.values())) or 1
    return {k: v/norm for k, v in w.items()}


model = [(cat, vector(row)) for cat, row in corpus]


def intent(s):
    bag = grams(re.sub(r"\b(?:покаж\w*|критич\w*|термінов\w*|потріб\w*|допомог\w*|люд\w*|заяв\w*|мої\w*|ресурс\w*|хто|кому|підход\w*)\b", " ", s.casefold()))
    q = vector(bag)
    # Cosine nearest labelled example, abstain when evidence is weak.
    scores = [(sum(v*q.get(k, 0) for k,v in vec.items()), cat)
              for cat,vec in model if len(vec.keys() & q.keys()) >= 3]
    sim, cat = max(scores, default=(0, None))
    return cat if sim >= 0.32 else None


ALIASES = {"броварах":"бровари","броварів":"бровари","києві":"київ","києва":"київ",
           "львові":"львів","одесі":"одеса","харкові":"харків","дніпрі":"дніпро",
           "білій церкві":"біла церква","вінниці":"вінниця","чернігові":"чернігів",
           "kijów":"київ","brovary":"бровари","kyiv":"київ","lviv":"львів"}
WORDS = {s: i+1 for i, words in enumerate(("один одна однієї one jeden", "дві два двоє двох two dwie dwóch",
        "три троє трьох three trzy", "чотири четверо чотирьох four cztery", "п'ять п'ятеро п'ятьох five pięć",
        "шість шестеро шістьох six", "сім семеро сімох seven", "вісім восьмеро eight",
        "дев'ять nine", "десять ten")) for s in words.split()}


def detect_city(s, names=()):
    s = city_key(s)
    places = dict.fromkeys(CITY_COORDS)
    places.update({city_key(x): None for x in names})
    places.update(ALIASES)
    for c in sorted(places, key=len, reverse=True):
        if len(c) > 1 and re.search(r"(?<!\w)" + re.escape(c) + r"(?!\w)", s):
            return ALIASES.get(c,c)
    return ""


def quantity(s, suffix):
    match = re.search(r"\b([0-9]{1,3}|[^\W\d_]+(?:'[^\W\d_]+)?)\s+(?:" + suffix + ")",
                      s.casefold().replace("’","'"))
    if match:
        n = match[1]
        return int(n) if n.isdigit() else WORDS.get(n)


class Draft(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    text: str = Field(min_length=2, max_length=2000)


@router.post("/draft")
def draft(data: Draft, request: Request):
    m._limit_anonymous(request, "voice_draft", 15, 600)
    n = quantity(data.text, "люд|ос[іо]б|чоловік|people|persons|osób")
    return {"category": intent(data.text), "city": detect_city(data.text).title(),
            "people_count": n if n and 1 <= n <= 100 else None}


class Question(Draft):
    city: str = Field(default="", max_length=100)
    category: Literal["", "food", "evacuation", "medicine", "other", "all"] = ""
    text: str = Field(min_length=2, max_length=450)


@router.post("/assistant")
def recommend(data: Question, user: CurrentUser, db: Db, request: Request):
    m.require(user, Role.volunteer, Role.admin, verified=True)
    if user.role == "admin":
        require_admin(user)
    m._limit_anonymous(request, f"assistant_{user.id}", 30, 300)
    s = data.text.lower()
    stock = list(db.scalars(select(Resource).where(Resource.owner_id == user.id, Resource.quantity > 0)))
    # Always filter at the database. Even an administrator cannot recommend pending guest requests.
    pending = select(GuestReceipt.request_id).where(GuestReceipt.reviewed_at.is_(None))
    stmt = select(HelpRequest).where(HelpRequest.status == "new", HelpRequest.assigned_volunteer_id.is_(None),
                                    HelpRequest.id.not_in(pending))
    cat = data.category or intent(s)
    if cat and cat != "all":
        stmt = stmt.where(HelpRequest.category == cat)
    rows = list(db.scalars(stmt.order_by(HelpRequest.created_at, HelpRequest.id).limit(1001)))
    truncated = len(rows)>1000
    rows = rows[:1000]
    city = city_key(data.city) or detect_city(s, [x.city for x in rows])
    if not city and re.search(r"\b(?:у|в|для міста|місто|in|w)\s+(?!мене\b|черзі\b|наявності\b|авто\b|запасі\b)[^\W\d_]{3,}", s):
        return {"clarify": "Вкажіть населений пункт в окремому полі, щоб я не помилився.", "items": []}
    if city:
        rows = [x for x in rows if city_key(x.city) == city]
    urgent = bool(re.search(r"термінов|критич|urgent|piln", s))
    mine = bool(re.search(r"мої[мх]? ресурс|мій склад|моєму складі|мій запас|моїх запас|my stock",s))
    capacity = quantity(s, "продуктов|набор|комплект|пакун|пакет|люд|ос[іо]б|місц|kits|people|pacz")
    if not cat and not (urgent or city or mine or capacity or
             re.search("допомог|заяв|черг|кому|пріоритет|help|request|pomóc|водій|машин|авто",s)):
        return {"clarify": "Запитайте про місто, категорію, термінові заявки або мої ресурси.", "items": []}
    picks = []
    for x in rows:
        a = m.ai_service.analyze(description=x.description, category=x.category, urgency=x.urgency,
                people_count=x.people_count, vulnerable=x.vulnerable_people, created_at=x.created_at)
        if urgent and a.tier not in ("critical", "high"):
            continue
        kinds = "transport" if x.category == "evacuation" else x.category
        matching = any(r.category == kinds and city_key(r.city)==city_key(x.city) for r in stock)
        if mine and not matching:
            continue
        picks.append((m.ai_service.TIER_ORDER[a.tier], -a.score, not matching, x.id, x, a))
    left, items = capacity, []
    for _, _, unmatched, _, x, a in sorted(picks):
        fits = left is None or x.people_count <= left
        if fits and left is not None:
            left -= x.people_count
        items.append({"id": x.id, "category": x.category, "city": x.city, "people_count": x.people_count,
                     "tier": a.tier, "matching_stock": not unmatched, "fits": fits})
        if len(items) == 8:
            break
    return {"category": None if cat=="all" else cat, "city": city.title(), "capacity": capacity,
            "left": left, "total": len(picks), "urgent": urgent, "stock_only": mine, "items": items,
            "truncated": truncated}
