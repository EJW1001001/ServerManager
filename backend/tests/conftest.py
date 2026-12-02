"""Test configuration: run the API in mock mode against a temporary database."""
import os
import sqlite3
import sys
from pathlib import Path

import pytest

_TMP = Path(os.environ.get("PYTEST_SM_TMP", "/tmp")) / f"sm-tests-{os.getpid()}"
_TMP.mkdir(parents=True, exist_ok=True)

# SQLite "users" table of a managed app, as the web-app service would have it
APP_USERS_DB = _TMP / "web-app.db"
with sqlite3.connect(APP_USERS_DB) as _conn:
    _conn.execute(
        "CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, username TEXT UNIQUE NOT NULL, "
        "password TEXT NOT NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)"
    )
    _conn.execute("INSERT OR IGNORE INTO users (username, password) VALUES ('admin', 'x')")

SERVICES_FILE = _TMP / "services.yaml"
SERVICES_FILE.write_text(f"""
services:
  - id: dicom-server
    name: DICOM Server
    type: container
    container: dicom-server
    links: [{{label: Web UI, port: 8042}}]
  - id: web-app
    name: Web App
    type: container
    container: web-app
    git_repo: web-app
    user_db: {APP_USERS_DB}
    protected_users: [admin]
  - id: media-stack
    name: Media Stack
    type: compose
    compose_file: /opt/services/media-stack/docker-compose.yml
""")
os.environ.update(
    {
        "REMOTE_MODE": "mock",
        "MOCK_LOGIN_PASSWORD": "demo-password",
        "INITIAL_SUPERADMIN": "demo",
        "JWT_SECRET": "test-secret-" + "x" * 40,
        # Fixed, test-only Fernet key (never use it outside the test suite)
        "CREDENTIALS_ENCRYPTION_KEY": "dGVzdC1vbmx5LWtleS1kby1ub3QtdXNlLTAwMDAwMDA=",
        "DB_PATH": str(_TMP / "server_manager.db"),
        "ALLOWED_NETWORKS": "127.0.0.0/8",
        "SERVICE_VERIFY_TOKEN": "",
        "SERVICES_FILE": str(SERVICES_FILE),
    }
)
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from fastapi.testclient import TestClient  # noqa: E402

from app.main import app  # noqa: E402
from app.security import create_token  # noqa: E402


@pytest.fixture(scope="session")
def client():
    with TestClient(app, client=("127.0.0.1", 50000)) as c:
        yield c


def auth_header(role: str = "superadmin", username: str = "demo") -> dict:
    return {"Authorization": f"Bearer {create_token(1, username, role)}"}
