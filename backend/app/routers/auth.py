"""Authentication routes: panel login and service-to-service credential checks."""
import hmac
from typing import Optional

from fastapi import APIRouter, Header, HTTPException, Request
from fastapi import status as http_status
from pydantic import BaseModel, Field

from ..config import settings
from ..crypto import secret_matches
from ..database import get_db_connection, log_activity, update_last_login
from ..ratelimit import login_limiter, verify_limiter
from ..remote import verify_system_user
from ..services import get_services
from ..security import create_token

router = APIRouter(prefix="/api")


class LoginRequest(BaseModel):
    username: str = Field(max_length=64)
    password: str = Field(max_length=256)


@router.post('/auth/login')
def login(login_data: LoginRequest, request: Request):
    username = login_data.username.strip()
    password = login_data.password
    client_ip = request.client.host if request.client else None
    limiter_key = client_ip or "unknown"
    login_limiter.check(limiter_key)

    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute(
        "SELECT id, username, role, active FROM users WHERE username = ?",
        (username,)
    )
    user = cursor.fetchone()
    conn.close()

    if not user:
        login_limiter.fail(limiter_key)
        log_activity(username, 'LOGIN_FAILED', 'Usuario no encontrado', client_ip)
        raise HTTPException(status_code=http_status.HTTP_401_UNAUTHORIZED, detail='Credenciales incorrectas')

    if not user['active']:
        raise HTTPException(status_code=http_status.HTTP_403_FORBIDDEN, detail='Usuario desactivado')

    # The password is checked by opening an SSH session as that Linux user
    if not verify_system_user(username, password):
        login_limiter.fail(limiter_key)
        log_activity(username, 'LOGIN_FAILED', 'Contraseña incorrecta', client_ip)
        raise HTTPException(status_code=http_status.HTTP_401_UNAUTHORIZED, detail='Credenciales incorrectas')

    login_limiter.reset(limiter_key)
    update_last_login(username)
    token = create_token(user['id'], user['username'], user['role'])
    log_activity(username, 'LOGIN', 'Inicio exitoso (sistema)', client_ip)

    return {
        'access_token': token,
        'user': {
            'username': user['username'],
            'role': user['role'],
        }
    }


class VerifyAuthRequest(BaseModel):
    service: str
    username: str = Field(max_length=128)
    password: str = Field(max_length=256)


@router.post('/auth/verify')
def verify_service_auth(
    data: VerifyAuthRequest,
    request: Request,
    x_service_token: Optional[str] = Header(None),
):
    """Used by the managed services (e.g. ECG FTP/web) to validate a login.

    If ``SERVICE_VERIFY_TOKEN`` is configured, callers must send it in the
    ``X-Service-Token`` header.
    """
    if settings.service_verify_token and not hmac.compare_digest(
        x_service_token or "", settings.service_verify_token
    ):
        raise HTTPException(status_code=http_status.HTTP_401_UNAUTHORIZED, detail="Token de servicio inválido")

    if data.service not in get_services():
        raise HTTPException(status_code=400, detail="Servicio no válido")

    limiter_key = f"verify:{request.client.host if request.client else 'unknown'}"
    verify_limiter.check(limiter_key)

    try:
        conn = get_db_connection()
        cursor = conn.cursor()
        cursor.execute(
            "SELECT username, password FROM service_credentials WHERE service = ? AND username = ?",
            (data.service, data.username.strip())
        )
        rows = cursor.fetchall()
        conn.close()
        # Stored passwords are encrypted: decrypt and compare in constant time
        for row in rows:
            if secret_matches(row['password'], data.password):
                verify_limiter.reset(limiter_key)
                return {"valid": True, "username": row['username']}
    except Exception as e:  # noqa: BLE001
        print(f"[Auth Verify] Error: {e}")

    verify_limiter.fail(limiter_key)
    return {"valid": False}
