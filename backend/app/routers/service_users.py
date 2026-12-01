"""Users of the managed apps (Recetas, ECG) stored in their SQLite databases."""
import os
import re
import sqlite3

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from ..config import settings
from ..database import (
    log_activity,
)
from ..security import require_admin

router = APIRouter(prefix="/api")

# ─── Service User Management (Recetas and EKG Manager) ───

class ServiceUserRequest(BaseModel):
    service: str  # 'recetas' or 'ekg'
    username: str
    password: str

class UpdateServiceUserPasswordRequest(BaseModel):
    password: str

def get_service_db_connection(service: str):
    if service == 'recetas':
        db_path = settings.recetas_db_path
    elif service == 'ekg':
        db_path = settings.ekg_db_path
    else:
        raise HTTPException(status_code=400, detail="Servicio no válido")
    
    if not os.path.exists(db_path):
        raise HTTPException(status_code=404, detail=f"Base de datos del servicio {service} no encontrada")
        
    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    return conn

@router.get('/services/users')
def list_services_users(user: dict = Depends(require_admin)):
    users = []
    
    # Read from Recetas
    try:
        conn = get_service_db_connection('recetas')
        cursor = conn.cursor()
        cursor.execute("SELECT username, created_at FROM users")
        for row in cursor.fetchall():
            users.append({
                'service': 'recetas',
                'username': row['username'],
                'created_at': row['created_at']
            })
        conn.close()
    except Exception:
        pass

    # Read from EKG
    try:
        conn = get_service_db_connection('ekg')
        cursor = conn.cursor()
        cursor.execute("SELECT username, created_at FROM users")
        for row in cursor.fetchall():
            users.append({
                'service': 'ekg',
                'username': row['username'],
                'created_at': row['created_at']
            })
        conn.close()
    except Exception:
        pass

    return users

@router.post('/services/users')
def create_service_user(req: ServiceUserRequest, user: dict = Depends(require_admin)):
    username = req.username.strip()
    if not username:
        raise HTTPException(status_code=400, detail="El usuario no puede estar vacío")
        
    if not re.match(r'^[a-zA-Z0-9_-]+$', username):
        raise HTTPException(status_code=400, detail="El nombre de usuario contiene caracteres no válidos")

    try:
        conn = get_service_db_connection(req.service)
        cursor = conn.cursor()
        cursor.execute("INSERT INTO users (username, password) VALUES (?, ?)", (username, req.password))
        conn.commit()
        conn.close()
        log_activity(user['username'], 'CREATE_SERVICE_USER', f"Usuario {username} creado en {req.service}")
    except HTTPException:
        raise
    except sqlite3.IntegrityError:
        raise HTTPException(status_code=400, detail=f"El usuario {username} ya existe en {req.service}")
    except Exception as e:  # noqa: BLE001
        raise HTTPException(status_code=500, detail=str(e))
        
    return {"success": True, "message": "Usuario creado correctamente"}

@router.put('/services/users/{service}/{username}')
def update_service_user_password(service: str, username: str, req: UpdateServiceUserPasswordRequest, user: dict = Depends(require_admin)):
    try:
        conn = get_service_db_connection(service)
        cursor = conn.cursor()
        cursor.execute("UPDATE users SET password = ? WHERE username = ?", (req.password, username))
        conn.commit()
        conn.close()
        log_activity(user['username'], 'UPDATE_SERVICE_USER', f"Contraseña actualizada para {username} en {service}")
    except HTTPException:
        raise
    except Exception as e:  # noqa: BLE001
        raise HTTPException(status_code=500, detail=str(e))
        
    return {"success": True, "message": "Contraseña actualizada correctamente"}

@router.delete('/services/users/{service}/{username}')
def delete_service_user(service: str, username: str, user: dict = Depends(require_admin)):
    # Prevent deleting default accounts to avoid locking out users
    if username.lower() in {'obs', 'receta', 'admin'} and service in {'recetas', 'ekg'}:
        raise HTTPException(status_code=400, detail="No se pueden eliminar las cuentas de administrador por defecto")

    try:
        conn = get_service_db_connection(service)
        cursor = conn.cursor()
        cursor.execute("DELETE FROM users WHERE username = ?", (username,))
        conn.commit()
        conn.close()
        log_activity(user['username'], 'DELETE_SERVICE_USER', f"Usuario {username} eliminado de {service}")
    except HTTPException:
        raise
    except Exception as e:  # noqa: BLE001
        raise HTTPException(status_code=500, detail=str(e))
        
    return {"success": True, "message": "Usuario eliminado correctamente"}
