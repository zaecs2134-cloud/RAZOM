from test_razom_plus import state, guest
from sqlalchemy import select
import main as m


def test_screening_opens_normal_and_flags_duplicates(state, monkeypatch):
    c, h = state
    noticed = []
    monkeypatch.setattr(m.telegram_bot, 'notify_volunteers_visible', lambda rid: noticed.append(rid))
    first = guest(c, description='Потрібні вигадані продукти для родини').json()
    assert [x['id'] for x in c.get('/queues', headers=h['v']).json()['by_time']] == [first['request_id']]
    assert noticed == [first['request_id']]
    assert c.get(f"/requests/{first['request_id']}", headers=h['w']).status_code == 403
    second = guest(c, description='Потрібні вигадані продукти для родини').json()
    assert noticed == [first['request_id']]
    assert [x['id'] for x in c.get('/admin/guest-requests/pending', headers=h['admin']).json()] == [second['request_id']]
    assert c.post(f"/requests/{second['request_id']}/claim", headers=h['v']).status_code == 409
    assert c.patch(f"/admin/guest-requests/{second['request_id']}/review", headers=h['admin']).status_code == 200
    assert noticed == [first['request_id'], second['request_id']]
    with m.SessionLocal() as db:
        rows = db.scalars(select(m.GuestScreening).order_by(m.GuestScreening.id)).all()
        assert [r.outcome for r in rows] == ['auto_open', 'needs_review']


def test_admin_application_and_role_permissions(state, monkeypatch):
    c, h = state
    notices = []
    monkeypatch.setattr(m.telegram_bot, 'notify_admin_application', lambda i: notices.append(i))
    data = {'motivation': 'Хочу допомагати координувати волонтерів та заявки'}
    assert c.post('/me/admin-application', json=data).status_code == 401
    assert c.post('/me/admin-application', json=data, headers=h['a']).status_code == 403
    application = c.post('/me/admin-application', json=data, headers=h['v'])
    assert application.status_code == 201
    aid = application.json()['id']
    assert notices == [aid]
    assert c.post('/me/admin-application', json=data, headers=h['v']).status_code == 409
    assert c.get('/admin/admin-applications', headers=h['v']).status_code == 403
    assert c.get('/admin/admin-applications', headers=h['inactive']).status_code == 403
    assert c.post(f'/admin/admin-applications/{aid}/approve', headers=h['v']).status_code == 403
    assert c.get('/admin/admin-applications', headers=h['admin']).json()[0]['id'] == aid
    assert c.post(f'/admin/admin-applications/{aid}/approve', headers=h['admin']).json()['status'] == 'approved'
    assert c.get('/me', headers=h['v']).json()['role'] == 'admin'
    assert c.post(f'/admin/admin-applications/{aid}/approve', headers=h['admin']).status_code == 409


def test_unverified_volunteer_requires_verification(state):
    c, h = state
    data = {'motivation': 'Хочу допомагати координувати волонтерів та заявки'}
    aid = c.post('/me/admin-application', json=data, headers=h['pending']).json()['id']
    assert c.post(f'/admin/admin-applications/{aid}/approve', headers=h['admin']).status_code == 409
    assert c.post(f'/admin/admin-applications/{aid}/reject', headers=h['admin']).status_code == 200
    assert c.get('/me/admin-application', headers=h['pending']).json()['status'] == 'rejected'
