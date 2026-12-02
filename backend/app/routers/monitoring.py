"""CPU/RAM stats and process management."""

from fastapi import APIRouter, Depends, HTTPException, Request

from ..database import (
    log_activity,
)
from ..remote import run_remote_command
from ..security import get_current_user, require_admin

router = APIRouter(prefix="/api")

# ─── System Monitoring API ───

@router.get('/monitoring/stats')
def get_system_stats(user: dict = Depends(get_current_user)):
    # Memory
    res_mem = run_remote_command("free -m | grep Mem | awk '{print $3/$2 * 100.0}'")
    mem_usage = 0.0
    if res_mem['stdout']:
        try:
            mem_usage = float(res_mem['stdout'])
        except ValueError:
            pass
    
    # CPU
    # top -bn1 format varies slightly, typical user+sys sum:
    res_cpu = run_remote_command("top -bn1 | grep 'Cpu(s)' | awk '{print 100 - $8}'")
    cpu_usage = 0.0
    if res_cpu['stdout']:
        try:
            cpu_usage = float(res_cpu['stdout'])
        except ValueError:
            pass
        
    return {'cpu_percent': round(cpu_usage, 1), 'ram_percent': round(mem_usage, 1)}

@router.get('/monitoring/processes')
def get_processes(user: dict = Depends(get_current_user)):
    res = run_remote_command("ps -eo pid,user,%cpu,%mem,comm --sort=-%cpu | head -n 30")
    lines = res['stdout'].splitlines()
    processes = []
    
    if not lines or len(lines) < 2:
        return processes
        
    for line in lines[1:]:
        parts = line.strip().split(maxsplit=4)
        if len(parts) >= 5:
            processes.append({
                'pid': parts[0],
                'user': parts[1],
                'cpu': parts[2],
                'mem': parts[3],
                'command': parts[4]
            })
    return processes


@router.post('/monitoring/processes/kill/{pid}')
def kill_process(pid: str, request: Request, user: dict = Depends(require_admin)):
    if not pid.isdigit() or not 1 < int(pid) < 2**22:
        raise HTTPException(status_code=400, detail="PID no válido")
    pid = str(int(pid))  # normalised, digits only

    # Get process name for logging before killing
    name_res = run_remote_command(f"ps -p {pid} -o comm= 2>/dev/null || echo 'unknown'")
    proc_name = name_res['stdout'].strip() or 'unknown'
    
    res = run_remote_command(f"kill -9 {pid}")
    log_activity(user.get('username', '?'), 'PROCESS_KILL', f'pid={pid} process={proc_name}', request.client.host if request.client else None)
    return {
        'exit_code': res['exit_code'],
        'stdout': res['stdout'],
        'stderr': res['stderr']
    }
