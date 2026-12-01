"""Cron-based start/stop schedules for containers."""

from apscheduler.triggers.cron import CronTrigger
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from ..database import (
    get_db_connection,
    log_activity,
)
from ..scheduler import reload_schedules
from ..security import get_current_user, require_admin
from ..validators import require_safe_name

router = APIRouter(prefix="/api")

class ScheduleCreate(BaseModel):
    container_name: str
    action: str
    cron_expression: str

@router.get('/schedules/{container_name}')
def get_schedules(container_name: str, user: dict = Depends(get_current_user)):
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("SELECT * FROM container_schedules WHERE container_name = ? ORDER BY created_at DESC", (container_name,))
    schedules = [dict(row) for row in cursor.fetchall()]
    conn.close()
    return schedules

@router.post('/schedules')
def create_schedule(data: ScheduleCreate, user: dict = Depends(require_admin)):
    if data.action not in ['start', 'stop']:
        raise HTTPException(status_code=400, detail="Action must be start or stop")
    # container_name ends up in a shell command executed by the scheduler
    require_safe_name(data.container_name, "Nombre de contenedor no válido")
    try:
        CronTrigger.from_crontab(data.cron_expression)
    except ValueError:
        raise HTTPException(status_code=400, detail="Expresión cron no válida")
    
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute(
        "INSERT INTO container_schedules (container_name, action, cron_expression) VALUES (?, ?, ?)",
        (data.container_name, data.action, data.cron_expression)
    )
    conn.commit()
    conn.close()
    
    reload_schedules()
    log_activity(user.get('username', '?'), 'SCHEDULE_CREATED', f"{data.action} {data.container_name} at {data.cron_expression}")
    return {"status": "success"}

@router.delete('/schedules/{schedule_id}')
def delete_schedule(schedule_id: int, user: dict = Depends(require_admin)):
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("DELETE FROM container_schedules WHERE id = ?", (schedule_id,))
    conn.commit()
    conn.close()
    
    reload_schedules()
    log_activity(user.get('username', '?'), 'SCHEDULE_DELETED', f"ID: {schedule_id}")
    return {"status": "success"}
