"""Users of managed apps that keep their accounts in a SQLite ``users`` table.

A service opts in by setting ``user_db`` in the services file. The table is
expected to have ``username``, ``password`` and ``created_at`` columns.

Known limitation: the managed apps compare these passwords in plain text
themselves, so the panel writes them as plain text too. Hashing them here
would lock users out until the apps are changed to verify hashes.
"""
import os
import re
import sqlite3

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from ..database import log_activity
from ..security import require_admin
from ..services import ManagedService, get_service, get_services

router = APIRouter(prefix="/api")

SERVICE_USERNAME_RE = re.compile(r"^[a-zA-Z0-9_-]{1,64}$")


class ServiceUserRequest(BaseModel):
    service: str
    username: str = Field(max_length=64)
    password: str = Field(min_length=1, max_length=256)


class UpdateServiceUserPasswordRequest(BaseModel):
    password: str = Field(min_length=1, max_length=256)


def _service_with_users(service_id: str) -> ManagedService:
    svc = get_service(service_id)
    if svc is None or not svc.user_db:
        raise HTTPException(status_code=400, detail="Servicio no válido o sin base de usuarios")
    return svc


def _connect(svc: ManagedService) -> sqlite3.Connection:
    if not os.path.exists(svc.user_db):
        raise HTTPException(status_code=404, detail=f"Base de datos del servicio {svc.id} no encontrada")
    conn = sqlite3.connect(svc.user_db)
    conn.row_factory = sqlite3.Row
    return conn


@router.get('/services/users')
def list_services_users(user: dict = Depends(require_admin)):
    users = []
    for svc in get_services().values():
        if not svc.user_db:
            continue
        try:
            conn = _connect(svc)
            for row in conn.execute("SELECT username, created_at FROM users ORDER BY username"):
                users.append({'service': svc.id, 'username': row['username'], 'created_at': row['created_at']})
            conn.close()
        except (HTTPException, sqlite3.Error):
            continue
    return users


@router.post('/services/users')
def create_service_user(req: ServiceUserRequest, user: dict = Depends(require_admin)):
    svc = _service_with_users(req.service)
    username = req.username.strip()
    if not SERVICE_USERNAME_RE.match(username):
        raise HTTPException(status_code=400, detail="El nombre de usuario contiene caracteres no válidos")

    conn = _connect(svc)
    try:
        conn.execute("INSERT INTO users (username, password) VALUES (?, ?)", (username, req.password))
        conn.commit()
    except sqlite3.IntegrityError:
        raise HTTPException(status_code=400, detail=f"El usuario {username} ya existe en {svc.id}")
    except sqlite3.Error as e:
        raise HTTPException(status_code=500, detail=f"Error de base de datos: {e}")
    finally:
        conn.close()

    log_activity(user['username'], 'CREATE_SERVICE_USER', f"Usuario {username} creado en {svc.id}")
    return {"success": True, "message": "Usuario creado correctamente"}


@router.put('/services/users/{service}/{username}')
def update_service_user_password(service: str, username: str, req: UpdateServiceUserPasswordRequest, user: dict = Depends(require_admin)):
    svc = _service_with_users(service)
    conn = _connect(svc)
    try:
        cur = conn.execute("UPDATE users SET password = ? WHERE username = ?", (req.password, username))
        conn.commit()
    except sqlite3.Error as e:
        raise HTTPException(status_code=500, detail=f"Error de base de datos: {e}")
    finally:
        conn.close()
    if cur.rowcount == 0:
        raise HTTPException(status_code=404, detail="Usuario no encontrado")

    log_activity(user['username'], 'UPDATE_SERVICE_USER', f"Contraseña actualizada para {username} en {svc.id}")
    return {"success": True, "message": "Contraseña actualizada correctamente"}


@router.delete('/services/users/{service}/{username}')
def delete_service_user(service: str, username: str, user: dict = Depends(require_admin)):
    svc = _service_with_users(service)
    # Accounts listed in protected_users cannot be deleted (avoid locking everyone out)
    if username.lower() in svc.protected_users:
        raise HTTPException(status_code=400, detail="Esta cuenta está protegida y no se puede eliminar")

    conn = _connect(svc)
    try:
        cur = conn.execute("DELETE FROM users WHERE username = ?", (username,))
        conn.commit()
    except sqlite3.Error as e:
        raise HTTPException(status_code=500, detail=f"Error de base de datos: {e}")
    finally:
        conn.close()
    if cur.rowcount == 0:
        raise HTTPException(status_code=404, detail="Usuario no encontrado")

    log_activity(user['username'], 'DELETE_SERVICE_USER', f"Usuario {username} eliminado de {svc.id}")
    return {"success": True, "message": "Usuario eliminado correctamente"}
