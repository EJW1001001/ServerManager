# Server Manager

Panel web para administrar un servidor Linux de forma remota: estado del host, contenedores Docker, servicios, almacenamiento, red, procesos, actualizaciones y usuarios. Lo construí para operar un servidor interno que aloja varias aplicaciones en contenedores (servidor DICOM Orthanc, una app de recetas, un gestor de electrocardiogramas y un carrusel de videos).

El backend es una API REST en **FastAPI** que ejecuta los comandos en el host administrado por **SSH**. El frontend es una SPA estática en **HTML/CSS/JavaScript** que solo se comunica con la API mediante `/api/*`.

## Funcionalidades

- **Dashboard en tiempo real**: CPU, RAM, disco, uptime y estado de cada servicio (gráficos con Chart.js).
- **Control de servicios**: iniciar, detener o reiniciar contenedores y stacks de `docker compose`.
- **Docker**: contenedores, imágenes, volúmenes, redes, logs e `inspect` (puertos y montajes).
- **Programación automática**: encendido y apagado de contenedores con expresiones cron (APScheduler).
- **Almacenamiento**: uso de discos (`df`, `lsblk`) y salud S.M.A.R.T. (`smartctl`).
- **Red y procesos**: interfaces, conexiones abiertas, `ping`, lista de procesos y `kill`.
- **Actualizaciones**: `apt update/upgrade/autoremove`, `docker pull` de las imágenes y `git pull/push` de los repositorios de los servicios.
- **Usuarios del panel**: el inicio de sesión usa usuarios Linux del host (la contraseña se valida abriendo una sesión SSH) y hay tres roles.
- **Usuarios y credenciales de servicios**: gestión de los usuarios de las apps administradas (en sus bases SQLite) y un almacén de credenciales por servicio.
- **Bitácora de actividad**: cada acción queda registrada con usuario, detalle e IP.
- **Modo demo** (`REMOTE_MODE=mock`): permite ejecutar el panel sin servidor real, con datos de ejemplo.

## Arquitectura

```
┌──────────────────────┐   HTTP /api/* (JWT)   ┌────────────────────────┐   SSH   ┌──────────────────┐
│ frontend/ (estático) │ ────────────────────▶ │ backend/ FastAPI        │ ──────▶ │ Host administrado │
│ index.html, app.js   │ ◀──────────────────── │ routers · auth · SQLite │ ◀────── │ docker, apt, git  │
└──────────────────────┘        JSON           └────────────────────────┘         └──────────────────┘
```

- **frontend/** no contiene lógica de servidor ni datos de la infraestructura. La IP pública y las rutas de los servicios las obtiene de `GET /api/services/config` después del login.
- **backend/** expone la API, valida la entrada, controla los roles y es el único componente que ejecuta comandos en el host (`app/remote.py`).
- Por defecto el backend también sirve el frontend en `/` y `/static` para usar un solo origen. Con `SERVE_FRONTEND=false` el frontend se puede servir aparte, por ejemplo con nginx, si `/api` se enruta al backend.

### Roles

| Rol | Permisos |
|---|---|
| `viewer` | Solo lectura: dashboard, estado, Docker, red y almacenamiento |
| `admin` | Además puede operar servicios y contenedores, programar horarios, aplicar actualizaciones, reiniciar el host y gestionar credenciales y usuarios de servicios |
| `superadmin` | Además puede gestionar los usuarios del panel |

## Stack

- **Backend:** Python 3.12+, FastAPI, Uvicorn, Paramiko (SSH), python-jose (JWT), APScheduler, SQLite
- **Frontend:** HTML, CSS y JavaScript sin frameworks; Chart.js
- **Despliegue:** Docker y Docker Compose
- **Pruebas:** pytest + TestClient de FastAPI

## Estructura del proyecto

```
ServerManager/
├── backend/
│   ├── app/
│   │   ├── main.py          # Crea la app FastAPI, middlewares, routers y sirve el frontend
│   │   ├── config.py        # Toda la configuración desde variables de entorno
│   │   ├── security.py      # JWT y dependencias de roles
│   │   ├── remote.py        # Ejecución de comandos por SSH (y modo mock)
│   │   ├── database.py      # SQLite: usuarios, bitácora, credenciales, horarios
│   │   ├── scheduler.py     # APScheduler (start/stop programados)
│   │   ├── validators.py    # Validación de valores que llegan a comandos de shell
│   │   ├── ratelimit.py     # Límite de intentos fallidos de login
│   │   └── routers/         # auth, system, docker, network, monitoring, updates,
│   │                        # users, credentials, service_users, schedules
│   ├── tests/               # Pruebas de la API (modo mock)
│   ├── manage_users.py      # CLI para registrar usuarios del panel
│   ├── requirements.txt
│   ├── requirements-dev.txt
│   └── Dockerfile
├── frontend/
│   ├── index.html
│   ├── app.js
│   └── app.css
├── deploy/
│   └── recetas-proxy.conf   # Ejemplo de proxy nginx para una de las apps
├── docker-compose.yml
└── .env.example
```

## Configuración

Copia `.env.example` a `.env` y completa los valores. Las principales variables son:

| Variable | Descripción |
|---|---|
| `JWT_SECRET` | Secreto para firmar los tokens (mínimo 32 caracteres). Si falta, se usa uno aleatorio y las sesiones se pierden al reiniciar. |
| `ALLOWED_NETWORKS` | CIDRs, separados por coma, que pueden acceder al panel |
| `INITIAL_SUPERADMIN` | Usuario Linux que se crea como `superadmin` en el primer arranque (opcional) |
| `REMOTE_MODE` | `ssh` (real) o `mock` (demo sin servidor) |
| `SSH_HOST`, `SSH_PORT`, `SSH_USER`, `SSH_PASSWORD`, `SUDO_PASSWORD` | Acceso al host administrado |
| `SSH_KNOWN_HOSTS` | Archivo `known_hosts` para fijar la llave del host (recomendado) |
| `PUBLIC_HOST` | Host o IP que muestran los enlaces del UI |
| `SERVICES_BASE_DIR`, `VIDEOTOTEM_COMPOSE_DIR` | Rutas en el host de los repositorios y del stack de VideoTotem |
| `ORTHANC_CONTAINER`, `RECETAS_CONTAINER`, `EKG_CONTAINER` | Nombres de los contenedores administrados |
| `RECETAS_DB_HOST_PATH`, `EKG_DB_HOST_PATH` | (Compose) bases SQLite de las apps, montadas en el contenedor |
| `SERVICE_VERIFY_TOKEN` | Si se define, `POST /api/auth/verify` exige el header `X-Service-Token` |
| `ENABLE_API_DOCS` | `true` para habilitar Swagger en `/api/docs` |

## Cómo ejecutarlo

### Local (modo demo, sin servidor)

```bash
python -m venv .venv
source .venv/bin/activate            # Windows: .venv\Scripts\activate
pip install -r backend/requirements.txt

export REMOTE_MODE=mock MOCK_LOGIN_PASSWORD=demo INITIAL_SUPERADMIN=demo
uvicorn app.main:app --app-dir backend --port 8082
```

Abre `http://localhost:8082` e inicia sesión con `demo` / `demo`.

### Contra un servidor real

```bash
cp .env.example .env                 # completa SSH_*, JWT_SECRET, PUBLIC_HOST, ...
uvicorn app.main:app --app-dir backend --host 0.0.0.0 --port 8082
# registrar usuarios del panel (deben existir como usuarios Linux en el host):
cd backend && python manage_users.py add <usuario> superadmin
```

### Docker

```bash
cp .env.example .env
docker compose up -d --build
docker compose logs -f
```

El panel queda en `http://<host>:8082`.

## Pruebas

```bash
pip install -r backend/requirements-dev.txt
cd backend && pytest
```

Las pruebas usan `REMOTE_MODE=mock` y una base SQLite temporal. Cubren el login, los roles, la lista de redes permitidas, la validación de entradas que llegan al shell, los horarios y la verificación de credenciales.

## Notas de seguridad

- El panel ejecuta comandos con privilegios en el host. Debe exponerse solo en una red interna o detrás de una VPN, con `ALLOWED_NETWORKS` restringido, y servirse con HTTPS (por ejemplo, detrás de un proxy inverso).
- Todo valor que llega a un comando de shell (contenedores, imágenes, volúmenes, repositorios, host de `ping`, PID) se valida en `validators.py`: no acepta metacaracteres ni nombres que empiecen con `-`.
- Los roles se validan en el backend; el frontend solo oculta o muestra opciones.
- Ningún secreto vive en el código: todo se lee de `.env`, que está en `.gitignore`.
- Para evitar ataques de intermediario en SSH, define `SSH_KNOWN_HOSTS`. Sin esa variable, la llave del host se acepta en la primera conexión.
- Las credenciales de servicios y las contraseñas de los usuarios de Recetas/ECG se guardan en texto plano, porque esas apps las comparan así. Es una limitación conocida y la mejora pendiente es migrarlas a hashes (bcrypt).
- El botón "Push" de Git solo agrega archivos ya versionados (`git add -u`), así no sube por accidente bases de datos ni archivos `.env` del servidor.
