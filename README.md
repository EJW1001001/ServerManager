# Server Manager

A self-hosted web panel for operating a single Linux server over SSH: host health
(CPU, RAM, disks, S.M.A.R.T.), Docker containers and compose stacks, cron-style
start/stop schedules, APT / Docker image / git updates, network diagnostics,
role-based panel users, an encrypted credentials vault and an audit log.

The set of applications it manages is **configuration-driven**: you list them in
a `services.yaml` file, and each one gets its own tab, actions, schedules and
credentials in the UI.

- **Backend:** Python 3.13, FastAPI, Paramiko (SSH), APScheduler, SQLite
- **Frontend:** static HTML/CSS + vanilla JavaScript ES modules (no build step), Chart.js
- **Tests:** pytest, running the full API against a mock remote host

## Architecture

```mermaid
flowchart LR
    subgraph Browser
        UI["frontend/<br/>index.html + js/*.js<br/>(ES modules)"]
    end
    subgraph Panel["Server Manager (FastAPI)"]
        MW["Middleware<br/>network allow-list · security headers · CSP"]
        R["Routers<br/>auth · system · docker · network · monitoring<br/>updates · users · credentials · service_users · schedules"]
        SEC["security.py<br/>JWT + roles"]
        SVC["services.py<br/>services.yaml registry<br/>+ command builders"]
        CR["crypto.py<br/>Fernet vault"]
        SCH["scheduler.py<br/>APScheduler"]
        DB[("SQLite<br/>users · activity_log<br/>service_credentials · schedules")]
        REM["remote.py<br/>SSH or mock"]
    end
    HOST["Managed Linux host<br/>docker · apt · git · smartctl"]
    CFG[/"services.yaml"/]

    UI -- "HTTP /api/* (Bearer JWT)" --> MW --> R
    R --> SEC
    R --> SVC
    R --> CR --> DB
    R --> DB
    SCH --> SVC
    SVC --> CFG
    R --> REM
    SCH --> REM
    REM -- "SSH (Paramiko)" --> HOST
```

Every shell command goes through `remote.run_remote_command`. With
`REMOTE_MODE=mock` it returns canned output instead, so the panel and the test
suite run without a server.

## Features

| Area | What it does |
|---|---|
| Dashboard | Hostname, uptime, live CPU/RAM charts, disk usage, S.M.A.R.T. health per disk, ping, host reboot |
| Services | One tab per configured service: status, start/stop/restart, logs, `docker inspect` (ports, networks, mounts) or compose stack containers, links, git pull/push |
| Schedules | Cron rules that start/stop a container or compose stack |
| Updates | `apt update/upgrade/autoremove`, pull images and recreate configured services, git repos under `SERVICES_BASE_DIR` |
| Credentials vault | Per-service usernames/passwords, encrypted at rest, visible to admins only |
| App users | For services that keep users in SQLite (`user_db`), list/create/change password/delete |
| Panel users | Linux accounts on the managed host, each with a panel role |
| Audit log | Logins, failed logins and every state-changing action |
| Printable summary | Host, interfaces, services, links, volumes and credentials as a printable page |

## Security model

**Authentication.** Panel users are Linux accounts on the managed host. The login
password is checked by opening an SSH session as that user (agent and local keys
disabled), so the panel stores no user passwords at all. A successful login
returns a JWT (HS256, `JWT_EXPIRATION_HOURS`). Failed logins are rate-limited per IP.

**Roles.**

| Role | Can |
|---|---|
| `viewer` | Read dashboards, status, logs of containers |
| `admin` | Everything above, plus operate services/containers, updates, schedules, credentials vault, app users, reboot |
| `superadmin` | Everything above, plus manage panel users |

**Secrets.** The app refuses to start (clear `Configuration error` on stderr) if:
- `JWT_SECRET` is missing or shorter than 32 characters (there is no fallback);
- `CREDENTIALS_ENCRYPTION_KEY` is missing or not a valid Fernet key;
- `SERVICE_VERIFY_TOKEN` is set but shorter than 32 characters.

**Credentials vault.** Service credentials must be shown back to admins, so they
are encrypted (not hashed) with Fernet (AES-128-CBC + HMAC-SHA256) using
`CREDENTIALS_ENCRYPTION_KEY`, stored with an `enc:v1:` prefix. `POST /api/auth/verify`
(used by other apps to validate a login, optionally protected by `X-Service-Token`)
decrypts and compares in constant time (`hmac.compare_digest`). On start-up an
idempotent migration encrypts any legacy plaintext rows. Back up the key: without
it the stored credentials cannot be decrypted.

**Command injection.** User input never reaches a shell unvalidated:
- `build_service_command` validates its own inputs (action in `start|stop|restart`,
  service must be a configured key) instead of trusting the route;
- container/image/volume/repo names must match `^[a-zA-Z0-9][a-zA-Z0-9_.-]*$`
  (no leading `-`, so no option injection), hosts a strict hostname/IP regex, PIDs digits only;
- values from `services.yaml` are validated when the file is loaded;
- every interpolated value is additionally wrapped in `shlex.quote`.

**Other.** Network allow-list middleware (`ALLOWED_NETWORKS`), security headers
including a Content-Security-Policy (the frontend has no inline scripts or inline
event handlers), all server data HTML-escaped before rendering, `/docs` disabled by
default, optional SSH host-key pinning (`SSH_KNOWN_HOSTS`).

**Known limitation.** Apps that keep their own users in SQLite (`user_db`) compare
passwords in plain text themselves, so the panel writes those passwords as plain
text too. Hashing them on the panel side alone would lock those users out; it has
to be changed in both places at once.

## Configuration

### Managed services (`services.yaml`)

Copy `services.example.yaml` to `services.yaml` (git-ignored) or point
`SERVICES_FILE` at your own YAML/JSON file:

```yaml
services:
  - id: dicom-server            # [a-z0-9-], unique
    name: DICOM Server
    type: container             # container | compose
    container: dicom-server
    links: [{label: Web UI, port: 8042}]   # port -> http://PUBLIC_HOST:<port>, or url: https://...

  - id: web-app
    name: Web App
    type: container
    container: web-app
    git_repo: web-app           # directory under SERVICES_BASE_DIR
    user_db: /app/apps-data/web-app.db   # optional SQLite DB with a `users` table
    protected_users: [admin]

  - id: media-stack
    name: Media Stack
    type: compose
    compose_file: /opt/services/media-stack/docker-compose.yml
```

An invalid file (bad id, unsafe container name, relative or `..` path, duplicate id,
bad port) stops the app at start-up with a message pointing to the problem.

### Environment variables

See `.env.example` for a commented template.

| Variable | Required | Description |
|---|---|---|
| `JWT_SECRET` | yes | ≥ 32 chars, signs session tokens |
| `CREDENTIALS_ENCRYPTION_KEY` | yes | Fernet key for the credentials vault |
| `REMOTE_MODE` | | `ssh` (default) or `mock` |
| `SSH_HOST`, `SSH_PORT`, `SSH_USER`, `SSH_PASSWORD` | ssh mode | Managed host and the account that runs commands |
| `SUDO_PASSWORD` | | Defaults to `SSH_PASSWORD`; used for `systemctl`, `apt`, `smartctl`, ... |
| `SSH_KNOWN_HOSTS` | | known_hosts file; when set, unknown host keys are rejected |
| `ALLOWED_NETWORKS` | | Comma-separated CIDRs allowed to reach the panel (default: loopback + RFC 1918) |
| `INITIAL_SUPERADMIN` | | Linux user registered as superadmin on first start |
| `SERVICE_VERIFY_TOKEN` | | If set (≥ 32 chars), required as `X-Service-Token` on `/api/auth/verify` |
| `PUBLIC_HOST` | | Host/IP used to build service links |
| `SERVICES_FILE` | | Services file, default `services.yaml` (mock mode falls back to the example) |
| `SERVICES_BASE_DIR` | | Directory with the apps' git checkouts, default `/opt/services` |
| `MOCK_LOGIN_PASSWORD` | mock mode | Password accepted for registered users in mock mode |
| `DB_PATH` | | Panel SQLite DB, default `data/server_manager.db` |
| `JWT_EXPIRATION_HOURS`, `ENABLE_API_DOCS`, `SERVE_FRONTEND`, `FRONTEND_DIR`, `TZ` | | Misc |

Generate the secrets:

```bash
python -c "import secrets; print(secrets.token_urlsafe(48))"                                  # JWT_SECRET
python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"    # CREDENTIALS_ENCRYPTION_KEY
```

## Run locally in mock mode

```bash
python -m venv .venv && . .venv/bin/activate
pip install -r backend/requirements-dev.txt

export REMOTE_MODE=mock MOCK_LOGIN_PASSWORD=demo INITIAL_SUPERADMIN=demo
export JWT_SECRET=$(python -c "import secrets; print(secrets.token_urlsafe(48))")
export CREDENTIALS_ENCRYPTION_KEY=$(python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())")
uvicorn app.main:app --app-dir backend --port 8082
# open http://localhost:8082 and log in as demo / demo
```

Smoke test the API:

```bash
TOKEN=$(curl -s localhost:8082/api/auth/login -H 'Content-Type: application/json' \
  -d '{"username":"demo","password":"demo"}' | python -c "import sys,json; print(json.load(sys.stdin)['access_token'])")
curl -s localhost:8082/api/services/config -H "Authorization: Bearer $TOKEN"
curl -s -X POST localhost:8082/api/service/dicom-server/restart -H "Authorization: Bearer $TOKEN"
```

## Tests

```bash
cd backend
pytest          # API, roles, input validation, secrets, encryption, services config
ruff check .
```

The suite runs in mock mode with a temporary database and its own services file.

## Deployment

```bash
cp .env.example .env                    # fill in JWT_SECRET, CREDENTIALS_ENCRYPTION_KEY, SSH_*
cp services.example.yaml services.yaml  # describe your services (create it before starting:
                                        # Docker would otherwise create a directory)
docker compose up -d --build            # panel on http://<host>:${SERVER_MANAGER_PORT:-8082}
```

`docker-compose.yml` mounts `./data` (panel database), `./services.yaml` and
`${APPS_DATA_DIR}` at `/app/apps-data` (SQLite DBs referenced by `user_db`).
Put the panel behind HTTPS (see `deploy/nginx-reverse-proxy.example.conf` for an
nginx example) and restrict `ALLOWED_NETWORKS` to your admin network.

Register more panel users from the UI (superadmin) or with the CLI:

```bash
cd backend && python manage_users.py add <linux-user> admin
```

## Repository layout

```
backend/
  app/
    main.py          FastAPI app, middleware, static frontend
    config.py        environment configuration + secret validation
    services.py      services.yaml registry, validation, command builders
    crypto.py        Fernet encryption for the credentials vault
    security.py      JWT and role dependencies
    remote.py        SSH execution (and mock mode)
    database.py      SQLite schema, migrations, audit log
    scheduler.py     cron schedules (APScheduler)
    validators.py    regexes for values that reach the shell
    ratelimit.py     login/verify rate limiting
    routers/         one module per API area
  tests/             pytest suite
  manage_users.py    CLI for panel users
  Dockerfile
frontend/
  index.html, app.css
  js/                ES modules: main, api, auth, state, utils, dashboard, monitoring,
                     docker, network, services, schedules, updates, users, logs, summary
services.example.yaml
docker-compose.yml
deploy/nginx-reverse-proxy.example.conf
```

## Resumen en español

Panel web para administrar un servidor Linux por SSH: estado del host, contenedores
y stacks Docker, horarios, actualizaciones, usuarios con roles, bóveda de
credenciales cifrada y bitácora. Los servicios administrados se definen en
`services.yaml` (ver `services.example.yaml`). La app no arranca sin `JWT_SECRET`
(≥ 32 caracteres) ni `CREDENTIALS_ENCRYPTION_KEY`. Para probarla sin servidor use
`REMOTE_MODE=mock` (sección "Run locally in mock mode") y corra las pruebas con
`cd backend && pytest`.
