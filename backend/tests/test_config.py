"""The app must refuse to start with missing or weak secrets."""
import os
import subprocess
import sys
from pathlib import Path

import pytest

from app.config import ConfigError, load_settings

BACKEND_DIR = Path(__file__).resolve().parent.parent


def _clean_env(**overrides) -> dict:
    env = {k: v for k, v in os.environ.items() if k not in {"JWT_SECRET", "CREDENTIALS_ENCRYPTION_KEY", "SERVICE_VERIFY_TOKEN"}}
    env.update(overrides)
    return env


def test_load_settings_requires_jwt_secret(monkeypatch):
    monkeypatch.delenv("JWT_SECRET", raising=False)
    with pytest.raises(ConfigError, match="JWT_SECRET"):
        load_settings()


def test_load_settings_rejects_short_jwt_secret(monkeypatch):
    monkeypatch.setenv("JWT_SECRET", "change-me")
    with pytest.raises(ConfigError, match="JWT_SECRET"):
        load_settings()


def test_load_settings_requires_valid_encryption_key(monkeypatch):
    monkeypatch.delenv("CREDENTIALS_ENCRYPTION_KEY", raising=False)
    with pytest.raises(ConfigError, match="CREDENTIALS_ENCRYPTION_KEY"):
        load_settings()
    monkeypatch.setenv("CREDENTIALS_ENCRYPTION_KEY", "not-a-fernet-key")
    with pytest.raises(ConfigError, match="CREDENTIALS_ENCRYPTION_KEY"):
        load_settings()


def test_placeholder_service_token_is_rejected(monkeypatch):
    monkeypatch.setenv("SERVICE_VERIFY_TOKEN", "short")
    with pytest.raises(ConfigError, match="SERVICE_VERIFY_TOKEN"):
        load_settings()


def test_app_process_fails_to_start_without_jwt_secret():
    """Importing the ASGI app (what uvicorn does) must fail with a clear message."""
    proc = subprocess.run(
        [sys.executable, "-c", "import app.main"],
        cwd=BACKEND_DIR,
        env=_clean_env(CREDENTIALS_ENCRYPTION_KEY=os.environ["CREDENTIALS_ENCRYPTION_KEY"]),
        capture_output=True,
        text=True,
        timeout=60,
    )
    assert proc.returncode != 0
    assert "Configuration error" in proc.stderr
    assert "JWT_SECRET" in proc.stderr
