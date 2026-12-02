from fastapi.testclient import TestClient

from app.main import app

from .conftest import auth_header


def test_health(client):
    assert client.get("/api/health").json() == {"status": "ok"}


def test_frontend_is_served(client):
    r = client.get("/")
    assert r.status_code == 200
    assert "Server Manager" in r.text


def test_requests_outside_allowed_networks_are_rejected():
    with TestClient(app, client=("203.0.113.10", 50000)) as outsider:
        assert outsider.get("/api/health").status_code == 403


def test_protected_endpoints_require_token(client):
    assert client.get("/api/dashboard").status_code == 401
    bad = {"Authorization": "Bearer not-a-jwt"}
    assert client.get("/api/dashboard", headers=bad).status_code == 401


def test_login_success_and_failure(client):
    ok = client.post("/api/auth/login", json={"username": "demo", "password": "demo-password"})
    assert ok.status_code == 200
    body = ok.json()
    assert body["user"] == {"username": "demo", "role": "superadmin"}
    assert client.get("/api/dashboard", headers={"Authorization": f"Bearer {body['access_token']}"}).status_code == 200

    bad = client.post("/api/auth/login", json={"username": "demo", "password": "wrong"})
    assert bad.status_code == 401
    unknown = client.post("/api/auth/login", json={"username": "nobody", "password": "x"})
    assert unknown.status_code == 401


def test_dashboard_uses_mock_remote(client):
    data = client.get("/api/dashboard", headers=auth_header()).json()
    assert data["server"]["hostname"] == "demo-server"
    services = data["services"]
    assert services["dicom-server"]["status"] == "active"
    assert services["web-app"]["status"] == "inactive"
    assert services["media-stack"]["status"] == "active"
    assert len(services["media-stack"]["all_services"]) == 2


def test_services_config_comes_from_services_file(client):
    data = client.get("/api/services/config", headers=auth_header("viewer")).json()
    assert data["public_host"] == "localhost"
    by_id = {s["id"]: s for s in data["services"]}
    assert list(by_id) == ["dicom-server", "web-app", "media-stack"]
    assert by_id["dicom-server"]["links"] == [{"label": "Web UI", "url": "http://localhost:8042"}]
    assert by_id["web-app"]["manages_users"] is True
    assert "user_db" not in by_id["web-app"]  # filesystem paths are not exposed
    assert by_id["media-stack"]["schedule_target"] == "media-stack"


def test_viewer_is_read_only(client):
    viewer = auth_header("viewer")
    assert client.get("/api/dashboard", headers=viewer).status_code == 200
    assert client.post("/api/server/reboot", headers=viewer).status_code == 403
    assert client.post("/api/service/dicom-server/restart", headers=viewer).status_code == 403
    assert client.get("/api/service-credentials/dicom-server", headers=viewer).status_code == 403


def test_only_superadmin_manages_users(client):
    admin = auth_header("admin")
    assert client.get("/api/users", headers=admin).status_code == 200
    assert client.post("/api/users", json={"username": "demo2"}, headers=admin).status_code == 403
    assert client.delete("/api/users/1", headers=admin).status_code == 403


def test_schedule_rejects_shell_injection_and_bad_cron(client):
    h = auth_header("admin")
    r = client.post("/api/schedules", headers=h, json={
        "container_name": "dicom-server; rm -rf /", "action": "stop", "cron_expression": "0 8 * * *"})
    assert r.status_code == 400
    r = client.post("/api/schedules", headers=h, json={
        "container_name": "dicom-server", "action": "stop", "cron_expression": "not a cron"})
    assert r.status_code == 400
    r = client.post("/api/schedules", headers=h, json={
        "container_name": "dicom-server", "action": "stop", "cron_expression": "0 20 * * 1-5"})
    assert r.status_code == 200
    schedules = client.get("/api/schedules/dicom-server", headers=h).json()
    assert any(s["cron_expression"] == "0 20 * * 1-5" for s in schedules)
    for s in schedules:
        assert client.delete(f"/api/schedules/{s['id']}", headers=h).status_code == 200


def test_names_passed_to_shell_are_validated(client):
    h = auth_header("admin")
    assert client.post("/api/docker/containers/-rf/remove", headers=h).status_code == 400
    assert client.post("/api/docker/containers/a;b/stop", headers=h).status_code in (400, 404)
    assert client.post("/api/git/..%2Fetc/pull", headers=h).status_code in (400, 404)
    assert client.post("/api/network/ping", headers=h, json={"host": "-f 8.8.8.8"}).status_code == 400
    assert client.post("/api/network/ping", headers=h, json={"host": "8.8.8.8; id"}).status_code == 400
    assert client.post("/api/monitoring/processes/kill/1;id", headers=h).status_code == 400
    assert client.post("/api/monitoring/processes/kill/1", headers=h).status_code == 400  # never init
    sa = auth_header("superadmin")
    assert client.post("/api/users", headers=sa, json={"username": "demo; id"}).status_code == 400
    assert client.post("/api/users", headers=sa, json={"username": "-x"}).status_code == 400
