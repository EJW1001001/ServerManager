"""Stored service credentials (shown to admins only)."""
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel

from ..database import (
    get_db_connection,
    log_activity,
)
from ..security import require_admin

router = APIRouter(prefix="/api")

class ServiceCredentialCreate(BaseModel):
    service: str
    label: str
    username: str
    password: str
    notes: Optional[str] = None

class ServiceCredentialUpdate(BaseModel):
    label: Optional[str] = None
    username: Optional[str] = None
    password: Optional[str] = None
    notes: Optional[str] = None


@router.get('/service-credentials/{service}')
def get_service_credentials(service: str, user: dict = Depends(require_admin)):
    if service not in ('orthanc', 'recetas', 'ekg', 'videototem'):
        raise HTTPException(status_code=400, detail="Servicio no válido")
        
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute(
        "SELECT id, service, label, username, password, notes, updated_at "
        "FROM service_credentials WHERE service = ? ORDER BY label ASC",
        (service,)
    )
    creds = [dict(row) for row in cursor.fetchall()]
    conn.close()
    return creds


@router.post('/service-credentials')
def create_service_credential(data: ServiceCredentialCreate, request: Request, user: dict = Depends(require_admin)):
    if data.service not in ('orthanc', 'recetas', 'ekg', 'videototem'):
        raise HTTPException(status_code=400, detail="Servicio no válido")
        
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute(
        "INSERT INTO service_credentials (service, label, username, password, notes) "
        "VALUES (?, ?, ?, ?, ?)",
        (data.service, data.label.strip(), data.username.strip(), data.password.strip(), data.notes)
    )
    conn.commit()
    new_id = cursor.lastrowid
    conn.close()
    
    log_activity(
        user.get('username', '?'), 
        'CREDENTIAL_CREATE', 
        f'service={data.service} label={data.label}', 
        request.client.host if request.client else None
    )
    return {'id': new_id, 'ok': True}


@router.put('/service-credentials/{cred_id}')
def update_service_credential(cred_id: int, data: ServiceCredentialUpdate, request: Request, user: dict = Depends(require_admin)):
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("SELECT service, label FROM service_credentials WHERE id = ?", (cred_id,))
    target = cursor.fetchone()
    if not target:
        conn.close()
        raise HTTPException(status_code=404, detail="Credencial no encontrada")
        
    changes = []
    params = []
    if data.label is not None:
        changes.append("label = ?")
        params.append(data.label.strip())
    if data.username is not None:
        changes.append("username = ?")
        params.append(data.username.strip())
    if data.password is not None:
        changes.append("password = ?")
        params.append(data.password.strip())
    if data.notes is not None:
        changes.append("notes = ?")
        params.append(data.notes.strip())
        
    if changes:
        params.append(cred_id)
        cursor.execute(
            f"UPDATE service_credentials SET {', '.join(changes)}, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
            params
        )
        conn.commit()
    conn.close()
    
    log_activity(
        user.get('username', '?'), 
        'CREDENTIAL_UPDATE', 
        f'id={cred_id} service={target["service"]} label={target["label"]}', 
        request.client.host if request.client else None
    )
    return {'ok': True}


@router.delete('/service-credentials/{cred_id}')
def delete_service_credential(cred_id: int, request: Request, user: dict = Depends(require_admin)):
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("SELECT service, label FROM service_credentials WHERE id = ?", (cred_id,))
    target = cursor.fetchone()
    if not target:
        conn.close()
        raise HTTPException(status_code=404, detail="Credencial no encontrada")
        
    cursor.execute("DELETE FROM service_credentials WHERE id = ?", (cred_id,))
    conn.commit()
    conn.close()
    
    log_activity(
        user.get('username', '?'), 
        'CREDENTIAL_DELETE', 
        f'id={cred_id} service={target["service"]} label={target["label"]}', 
        request.client.host if request.client else None
    )
    return {'ok': True}
