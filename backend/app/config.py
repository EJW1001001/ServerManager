"""Centralised runtime configuration.

Every value that depends on the deployment (hosts, paths, secrets, networks)
is read from environment variables here, so no infrastructure detail needs to
live in the source code. See ``.env.example`` at the repository root.
"""
import os
import sys
from dataclasses import dataclass, field
from ipaddress import ip_network
from pathlib import Path

try:  # optional: load a local .env when running outside Docker
    from dotenv import load_dotenv

    load_dotenv()
except ImportError:  # pragma: no cover
    pass


def _csv(name: str, default: str) -> list[str]:
    return [item.strip() for item in os.getenv(name, default).split(",") if item.strip()]


def _bool(name: str, default: bool = False) -> bool:
    return os.getenv(name, str(default)).strip().lower() in {"1", "true", "yes", "on"}


BACKEND_DIR = Path(__file__).resolve().parent.parent
REPO_DIR = BACKEND_DIR.parent

MIN_SECRET_LENGTH = 32


class ConfigError(RuntimeError):
    """Raised when the configuration is unsafe or incomplete; the app refuses to start."""


def _required_secret(name: str, hint: str) -> str:
    value = os.getenv(name, "")
    if len(value) < MIN_SECRET_LENGTH:
        raise ConfigError(
            f"{name} is missing or shorter than {MIN_SECRET_LENGTH} characters. "
            f"Refusing to start. {hint}"
        )
    return value


def _required_fernet_key(name: str) -> str:
    value = os.getenv(name, "").strip()
    hint = (
        "Generate one with: python -c \"from cryptography.fernet import Fernet; "
        "print(Fernet.generate_key().decode())\""
    )
    if not value:
        raise ConfigError(f"{name} is not set. Refusing to start. {hint}")
    try:
        from cryptography.fernet import Fernet

        Fernet(value.encode())
    except Exception as exc:  # noqa: BLE001
        raise ConfigError(f"{name} is not a valid Fernet key ({exc}). {hint}") from exc
    return value


@dataclass
class Settings:
    # ── Security ──
    jwt_secret: str = ""
    # Fernet key used to encrypt stored service credentials at rest
    credentials_encryption_key: str = ""
    jwt_algorithm: str = "HS256"
    jwt_expiration_hours: int = 12
    # CIDRs allowed to reach the panel at all (network allow-list middleware)
    allowed_networks: list = field(default_factory=list)
    # Optional: if set, the first start creates this Linux user as superadmin
    initial_superadmin: str | None = None
    # Optional shared secret required by POST /api/auth/verify (X-Service-Token)
    service_verify_token: str | None = None

    # ── Remote host (SSH) ──
    # "ssh" runs commands on SSH_HOST; "mock" returns canned output (demo/tests)
    remote_mode: str = "ssh"
    ssh_host: str | None = None
    ssh_port: int = 22
    ssh_user: str | None = None
    ssh_password: str | None = None
    sudo_password: str | None = None
    # Path to a known_hosts file; when set, unknown host keys are rejected
    ssh_known_hosts: str | None = None
    mock_login_password: str | None = None

    # ── Managed services ──
    public_host: str = "localhost"  # host/IP shown in the UI links
    services_base_dir: str = "/opt/services"  # where the managed git repos live
    videototem_compose_dir: str = "/opt/services/MultiTotemVideo"
    orthanc_container: str = "orthanc"
    recetas_container: str = "recetas_app"
    ekg_container: str = "ekg_manager"
    recetas_db_path: str = "/app/data/recetas.db"
    ekg_db_path: str = "/app/data/ekg.db"

    # ── Local storage / frontend ──
    db_path: str = "data/server_manager.db"
    serve_frontend: bool = True
    frontend_dir: str = str(REPO_DIR / "frontend")
    enable_docs: bool = False
    timezone: str = "America/Costa_Rica"


def load_settings() -> Settings:
    """Read and validate the configuration. Raises :class:`ConfigError` on unsafe values."""
    jwt_secret = _required_secret(
        "JWT_SECRET",
        'Generate one with: python -c "import secrets; print(secrets.token_urlsafe(48))"',
    )
    credentials_key = _required_fernet_key("CREDENTIALS_ENCRYPTION_KEY")
    # Optional, but if it is set it must be a real secret, not a placeholder
    service_token = os.getenv("SERVICE_VERIFY_TOKEN") or None
    if service_token is not None:
        service_token = _required_secret("SERVICE_VERIFY_TOKEN", "Leave it empty to disable it.")

    allowed = _csv(
        "ALLOWED_NETWORKS",
        os.getenv("ALLOWED_NETWORK", "127.0.0.0/8,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16"),
    )

    return Settings(
        jwt_secret=jwt_secret,
        credentials_encryption_key=credentials_key,
        jwt_expiration_hours=int(os.getenv("JWT_EXPIRATION_HOURS", "12")),
        allowed_networks=[ip_network(c, strict=False) for c in allowed],
        initial_superadmin=os.getenv("INITIAL_SUPERADMIN") or None,
        service_verify_token=service_token,
        remote_mode=os.getenv("REMOTE_MODE", "ssh").strip().lower(),
        ssh_host=os.getenv("SSH_HOST") or None,
        ssh_port=int(os.getenv("SSH_PORT", "22")),
        ssh_user=os.getenv("SSH_USER") or None,
        ssh_password=os.getenv("SSH_PASSWORD") or None,
        sudo_password=os.getenv("SUDO_PASSWORD") or os.getenv("SSH_PASSWORD") or None,
        ssh_known_hosts=os.getenv("SSH_KNOWN_HOSTS") or None,
        mock_login_password=os.getenv("MOCK_LOGIN_PASSWORD") or None,
        public_host=os.getenv("PUBLIC_HOST", "localhost"),
        services_base_dir=os.getenv("SERVICES_BASE_DIR", "/opt/services").rstrip("/"),
        videototem_compose_dir=os.getenv(
            "VIDEOTOTEM_COMPOSE_DIR", "/opt/services/MultiTotemVideo"
        ).rstrip("/"),
        orthanc_container=os.getenv("ORTHANC_CONTAINER", "orthanc"),
        recetas_container=os.getenv("RECETAS_CONTAINER", "recetas_app"),
        ekg_container=os.getenv("EKG_CONTAINER", "ekg_manager"),
        recetas_db_path=os.getenv("RECETAS_DB_PATH", "/app/data/recetas.db"),
        ekg_db_path=os.getenv("EKG_DB_PATH", "/app/data/ekg.db"),
        db_path=os.getenv("DB_PATH", "data/server_manager.db"),
        serve_frontend=_bool("SERVE_FRONTEND", True),
        frontend_dir=os.getenv("FRONTEND_DIR", str(REPO_DIR / "frontend")),
        enable_docs=_bool("ENABLE_API_DOCS", False),
        timezone=os.getenv("TZ", "America/Costa_Rica"),
    )


try:
    settings = load_settings()
except ConfigError as _exc:
    sys.stderr.write(f"\n[server-manager] Configuration error: {_exc}\n\n")
    raise
