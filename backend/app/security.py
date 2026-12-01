"""Authentication (JWT) and role-based authorisation dependencies.

Roles, from least to most privileged:

* ``viewer``     – read-only access to dashboards and status endpoints.
* ``admin``      – may operate services, containers, updates, credentials.
* ``superadmin`` – may additionally manage panel users.
"""
import time
from typing import Optional

from fastapi import Depends, Header, HTTPException
from fastapi import status as http_status
from jose import JWTError, jwt

from .config import settings

ROLE_LEVEL = {"viewer": 0, "admin": 1, "superadmin": 2}
VALID_ROLES = tuple(ROLE_LEVEL)


def create_token(user_id: int, username: str, role: str) -> str:
    payload = {
        "sub": str(user_id),
        "username": username,
        "role": "authenticated",
        "user_role": role,
        "exp": int(time.time()) + settings.jwt_expiration_hours * 3600,
    }
    return jwt.encode(payload, settings.jwt_secret, algorithm=settings.jwt_algorithm)


def verify_token(token: str) -> dict:
    try:
        payload = jwt.decode(token, settings.jwt_secret, algorithms=[settings.jwt_algorithm])
    except JWTError:
        raise HTTPException(status_code=http_status.HTTP_401_UNAUTHORIZED, detail="Invalid or expired token")
    if payload.get("role") != "authenticated" or payload.get("user_role") not in ROLE_LEVEL:
        raise HTTPException(status_code=http_status.HTTP_401_UNAUTHORIZED, detail="Invalid token")
    return payload


def get_current_user(authorization: Optional[str] = Header(None)) -> dict:
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=http_status.HTTP_401_UNAUTHORIZED, detail="Authorization header missing")
    return verify_token(authorization.split(" ", 1)[1].strip())


def _require_level(min_role: str):
    def dependency(user: dict = Depends(get_current_user)) -> dict:
        if ROLE_LEVEL.get(user.get("user_role"), -1) < ROLE_LEVEL[min_role]:
            raise HTTPException(
                status_code=http_status.HTTP_403_FORBIDDEN,
                detail=f"Se requieren permisos de {min_role}",
            )
        return user

    return dependency


require_admin = _require_level("admin")
require_superadmin = _require_level("superadmin")
