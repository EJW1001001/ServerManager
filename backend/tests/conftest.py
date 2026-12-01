"""Test configuration: run the API in mock mode against a temporary database."""
import os
import sys
from pathlib import Path

import pytest

_TMP = Path(os.environ.get("PYTEST_SM_TMP", "/tmp")) / f"sm-tests-{os.getpid()}"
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
