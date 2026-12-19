from test_razom_plus import state


def test_public_application_needs_admin_decision(state, monkeypatch):
    c, h = state
    calls = []
    monkeypatch.setattr('main.telegram_bot.notify_admin_application', lambda i: calls.append(i))
    form = {'full_name':'Тестовий Волонтер','email':'v@example.org',
            'motivation':'Хочу допомагати координувати роботу команди', 'consent':True}
    assert c.post('/public/admin-applications', json={**form, 'consent':False}).status_code == 422
    assert c.post('/public/admin-applications', json={**form, 'website':'spam'}).status_code == 422
    response = c.post('/public/admin-applications', json=form)
    assert response.status_code == 201
    rid = response.json()['id']
    assert calls == [rid]
    assert c.get('/me', headers=h['v']).json()['role'] == 'volunteer'
    assert c.get('/admin/public-admin-applications').status_code == 401
    assert c.get('/admin/public-admin-applications', headers=h['v']).status_code == 403
    assert c.get('/admin/public-admin-applications', headers=h['inactive']).status_code == 403
    data = c.get('/admin/public-admin-applications', headers=h['admin']).json()
    assert data[0]['id'] == rid and data[0]['verified_volunteer'] is True
    assert c.post(f'/admin/public-admin-applications/{rid}/approve', headers=h['v']).status_code == 403
    assert c.post(f'/admin/public-admin-applications/{rid}/approve', headers=h['admin']).json()['status'] == 'approved'
    assert c.get('/me', headers=h['v']).json()['role'] == 'admin'
    assert c.post(f'/admin/public-admin-applications/{rid}/approve', headers=h['admin']).status_code == 409


def test_public_application_without_verified_account_cannot_promote(state):
    c, h = state
    form = {'full_name':'Нова людина','email':'pending@example.org',
            'motivation':'Хочу допомагати координувати роботу команди', 'consent':True}
    rid = c.post('/public/admin-applications', json=form).json()['id']
    entry = c.get('/admin/public-admin-applications', headers=h['admin']).json()[0]
    assert entry['verified_volunteer'] is False
    assert c.post(f'/admin/public-admin-applications/{rid}/approve', headers=h['admin']).status_code == 409
    assert c.post(f'/admin/public-admin-applications/{rid}/reject', headers=h['admin']).status_code == 200
    assert c.get('/me', headers=h['pending']).json()['role'] == 'volunteer'


def test_public_application_rate_limit(state):
    c, _ = state
    body = {'full_name':'Тестова людина','email':'x@example.org', 'consent':True,
            'motivation':'Хочу допомагати координувати роботу команди'}
    for i in range(3):
        assert c.post('/public/admin-applications', json=body).status_code == 201
    assert c.post('/public/admin-applications', json=body).status_code == 429
