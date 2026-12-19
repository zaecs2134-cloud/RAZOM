from test_evacuation_updates import client_db, payload
import main

def test_volunteer_geography_permissions(client_db):
    client, sessions, admin_id, admin, volunteer = client_db
    created = client.post('/public/requests', json=payload(description='Вигаданий запит https://example.org')).json()
    assert client.get('/geography').status_code == 401
    before = client.get('/geography', headers=volunteer)
    assert before.status_code == 200
    assert not before.json()['points'] and not before.json()['unmapped']
    with sessions() as db:
        db.add(main.HelpRequest(applicant_id=admin_id, title='Test', description='Test fictional request', city='Чернігів', address='Private test street', phone='+380000000000', category='food', urgency=3, people_count=1, vulnerable_people=False, status='new'))
        db.commit()
    result = client.get('/geography', headers=volunteer)
    assert result.status_code == 200
    assert result.json()['points'][0]['requests'] == 1
    assert result.json()['points'][0]['evacuation_requests'] == 0
    assert result.json()['points'][0]['evacuation_request_ids'] == []
    assert 'Private test street' not in result.text and '+380' not in result.text
    assert client.get('/admin/geography', headers=volunteer).status_code == 403
    with sessions() as db:
        v=db.query(main.User).filter_by(email='volunteer@demo.invalid').one(); v.is_verified=False; db.commit()
    assert client.get('/geography', headers=volunteer).status_code == 403
    with sessions() as db:
        v=db.query(main.User).filter_by(email='volunteer@demo.invalid').one(); v.role='applicant'; db.commit()
    assert client.get('/geography', headers=volunteer).status_code == 403
