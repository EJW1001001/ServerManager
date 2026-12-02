"""Managed services: loaded from configuration, commands built defensively."""
import json
from pathlib import Path

import pytest

from app.config import ConfigError
from app.scheduler import schedule_command
from app.services import (
    InvalidActionError,
    ManagedService,
    UnknownServiceError,
    build_service_command,
    get_services,
    load_services,
)

from .conftest import APP_USERS_DB, auth_header

REPO_DIR = Path(__file__).resolve().parents[2]

REGISTRY = {
    "db": ManagedService(id="db", name="DB", type="container", container="db"),
    "stack": ManagedService(id="stack", name="Stack", type="compose", compose_file="/srv/my stack/compose.yml"),
}


# ─── build_service_command validates its own inputs ───

@pytest.mark.parametrize("action", ["kill", "start; rm -rf /", "rm -f", "", "START", None, "up -d"])
def test_build_service_command_rejects_invalid_actions(action):
    with pytest.raises(InvalidActionError):
        build_service_command("db", action, REGISTRY)


@pytest.mark.parametrize("service", ["unknown", "db; id", "../db", "", None])
def test_build_service_command_rejects_unknown_services(service):
    with pytest.raises(UnknownServiceError):
        build_service_command(service, "start", REGISTRY)


def test_build_service_command_outputs():
    assert build_service_command("db", "restart", REGISTRY) == "docker restart db"
    # compose paths are shell-quoted
    assert build_service_command("stack", "start", REGISTRY) == "docker compose -f '/srv/my stack/compose.yml' up -d"
    assert build_service_command("stack", "stop", REGISTRY) == "docker compose -f '/srv/my stack/compose.yml' stop"


def test_service_route_maps_errors(client):
    h = auth_header("admin")
    assert client.post("/api/service/dicom-server/kill", headers=h).status_code == 400
    assert client.post("/api/service/not-a-service/start", headers=h).status_code == 404
    ok = client.post("/api/service/dicom-server/restart", headers=h)
    assert ok.status_code == 200 and ok.json()["exit_code"] == 0
    assert client.post("/api/service/media-stack/stop", headers=h).status_code == 200


def test_scheduler_rebuilds_and_validates_commands():
    assert schedule_command("dicom-server", "stop") == "docker stop dicom-server"
    assert schedule_command("media-stack", "start").startswith("docker compose -f ")
    assert schedule_command("x; id", "stop") is None
    assert schedule_command("dicom-server", "restart") is None


# ─── Loading the services file ───

def test_services_loaded_from_configured_file():
    services = get_services()
    assert list(services) == ["dicom-server", "web-app", "media-stack"]
    assert services["web-app"].user_db == str(APP_USERS_DB)
    assert services["media-stack"].type == "compose"


def test_example_services_file_is_valid():
    services = load_services(REPO_DIR / "services.example.yaml")
    assert {"dicom-server", "web-app", "media-stack"} <= set(services)


def test_json_services_file(tmp_path):
    path = tmp_path / "services.json"
    path.write_text(json.dumps({"services": [{"id": "api", "name": "API", "type": "container", "container": "api"}]}))
    assert load_services(path)["api"].container == "api"


@pytest.mark.parametrize("entry, message", [
    ({"id": "Bad_ID", "name": "x", "type": "container", "container": "x"}, "invalid service id"),
    ({"id": "a", "name": "x", "type": "vm", "container": "x"}, "'type'"),
    ({"id": "a", "name": "x", "type": "container", "container": "x; rm -rf /"}, "container"),
    ({"id": "a", "name": "x", "type": "container", "container": "-rf"}, "container"),
    ({"id": "a", "name": "x", "type": "compose", "compose_file": "relative.yml"}, "compose_file"),
    ({"id": "a", "name": "x", "type": "compose", "compose_file": "/srv/../etc/x.yml"}, "compose_file"),
    ({"id": "a", "name": "x", "type": "compose", "compose_file": "/srv/$(id).yml"}, "compose_file"),
    ({"id": "a", "name": "x", "type": "container", "container": "x", "git_repo": "../x"}, "git_repo"),
    ({"id": "a", "name": "x", "type": "container", "container": "x", "links": [{"label": "l", "port": 70000}]}, "port"),
])
def test_invalid_services_file_is_rejected(tmp_path, entry, message):
    path = tmp_path / "services.json"
    path.write_text(json.dumps({"services": [entry]}))
    with pytest.raises(ConfigError, match=message):
        load_services(path)


def test_duplicate_ids_are_rejected(tmp_path):
    path = tmp_path / "services.yaml"
    path.write_text("services:\n  - {id: a, name: A, type: container, container: a}\n"
                    "  - {id: a, name: B, type: container, container: b}\n")
    with pytest.raises(ConfigError, match="duplicate"):
        load_services(path)


# ─── Service status and app users ───

def test_service_status_endpoint(client):
    h = auth_header("viewer")
    assert client.get("/api/services/web-app/status", headers=h).json()["status"] == "inactive"
    stack = client.get("/api/services/media-stack/status", headers=h).json()
    assert stack["type"] == "compose" and stack["status"] == "active"
    assert client.get("/api/services/nope/status", headers=h).status_code == 404


def test_app_users_are_managed_in_configured_db(client):
    h = auth_header("admin")
    r = client.post("/api/services/users", headers=h, json={"service": "web-app", "username": "alice", "password": "pw1"})
    assert r.status_code == 200
    users = client.get("/api/services/users", headers=h).json()
    assert {"service": "web-app", "username": "alice"}.items() <= next(u for u in users if u["username"] == "alice").items()

    assert client.put("/api/services/users/web-app/alice", headers=h, json={"password": "pw2"}).status_code == 200
    assert client.delete("/api/services/users/web-app/admin", headers=h).status_code == 400  # protected
    assert client.delete("/api/services/users/web-app/alice", headers=h).status_code == 200
    # services without user_db are rejected
    assert client.post("/api/services/users", headers=h, json={"service": "dicom-server", "username": "x", "password": "y"}).status_code == 400
