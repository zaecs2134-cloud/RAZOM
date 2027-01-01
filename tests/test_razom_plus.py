"""Run via python -m pytest on an isolated copy. Only fabricated data, no API keys."""
import os
import hashlib
import secrets
from datetime import timedelta

os.environ["DATABASE_URL"] = "sqlite://"
os.environ["JWT_SECRET"] = secrets.token_hex(36)
os.environ["TELEGRAM_BOT_TOKEN"] = ""
os.environ["GEMINI_API_KEY"] = ""

import jwt
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool
import main as m
from razom_plus import voice, rooms


@pytest.fixture()
def state(monkeypatch):
    eng=create_engine("sqlite://", connect_args={"check_same_thread":False},poolclass=StaticPool)
    monkeypatch.setattr(m,"engine",eng)
    monkeypatch.setattr(m,"SessionLocal",sessionmaker(eng,expire_on_commit=False))
    monkeypatch.setattr(m.telegram_bot,"TOKEN","")
    monkeypatch.setenv("GEMINI_API_KEY","")
    m._guest_rates.clear()
    with TestClient(m.app) as c:
        with m.SessionLocal() as db:
            auth={}
            for name,role in [('admin','admin'),('a','applicant'),('v','volunteer'),('b','applicant'),
                              ('w','volunteer'),('pending','volunteer'),('inactive','admin')]:
                u=m.User(full_name=name,email=name+'@example.org',role=role,
                    password_hash='unusable',is_verified=name not in ('pending','inactive'))
                db.add(u);db.flush()
                auth[name]={"Authorization":"Bearer "+jwt.encode({"sub":str(u.id),"exp":rooms.now()+timedelta(hours=1)},m.JWT_SECRET,algorithm="HS256")}
            db.commit()
        yield c,auth
    eng.dispose()


def guest(c,**args):
    data=dict(city="Бровари",category="food",description="Вигаданий опис без контактів https://example.org",
              consent=True,people_count=3,chat_only=True,address="вул. Тестова, 10")
    return c.post("/public/requests",json={**data,**args})


def submit(c,h,complete=False):
    body=guest(c).json()
    i=body['request_id']
    assert c.patch(f"/admin/guest-requests/{i}/review",headers=h["admin"]).status_code==200
    assert c.post(f"/requests/{i}/claim",headers=h["v"]).status_code==200
    if complete:assert c.post(f"/requests/{i}/complete",headers=h["v"]).status_code==200
    return i,{"tracking_code":body["tracking_code"],"cycle":1}


def test_chat_only(state):
    c,h=state
    assert guest(c,chat_only=False).status_code==422
    assert guest(c,chat_only=False,phone=".......").status_code==422
    i=guest(c,address="Тестова 17",phone="+380000000000").json()["request_id"]
    r=c.get(f"/requests/{i}",headers=h['admin'])
    assert r.json()['address'] == 'Тестова 17' and '+380' not in r.text and 'чаті' in r.json()['phone']


def test_isolated_chat(state):
    c,h=state
    i,g=submit(c,h)
    path=f"/plus/guest/{i}/room"
    member=f"/plus/requests/{i}/room"
    result=c.post(path,json={**g,"action":"send","message":"Тестове повідомлення"})
    assert result.status_code==200 and "no-store" in result.headers['cache-control']
    for name in ('w','a','b','admin','pending'):
        assert c.post(member,json={},headers=h[name]).status_code==403
    assert c.post(member,json={}).status_code==401
    assert c.post(path,json={**g,"tracking_code":"wrong"*8}).status_code==404
    assert c.post(path,json={**g,"author":"volunteer","action":"send","message":"OK"}).status_code==422
    assert c.post(path,json={**g,"action":"send","message":"   "}).status_code==422
    assert c.post(member,headers=h["v"],json={"action":"send","message":"Привіт","cycle":1}).status_code==200
    view=c.post(path,json=g)
    assert [x["role"] for x in view.json()["messages"]]==["applicant","volunteer"]
    assert all(x not in view.text for x in ('tracking_code','@example.org','phone','user_id'))
    assert c.post(path,json={**g,"action":"answer","outcome":"full"}).status_code==409


def test_feedback_full(state):
    c,h=state
    i,g=submit(c,h,True)
    path=f"/plus/guest/{i}/room"
    body={**g,"action":"answer","outcome":"full"}
    assert c.post(f"/plus/requests/{i}/room",headers=h["v"],json={"cycle":1,"action":"answer","outcome":"full"}).status_code==403
    assert c.post(path,json=body).json()['can_chat'] is False
    assert c.post(path,json=body).status_code==409
    assert c.post(path,json={**g,"action":"send","message":"ok"}).status_code==409
    assert c.get("/plus/admin/answers",headers=h["v"]).status_code==403
    a=c.get("/plus/admin/answers",headers=h["admin"]).json()[0]
    assert c.post('/plus/admin/answers/%s/reopen'%a["id"],headers=h["admin"]).status_code==409


@pytest.mark.parametrize("what",["partial","none"])
def test_follow_up_and_reassignment(state,what):
    c,h=state
    i,g=submit(c,h,True)
    guest_path=f"/plus/guest/{i}/room"
    private=f"/plus/requests/{i}/room"
    c.post(guest_path,json={**g,"action":"send","message":"Приватна розмова"})
    assert c.post(guest_path,json={**g,"action":"answer","outcome":what}).status_code==200
    a=c.get("/plus/admin/answers",headers=h["admin"]).json()[0]
    url='/plus/admin/answers/%s/reopen'%a["id"]
    assert c.post(url,headers=h["v"]).status_code==403
    assert c.post(url,headers=h["admin"]).status_code==200
    assert c.post(url,headers=h["admin"]).status_code==409
    assert c.post(f"/requests/{i}/claim",headers=h["w"]).status_code==200
    assert c.post(private,headers=h["v"],json={}).status_code==403
    assert c.post(private,headers=h["w"],json={}).json()['messages']==[]
    assert c.post(guest_path,json={**g,"action":"send","message":"Старий екран"}).status_code==409
    assert c.post(f"/requests/{i}/complete",headers=h['w']).status_code==200
    assert c.post(guest_path,json={**g,"cycle":2,"action":"answer","outcome":"full"}).status_code==200


def test_account_applicant(state):
    c,h=state
    i=c.post('/requests',headers=h['a'],json=dict(title="Продукти",description="Вигадана потреба",
          city="Бровари",address="Вигадана",phone="00000000",category="food",urgency=3,people_count=2)).json()['id']
    c.post(f'/requests/{i}/claim',headers=h['v'])
    mpath=f"/plus/requests/{i}/room"
    assert c.post(mpath,json={},headers=h['b']).status_code==403
    assert c.post(mpath,json={},headers=h['a']).json()['can_chat']
    assert c.post(f'/plus/guest/{i}/room',json={'tracking_code':'x'*43}).status_code==404
    assert c.get('/requests?status=assigned',headers=h['w']).json()==[]
    assert c.post(f"/requests/{i}/complete",headers=h['v']).status_code==200
    assert c.post(mpath,json={'action':'answer','outcome':'partial','cycle':1},headers=h['a']).status_code==200


def test_helper_and_capacity(state):
    c,h=state
    query={"text":"Маю 2 продуктових набори у Броварах"}
    def ask(name='v',body=None):return c.post('/plus/assistant',headers=h[name],json=body or query)
    for name in ('pending','a','inactive'):
        assert ask(name).status_code==403
    ids=[guest(c,urgency=u,people_count=k).json()['request_id'] for u,k in [(3,1),(5,4)]]
    assert ask('admin').json()['items']==[]
    for i in ids:c.patch(f"/admin/guest-requests/{i}/review",headers=h["admin"])
    response=ask();r=response.json()
    assert r['category']=='food' and r['city']=='Бровари' and r['capacity']==2
    assert r['items'][0]['id']==ids[1] and not r['items'][0]['fits'] and r['left']==1
    assert 'Вигаданий' not in response.text and 'phone' not in response.text
    assert not ask(body={'text':'Кому підходять мої ресурси?'}).json()['items']
    c.post('/resources',json={'name':'Тест', 'category':'food','city':'Бровари','unit':'шт','quantity':2},headers=h['v'])
    assert ask(body={'text':'Кому підходять мої ресурси?'}).json()['items'][0]['matching_stock']
    assert ask(body={'text':'Термінові заявки'}).json()['total']==1
    assert ask(body={'text':'Термінові заявки','city':'Львів'}).json()['total']==0
    assert ask(body={'text':'Термінові заявки у Фантазії'}).json()['clarify']
    assert len(c.get('/queues',headers=h['v']).json()['by_time'])==2


@pytest.mark.parametrize("text,category,n",[
    ("Бровари. Потрібні продукти для трьох людей.","food",3),
    ("Ліки для 2 людей у Броварах","medicine",2),
    ("Evacuation in Brovary for three people","evacuation",3),
    ("Brovary, proszę o leki dla dwóch osób","medicine",2)])
def test_draft_has_no_side_effects(state,text,category,n):
    c,h=state
    assert c.post('/plus/draft',json={'text':text}).json()==dict(category=category,city='Бровари',people_count=n)
    assert not c.get('/admin/guest-requests/pending',headers=h['admin']).json()


def test_no_directory_endpoints_or_table(state):
    c, h = state
    assert 'rz_aid_points' not in m.Base.metadata.tables
    assert c.get('/plus/points').status_code == 404
    for method, url in [('GET', '/plus/admin/points'), ('POST', '/plus/admin/points'),
                        ('PATCH', '/plus/admin/points/1'), ('DELETE', '/plus/admin/points/1')]:
        assert c.request(method, url, headers=h['admin']).status_code == 404


def test_request_map_without_directory(state):
    c, h = state
    html = c.get('/').text
    js = c.get('/plus/static/plus.js').text
    for marker in ('rzPublic', 'rzLayer', 'rzOpen', 'rzAllPoints', 'Пункти допомоги',
                   'Керувати пунктами допомоги', '/plus/points', '/plus/admin/points', 'attachMap('):
        assert marker not in html + js
    assert 'data.points.forEach(addPoint)' in html
    assert 'id="mapCategory"' in html and 'value="evacuation"' in html
    for role in ('admin', 'v'):
        assert c.get('/geography', headers=h[role]).status_code == 200


def test_voice_private_single_use(state,monkeypatch):
    c,h=state
    replies=[]
    monkeypatch.setattr(voice.tg,'SITE_URL','https://example.org/')
    monkeypatch.setattr(voice.tg,'send_message',lambda *a:replies.append(a))
    monkeypatch.setattr(voice,'download',lambda x:b'OggStest')
    msg={'voice':{'file_id':'test_id','duration':12},'chat':{'id':42,'type':'private'}}
    m.telegram_bot.handle_update({'message':{**msg,'chat':{'type':'group','id':43}}})
    assert not replies
    m.telegram_bot.handle_update({'message':msg})
    ticket=replies[0][2].split('#voice-')[-1]
    assert 'test_id' not in replies[0][2] and len(ticket)==43
    with m.SessionLocal() as db:
        row=db.scalar(select(voice.Ticket))
        assert row.digest==hashlib.sha256(ticket.encode()).hexdigest()
    url='/plus/voice/redeem'
    assert c.post(url,json={'ticket':'z'*43}).status_code==404
    sent=c.post(url,json={'ticket':ticket})
    assert sent.content==b'OggStest' and sent.headers['content-type']=='audio/ogg'
    assert c.post(url,json={'ticket':ticket}).status_code==404
    assert not c.get('/admin/guest-requests/pending',headers=h['admin']).json()


def test_voice_limits_and_expiry(state,monkeypatch):
    c,h=state
    replies=[]
    monkeypatch.setattr(voice.tg,'SITE_URL','https://example.org')
    monkeypatch.setattr(voice.tg,'send_message',lambda *a:replies.append(a))
    msg={'voice':{'file_id':'test_id','duration':60},'chat':{'id':77,'type':'private'}}
    voice.receive(msg)
    assert len(replies[-1])==2
    msg['voice']['duration']=10
    voice.receive(msg);secret=replies[-1][2].split('#voice-')[-1]
    with m.SessionLocal() as db:
        row=db.scalar(select(voice.Ticket))
        row.expires=rooms.now()-timedelta(seconds=1)
        db.commit()
    assert c.post('/plus/voice/redeem',json={'ticket':secret}).status_code==404


def test_frontend_and_assets(state):
    c,h=state
    html=c.get('/').text
    assert html.count('id="geoMap"')==1 and '/plus/static/plus.js' in html
    for f in ['plus.js','plus.css','worker.js','transformers.min.js','leaflet.js','leaflet.css']:
        assert c.get('/plus/static/'+f).status_code==200
    assert c.get('/plus/static/voice.py').status_code==404
    assert c.get('/plus/static/.env').status_code==404



def test_translation_asset_policy(state):
    client, _ = state
    script = client.get('/plus/static/translation.js')
    assert script.status_code == 200
    assert 'javascript' in script.headers['content-type']
    policy = script.headers['content-security-policy']
    assert "default-src 'none'" in policy and "'unsafe-eval'" not in policy
    assert "worker-src 'none'" in policy
    assert 'https://cdn.jsdelivr.net/npm/@browsermt/' in policy
    assert 'https://storage.googleapis.com/storage/v1/b/moz-fx-translations-data' in policy
    assert script.headers['referrer-policy'] == 'no-referrer'
    assert '/plus/static/translation.js' in client.get('/plus/static/plus.js').text


def test_translation_worker_guards():
    """Run the real worker in Node with every download intercepted. No model or API key needed."""
    from pathlib import Path
    import shutil
    import subprocess

    node = shutil.which('node')
    if not node:
        pytest.skip('JavaScript checks require Node.js')
    script = Path(__file__).resolve().parents[1] / 'razom_plus' / 'assets' / 'translation.js'
    subprocess.run([node, '--input-type=module', '-e', """
        import assert from 'node:assert/strict';
        import {readFileSync} from 'node:fs';
        import {runInNewContext} from 'node:vm';
        const calls = [], events = [];
        const ctx = {
            self: {}, postMessage: e => events.push(e), performance,
            fetch: async (url, options) => {
                calls.push({url,options});
                return {ok:true,arrayBuffer:async()=>new ArrayBuffer(1)};
            }
        };
        runInNewContext(readFileSync(process.argv[1], 'utf8'), ctx);
        async function check(from, to, reason){
            await ctx.self.onmessage({data:{from,to,text:'fixture-private-text'}});
            assert.equal(events.at(-1).failed,true);
            assert.equal(events.at(-1).reason,reason);
        }
        await check('uk','uk','pair');
        await check('uk','xx','pair');
        assert.equal(calls.length,0);
        await check('pl','uk','integrity');
        assert.equal(calls.length,2);
        for(const {url,options} of calls){
            assert.ok(url.startsWith('https://cdn.jsdelivr.net/npm/@browsermt/'));
            assert.equal(options.credentials,'omit');
            assert.equal(options.body,undefined);
        }
        assert.ok(!JSON.stringify([events,calls]).includes('fixture-private-text'));
    """, str(script)], check=True, timeout=15)


DEVICE = {"X-RAZOM-Device": "1"}
LIST = "/public/device/requests"


def remembered(c, **values):
    body = dict(city="Бровари", category="food", description="Потрібні три продуктові набори.",
                consent=True, people_count=3, chat_only=True, remember_device=True,
                address="  вул. Вигадана, 10  ")
    return c.post("/public/requests", headers=DEVICE, json={**body, **values})


def test_delivery_address_visibility(state):
    c, h = state
    for addr in ("", "    ", "....", "1234", "а"):
        assert guest(c, address=addr).status_code == 422
    result = remembered(c)
    assert result.status_code == 201
    rid = result.json()["request_id"]
    detail = f"/requests/{rid}"
    for path in ("/requests", "/queues"):
        listed = c.get(path, headers=h["v"])
        assert listed.status_code == 200 and 'Вигадана' not in listed.text
    assert c.get(detail, headers=h["v"]).status_code == 403
    assert c.get(detail, headers=h["admin"]).json()["address"] == "вул. Вигадана, 10"
    assert c.post(detail+"/claim", headers=h["v"]).json()["address"] == "вул. Вигадана, 10"
    assert c.get(detail, headers=h["w"]).status_code == 403
    assert c.get(detail, headers=h["v"]).json()["phone"] == "Зв’язок у чаті"
    assert guest(c, chat_only=False, address="", phone="000000000").status_code == 201


def test_multiple_requests_isolated_and_revocable(state):
    _, h = state
    with TestClient(m.app, base_url="https://testserver") as c, TestClient(m.app, base_url="https://testserver") as other:
        first = remembered(c)
        a = first.json()["request_id"]
        code = first.json()["tracking_code"]
        cookie = first.headers["set-cookie"].lower()
        assert all(x in cookie for x in ("__host-", "httponly", "samesite=strict", "secure", "max-age=2592000", "path=/"))
        key = c.cookies.get(m._DEVICE_COOKIE)
        with m.SessionLocal() as db:
            assert db.scalar(select(m.GuestDeviceAccess.device_hash)) == hashlib.sha256(key.encode()).hexdigest()
        b = remembered(c, chat_only=False, phone="000000000").json()["request_id"]
        assert c.cookies.get(m._DEVICE_COOKIE) == key
        assert c.get(LIST).status_code == 403
        assert other.get(LIST, headers=DEVICE).json() == []
        third = remembered(other, chat_only=False, phone="000000000").json()["request_id"]
        assert [x["request_id"] for x in other.get(LIST, headers=DEVICE).json()] == [third]
        assert remembered(c, remember_device=False).status_code == 201
        resp = c.get(LIST, headers=DEVICE)
        assert [x["request_id"] for x in resp.json()] == [b, a]
        assert "no-store" in resp.headers["cache-control"]
        assert all(set(x) == {"request_id","city","status","category","created_at","needs_review"} for x in resp.json())
        assert not any(x in resp.text for x in ("Вигадана",code,key,"0000000000","набори"))
        room = f"/plus/device/{a}/room"
        assert other.post(room, headers=DEVICE, json={}).status_code == 404
        assert c.post(room, headers={**DEVICE,"Sec-Fetch-Site":"cross-site"}, json={}).status_code == 403
        assert c.post(f"/plus/guest/{a}/room", json={"tracking_code":"bad"*12}).status_code==404
        assert c.post(f"/requests/{a}/claim", headers=h["v"]).status_code==200
        msg = dict(message="Зустрінемось біля входу", action="send",cycle=1)
        assert c.post(room, headers=DEVICE, json=msg).json()["messages"][0]["text"] == msg['message']
        assert c.post(f"/requests/{a}/complete", headers=h["v"]).status_code == 200
        assert c.post(room, headers=DEVICE, json={"action":"answer","cycle":1,"outcome":"full"}).json()["outcome"]=="full"
        assert c.delete(LIST, headers={**DEVICE,"Sec-Fetch-Site":"same-site"}).status_code == 403
        assert c.delete(LIST, headers=DEVICE).status_code == 200
        assert not c.cookies.get(m._DEVICE_COOKIE)
        assert c.get(LIST, headers=DEVICE).json() == []
        assert c.post(room, headers={**DEVICE,"cookie":f"{m._DEVICE_COOKIE}={key}"}, json={}).status_code == 404
        assert other.get(LIST,headers=DEVICE).json()[0]["request_id"] == third
        assert other.post("/public/requests/status",json={"request_id":a,"tracking_code":code}).status_code == 200
        assert other.post(f"/plus/guest/{a}/room",json={"tracking_code":code}).json()["outcome"] == "full"


def test_remember_only_by_choice_and_expiry(state):
    c, _ = state
    assert "set-cookie" not in guest(c).headers
    assert guest(c,remember_device=True).status_code == 403
    assert guest(c,remember_device="true").status_code == 422
    with TestClient(m.app, base_url="https://testserver") as user:
        user.cookies.set(m._DEVICE_COOKIE,'a'*43,domain="testserver.local")
        r = remembered(user)
        assert "a"*43 not in r.headers["set-cookie"]
        rid = r.json()["request_id"]
        assert user.get(LIST,headers=DEVICE).json()[0]["request_id"]==rid
        with m.SessionLocal() as db:
            grant = db.scalar(select(m.GuestDeviceAccess).where(m.GuestDeviceAccess.request_id==rid))
            grant.expires_at = rooms.now()-timedelta(minutes=1)
            db.commit()
        assert user.get(LIST,headers=DEVICE).json() == []
        assert user.post(f"/plus/device/{rid}/room",json={},headers=DEVICE).status_code==404
