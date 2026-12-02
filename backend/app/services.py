"""Managed services registry, loaded from a YAML/JSON file.

The panel does not hardcode the applications it manages. Each deployment
lists them in ``SERVICES_FILE`` (``services.yaml`` by default); see
``services.example.yaml`` at the repository root for the format.

Every value read from that file that can end up in a shell command
(container names, compose file paths, git repository names) is validated
here with strict regular expressions, and it is additionally quoted with
:func:`shlex.quote` wherever a command is built.
"""
from __future__ import annotations

import json
import re
import shlex
import sys
import threading
from dataclasses import dataclass, field
from pathlib import Path

import yaml

from .config import REPO_DIR, ConfigError, settings
from .validators import NAME_RE

SERVICE_ID_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,62}$")
# Absolute path made of safe characters only, without ".." segments
ABS_PATH_RE = re.compile(r"^/(?!.*(?:^|/)\.\.(?:/|$))[A-Za-z0-9._/-]{1,4095}$")
URL_RE = re.compile(r"^https?://[^\s\"'<>]+$")

SERVICE_TYPES = ("container", "compose")
ALLOWED_ACTIONS = frozenset({"start", "stop", "restart"})
_COMPOSE_ACTIONS = {"start": "up -d", "stop": "stop", "restart": "restart"}


@dataclass(frozen=True)
class Link:
    label: str
    port: int | None = None
    url: str | None = None

    def resolve(self, public_host: str) -> str:
        return self.url if self.url else f"http://{public_host}:{self.port}"


@dataclass(frozen=True)
class ManagedService:
    id: str
    name: str
    type: str
    description: str = ""
    icon: str = "🧩"
    container: str | None = None
    compose_file: str | None = None
    git_repo: str | None = None
    user_db: str | None = None
    protected_users: tuple[str, ...] = ()
    links: tuple[Link, ...] = field(default_factory=tuple)

    @property
    def schedule_target(self) -> str:
        """Name used by the scheduler: the container, or the service id for compose stacks."""
        return self.container if self.type == "container" else self.id

    def public_dict(self, public_host: str) -> dict:
        """Representation sent to the frontend (no filesystem paths of user DBs)."""
        return {
            "id": self.id,
            "name": self.name,
            "description": self.description,
            "icon": self.icon,
            "type": self.type,
            "container": self.container,
            "compose_file": self.compose_file,
            "git_repo": self.git_repo,
            "manages_users": bool(self.user_db),
            "schedule_target": self.schedule_target,
            "links": [{"label": link.label, "url": link.resolve(public_host)} for link in self.links],
        }


# ─── Errors raised by build_service_command ───

class ServiceCommandError(ValueError):
    """Base class: the (service, action) pair cannot be turned into a command."""


class UnknownServiceError(ServiceCommandError):
    pass


class InvalidActionError(ServiceCommandError):
    pass


# ─── Loading and validation ───

def _fail(path: Path, message: str):
    raise ConfigError(f"{path}: {message}")


def _parse_link(path: Path, sid: str, raw) -> Link:
    if not isinstance(raw, dict) or not isinstance(raw.get("label"), str):
        _fail(path, f"service '{sid}': each link needs a 'label'")
    port, url = raw.get("port"), raw.get("url")
    if (port is None) == (url is None):
        _fail(path, f"service '{sid}': link '{raw['label']}' needs exactly one of 'port' or 'url'")
    if port is not None and (not isinstance(port, int) or not 1 <= port <= 65535):
        _fail(path, f"service '{sid}': invalid port {port!r}")
    if url is not None and (not isinstance(url, str) or not URL_RE.match(url)):
        _fail(path, f"service '{sid}': invalid url {url!r}")
    return Link(label=raw["label"], port=port, url=url)


def _parse_service(path: Path, raw) -> ManagedService:
    if not isinstance(raw, dict):
        _fail(path, "each entry in 'services' must be a mapping")
    sid = raw.get("id")
    if not isinstance(sid, str) or not SERVICE_ID_RE.match(sid):
        _fail(path, f"invalid service id {sid!r} (lowercase letters, digits and '-')")
    name = raw.get("name")
    if not isinstance(name, str) or not name.strip():
        _fail(path, f"service '{sid}': 'name' is required")
    stype = raw.get("type")
    if stype not in SERVICE_TYPES:
        _fail(path, f"service '{sid}': 'type' must be one of {SERVICE_TYPES}")

    container = raw.get("container")
    compose_file = raw.get("compose_file")
    if stype == "container":
        if not isinstance(container, str) or not NAME_RE.match(container):
            _fail(path, f"service '{sid}': 'container' must be a valid container name")
        compose_file = None
    else:
        if not isinstance(compose_file, str) or not ABS_PATH_RE.match(compose_file):
            _fail(path, f"service '{sid}': 'compose_file' must be an absolute path")
        container = None

    git_repo = raw.get("git_repo")
    if git_repo is not None and (not isinstance(git_repo, str) or not NAME_RE.match(git_repo)):
        _fail(path, f"service '{sid}': invalid 'git_repo' {git_repo!r}")

    user_db = raw.get("user_db")
    if user_db is not None and (not isinstance(user_db, str) or not ABS_PATH_RE.match(user_db)):
        _fail(path, f"service '{sid}': 'user_db' must be an absolute path")

    protected = raw.get("protected_users") or []
    if not isinstance(protected, list) or not all(isinstance(u, str) for u in protected):
        _fail(path, f"service '{sid}': 'protected_users' must be a list of strings")

    links = raw.get("links") or []
    if not isinstance(links, list):
        _fail(path, f"service '{sid}': 'links' must be a list")

    return ManagedService(
        id=sid,
        name=name.strip(),
        type=stype,
        description=str(raw.get("description") or ""),
        icon=str(raw.get("icon") or "🧩"),
        container=container,
        compose_file=compose_file,
        git_repo=git_repo,
        user_db=user_db,
        protected_users=tuple(u.lower() for u in protected),
        links=tuple(_parse_link(path, sid, link) for link in links),
    )


def load_services(path: str | Path) -> dict[str, ManagedService]:
    """Parse and validate a services file. Raises :class:`ConfigError` on any problem."""
    path = Path(path)
    try:
        text = path.read_text(encoding="utf-8")
    except OSError as exc:
        raise ConfigError(f"Cannot read services file {path}: {exc}") from exc
    try:
        data = json.loads(text) if path.suffix == ".json" else yaml.safe_load(text)
    except (ValueError, yaml.YAMLError) as exc:
        raise ConfigError(f"Cannot parse services file {path}: {exc}") from exc

    entries = (data or {}).get("services") if isinstance(data, (dict, type(None))) else None
    if entries is None:
        entries = []
    if not isinstance(entries, list):
        _fail(path, "'services' must be a list")

    services: dict[str, ManagedService] = {}
    for raw in entries:
        svc = _parse_service(path, raw)
        if svc.id in services:
            _fail(path, f"duplicate service id '{svc.id}'")
        services[svc.id] = svc
    return services


def _resolve_services_file() -> Path | None:
    configured = Path(settings.services_file)
    if not configured.is_absolute():
        configured = REPO_DIR / configured
    if configured.is_file():
        return configured
    example = REPO_DIR / "services.example.yaml"
    if settings.remote_mode == "mock" and example.is_file():
        sys.stderr.write(f"[server-manager] {configured} not found; mock mode uses {example.name}\n")
        return example
    sys.stderr.write(f"[server-manager] WARNING: services file {configured} not found; no services are managed.\n")
    return None


_lock = threading.Lock()
_registry: dict[str, ManagedService] | None = None


def get_services() -> dict[str, ManagedService]:
    """Return the configured services (loaded once, on first use)."""
    global _registry
    with _lock:
        if _registry is None:
            path = _resolve_services_file()
            _registry = load_services(path) if path else {}
        return _registry


def get_service(service_id: str) -> ManagedService | None:
    return get_services().get(service_id)


# ─── Command builders ───

def build_service_command(
    service_id: str,
    action: str,
    services: dict[str, ManagedService] | None = None,
) -> str:
    """Map a (service, action) pair to a fixed docker command.

    Defense in depth: this function validates its own inputs instead of
    trusting the HTTP route. ``action`` must be one of ``start``, ``stop``
    or ``restart`` and ``service_id`` must be a configured service key.
    The only interpolated values come from the validated services file and
    are quoted with :func:`shlex.quote`.
    """
    if not isinstance(action, str) or action not in ALLOWED_ACTIONS:
        raise InvalidActionError(f"Invalid action: {action!r}")
    registry = get_services() if services is None else services
    if not isinstance(service_id, str) or service_id not in registry:
        raise UnknownServiceError(f"Unknown service: {service_id!r}")

    svc = registry[service_id]
    if svc.type == "container":
        return f"docker {action} {shlex.quote(svc.container)}"
    return f"docker compose -f {shlex.quote(svc.compose_file)} {_COMPOSE_ACTIONS[action]}"


def container_status_command(container: str) -> str:
    if not NAME_RE.match(container):
        raise ValueError(f"Invalid container name: {container!r}")
    return f"docker ps --filter {shlex.quote(f'name=^/{container}$')} --format '{{{{.Status}}}}' 2>/dev/null"


def compose_ps_command(compose_file: str, running_only: bool = False) -> str:
    if not ABS_PATH_RE.match(compose_file):
        raise ValueError(f"Invalid compose file path: {compose_file!r}")
    if running_only:
        return f"docker compose -f {shlex.quote(compose_file)} ps --filter status=running --format '{{{{.Name}}}}' 2>/dev/null"
    return f"docker compose -f {shlex.quote(compose_file)} ps --format '{{{{.Name}}}}|{{{{.Status}}}}' 2>/dev/null"
