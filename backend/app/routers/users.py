"""Panel user management and activity log."""
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel

from ..database import (
    get_db_connection,
    get_system_user_info,
    list_system_users,
    log_activity,
)
from ..security import VALID_ROLES, require_admin, require_superadmin

router = APIRouter(prefix="/api")

# ══════════════════════════════════════════════════════
#  User Management API
# ══════════════════════════════════════════════════════

@router.get('/system-users')
def get_system_users(user: dict = Depends(require_superadmin)):
    """List available Linux system users that can be added to the panel."""
    system_users = list_system_users()
    # Mark which ones are already registered
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("SELECT username FROM users")
    registered = {row['username'] for row in cursor.fetchall()}
    conn.close()
    for u in system_users:
        u['registered'] = u['username'] in registered
    return system_users


@router.get('/users')
def list_users(user: dict = Depends(require_admin)):
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute(
        "SELECT id, username, role, active, created_at, last_login "
        "FROM users ORDER BY created_at DESC"
    )
    users = [dict(u) for u in cursor.fetchall()]
    conn.close()
    return users


class CreateUserRequest(BaseModel):
    username: str
    role: str = 'admin'


@router.post('/users')
def create_user(data: CreateUserRequest, request: Request, user: dict = Depends(require_superadmin)):
    username = data.username.strip()
    if data.role not in VALID_ROLES:
        raise HTTPException(status_code=400, detail='Rol inválido')

    # Verify that the system user actually exists
    info = get_system_user_info(username)
    if not info:
        raise HTTPException(status_code=400, detail=f'El usuario del sistema "{username}" no existe')

    conn = get_db_connection()
    cursor = conn.cursor()
    try:
        cursor.execute(
            "INSERT INTO users (username, role) VALUES (?, ?)",
            (username, data.role)
        )
        conn.commit()
    except Exception:
        conn.close()
        raise HTTPException(status_code=409, detail='El usuario ya está registrado')
    conn.close()

    log_activity(
        user.get('username', '?'), 
        'USER_CREATE', 
        f'new_user={username} role={data.role}', 
        request.client.host if request.client else None
    )
    return {'ok': True, 'username': username}


class UpdateUserRequest(BaseModel):
    role: Optional[str] = None
    active: Optional[bool] = None


@router.put('/users/{user_id}')
def update_user(user_id: int, data: UpdateUserRequest, request: Request, user: dict = Depends(require_superadmin)):
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("SELECT id, username FROM users WHERE id = ?", (user_id,))
    target = cursor.fetchone()
    if not target:
        conn.close()
        raise HTTPException(status_code=404, detail='Usuario no encontrado')

    changes = []
    params = []
    if data.role is not None:
        if data.role not in VALID_ROLES:
            conn.close()
            raise HTTPException(status_code=400, detail='Rol inválido')
        changes.append('role = ?')
        params.append(data.role)
    if data.active is not None:
        changes.append('active = ?')
        params.append(1 if data.active else 0)

    if changes:
        params.append(user_id)
        cursor.execute(f"UPDATE users SET {', '.join(changes)} WHERE id = ?", params)
        conn.commit()
    conn.close()

    log_activity(
        user.get('username', '?'), 'USER_UPDATE',
        f'user_id={user_id} username={target["username"]}',
        request.client.host if request.client else None
    )
    return {'ok': True}


@router.delete('/users/{user_id}')
def delete_user(user_id: int, request: Request, user: dict = Depends(require_superadmin)):
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("SELECT username FROM users WHERE id = ?", (user_id,))
    target = cursor.fetchone()
    if not target:
        conn.close()
        raise HTTPException(status_code=404, detail='Usuario no encontrado')
    if target['username'] == user.get('username'):
        conn.close()
        raise HTTPException(status_code=400, detail='No puedes eliminar tu propia cuenta')
    cursor.execute("DELETE FROM users WHERE id = ?", (user_id,))
    conn.commit()
    conn.close()
    log_activity(user.get('username', '?'), 'USER_DELETE', f'deleted={target["username"]}', request.client.host if request.client else None)
    return {'ok': True}


# ══════════════════════════════════════════════════════
#  Activity Log API
# ══════════════════════════════════════════════════════

@router.get('/logs')
def get_activity_logs(limit: int = 200, user: dict = Depends(require_admin)):
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute(
        "SELECT id, username, action, details, ip_address, created_at FROM activity_log ORDER BY created_at DESC LIMIT ?",
        (max(1, min(limit, 500)),)
    )
    logs = [dict(r) for r in cursor.fetchall()]
    conn.close()
    return logs
