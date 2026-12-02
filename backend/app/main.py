"""FastAPI application entrypoint.

Run with:  uvicorn app.main:app --app-dir backend
"""
import os
import time
from contextlib import asynccontextmanager
from ipaddress import ip_address
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi import status as http_status
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from . import scheduler
from .config import settings
from .database import init_db
from .services import get_services
from .routers import (
    auth,
    credentials,
    docker,
    monitoring,
    network,
    schedules,
    service_users,
    system,
    updates,
    users,
)

os.environ.setdefault("TZ", settings.timezone)
if hasattr(time, "tzset"):
    time.tzset()


@asynccontextmanager
async def lifespan(_app: FastAPI):
    get_services()  # fail fast on an invalid services file
    init_db()
    scheduler.start()
    yield
    scheduler.shutdown()


def create_app() -> FastAPI:
    app = FastAPI(
        title="Server Manager API",
        version="2.0.0",
        docs_url="/api/docs" if settings.enable_docs else None,
        openapi_url="/api/openapi.json" if settings.enable_docs else None,
        redoc_url=None,
        lifespan=lifespan,
    )

    @app.middleware("http")
    async def restrict_network(request: Request, call_next):
        """Reject requests from networks outside ALLOWED_NETWORKS."""
        client_host = request.client.host if request.client else None
        try:
            client_ip = ip_address(client_host) if client_host else None
        except ValueError:
            client_ip = None
        if client_ip is None:
            return JSONResponse(status_code=http_status.HTTP_400_BAD_REQUEST, content={"detail": "Invalid client address"})
        if not any(client_ip in net for net in settings.allowed_networks):
            return JSONResponse(status_code=http_status.HTTP_403_FORBIDDEN, content={"detail": "Access denied from this network"})
        return await call_next(request)

    @app.middleware("http")
    async def security_headers(request: Request, call_next):
        response = await call_next(request)
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("X-Frame-Options", "DENY")
        response.headers.setdefault("Referrer-Policy", "no-referrer")
        # The frontend uses ES modules and no inline scripts/handlers
        response.headers.setdefault(
            "Content-Security-Policy",
            "default-src 'self'; script-src 'self' https://cdn.jsdelivr.net; "
            "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; "
            "img-src 'self' data:; connect-src 'self'; "
            "frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
        )
        return response

    @app.exception_handler(HTTPException)
    async def http_exception_handler(_request: Request, exc: HTTPException):
        return JSONResponse(status_code=exc.status_code, content={"detail": exc.detail})

    for module in (auth, system, docker, network, monitoring, updates, users, credentials, service_users, schedules):
        app.include_router(module.router)

    # Optionally serve the static frontend from the same origin. The frontend
    # only talks to the backend through the /api/* HTTP endpoints.
    frontend_dir = Path(settings.frontend_dir)
    if settings.serve_frontend and frontend_dir.is_dir():
        app.mount("/static", StaticFiles(directory=frontend_dir), name="static")

        @app.get("/", include_in_schema=False)
        def index():
            return FileResponse(frontend_dir / "index.html")

    return app


app = create_app()
