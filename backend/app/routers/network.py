"""Network interfaces, open connections and ping."""
import json
import shlex
import re

from fastapi import APIRouter, Depends
from pydantic import BaseModel

from ..remote import run_remote_command
from ..security import get_current_user, require_admin
from ..validators import require_safe_host

router = APIRouter(prefix="/api")

# ─── Network & Connections API ───

@router.get('/network/interfaces')
def get_network_interfaces(user: dict = Depends(get_current_user)):
    res = run_remote_command("ip -j addr")
    if res['exit_code'] == 0:
        try:
            return json.loads(res['stdout'])
        except Exception:
            pass
    return {'error': 'No se pudo obtener la información de interfaces', 'details': res['stderr']}


@router.get('/network/connections')
def get_network_connections(user: dict = Depends(get_current_user)):
    res = run_remote_command("ss -t -u -a -p -n")
    lines = res['stdout'].splitlines()
    connections = []
    
    if not lines or len(lines) < 2:
        return connections
        
    proc_re = re.compile(r'users:\((.*)\)')
    for line in lines[1:]:
        parts = line.split(maxsplit=6)
        if len(parts) < 5:
            continue
        
        netid = parts[0]
        state = parts[1]
        local = parts[4]
        peer = parts[5] if len(parts) > 5 else ''
        
        process_info = ""
        if len(parts) > 6:
            process_info = parts[6]
            
        local_ip, _, local_port = local.rpartition(':')
        peer_ip, _, peer_port = peer.rpartition(':')
        
        processes = []
        m = proc_re.search(process_info)
        if m:
            proc_content = m.group(1)
            tuples = re.findall(r'\("([^"]+)",(?:pid=)?(\d+),', proc_content)
            for name, pid in tuples:
                processes.append(f"{name} ({pid})")
                
        connections.append({
            'protocol': netid.upper(),
            'state': state,
            'local_ip': local_ip,
            'local_port': local_port,
            'remote_ip': peer_ip,
            'remote_port': peer_port,
            'processes': ", ".join(processes) if processes else "-"
        })
    return connections


class PingRequest(BaseModel):
    host: str


@router.post('/network/ping')
def run_ping(ping_data: PingRequest, user: dict = Depends(require_admin)):
    host = ping_data.host.strip()
    require_safe_host(host)
        
    res = run_remote_command(f"ping -c 3 -- {shlex.quote(host)}")
    return {
        'exit_code': res['exit_code'],
        'stdout': res['stdout'],
        'stderr': res['stderr']
    }
