import json
import os
import time

# Configurar zona horaria por defecto en el proceso
if 'TZ' not in os.environ:
    os.environ['TZ'] = 'America/Costa_Rica'
time.tzset()

import re
import sqlite3
from ipaddress import ip_address, ip_network
from typing import Optional
from pydantic import BaseModel

from fastapi import Depends, FastAPI, Header, HTTPException, Request
from fastapi import status as http_status
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from jose import JWTError, jwt
from apscheduler.schedulers.background import BackgroundScheduler
from apscheduler.triggers.cron import CronTrigger

from cli_runner import run_local_command as run_remote_command
from database import (
    get_db_connection, init_db, log_activity, update_last_login,
    verify_system_user, get_system_user_info, list_system_users
)

# Initialize database
init_db()

scheduler = BackgroundScheduler()
scheduler.start()

def execute_schedule_action(container_name: str, action: str):
    run_remote_command(f"docker {action} {container_name}")
    log_activity('scheduler', f'DOCKER_{action.upper()}', f"Auto-scheduled action for {container_name}", "127.0.0.1")

def reload_schedules():
    scheduler.remove_all_jobs()
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("SELECT id, container_name, action, cron_expression FROM container_schedules")
    schedules = cursor.fetchall()
    conn.close()
    
    for sched in schedules:
        try:
            trigger = CronTrigger.from_crontab(sched['cron_expression'])
            scheduler.add_job(
                execute_schedule_action,
                trigger=trigger,
                args=[sched['container_name'], sched['action']],
                id=str(sched['id']),
                replace_existing=True
            )
        except Exception as e:
            print(f"Error parsing cron {sched['cron_expression']}: {e}")

reload_schedules()

app = FastAPI(title='Server Manager', docs_url='/docs', redoc_url=None)
app.mount('/static', StaticFiles(directory='frontend'), name='static')

JWT_SECRET = os.getenv('JWT_SECRET', 'REDACTED')
JWT_ALGORITHM = 'HS256'
ALLOWED_NETWORK = os.getenv('ALLOWED_NETWORK', '198.51.100.0/24')
ALLOWED_NETWORK_CIDR = ip_network(ALLOWED_NETWORK)

# Additional allowed CIDRs for Docker bridge and localhost
EXTRA_ALLOWED = [
    ip_network('127.0.0.0/8'),
    ip_network('172.16.0.0/12'),
    ip_network('192.168.0.0/16'),
    ip_network('10.0.0.0/8'),
    ip_network('192.0.2.0/24'),  # eno2 Subnet
]


@app.middleware('http')
async def restrict_network(request: Request, call_next):
    client_host = request.client.host if request.client else None
    if not client_host:
        return JSONResponse(status_code=http_status.HTTP_400_BAD_REQUEST, content={'detail': 'Unable to determine client IP'})

    try:
        client_ip = ip_address(client_host)
    except ValueError:
        return JSONResponse(status_code=http_status.HTTP_400_BAD_REQUEST, content={'detail': 'Invalid client IP address'})

    allowed = client_ip in ALLOWED_NETWORK_CIDR or any(client_ip in net for net in EXTRA_ALLOWED)
    if not allowed:
        return JSONResponse(status_code=http_status.HTTP_403_FORBIDDEN, content={'detail': 'Access denied from this network'})

    return await call_next(request)


def verify_token(token: str) -> dict:
    try:
        payload = jwt.decode(token, JWT_SECRET, algorithms=[JWT_ALGORITHM])
        if payload.get('role') == 'anon':
            raise HTTPException(status_code=http_status.HTTP_401_UNAUTHORIZED, detail='Anonymous users are not allowed')
        return payload
    except JWTError:
        raise HTTPException(status_code=http_status.HTTP_401_UNAUTHORIZED, detail='Invalid or expired token')


def get_current_user(authorization: Optional[str] = Header(None)) -> dict:
    if not authorization or not authorization.startswith('Bearer '):
        raise HTTPException(status_code=http_status.HTTP_401_UNAUTHORIZED, detail='Authorization header missing')
    token = authorization.split(' ', 1)[1].strip()
    return verify_token(token)


def require_superadmin(user: dict = Depends(get_current_user)) -> dict:
    if user.get('user_role') != 'superadmin':
        raise HTTPException(status_code=http_status.HTTP_403_FORBIDDEN, detail='Se requieren permisos de superadmin')
    return user


@app.get('/')
def root():
    return FileResponse('frontend/index.html')


@app.get('/config')
def config():
    return {
        'supabaseUrl': None,
        'supabaseAnonKey': None,
    }


class LoginRequest(BaseModel):
    username: str
    password: str


@app.post('/api/auth/login')
def login(login_data: LoginRequest, request: Request):
    username = login_data.username.strip()
    password = login_data.password
    client_ip = request.client.host if request.client else None

    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute(
        "SELECT id, username, role, active FROM users WHERE username = ?",
        (username,)
    )
    user = cursor.fetchone()
    conn.close()

    if not user:
        log_activity(username, 'LOGIN_FAILED', 'Usuario no encontrado', client_ip)
        raise HTTPException(status_code=http_status.HTTP_401_UNAUTHORIZED, detail='Credenciales incorrectas')

    if not user['active']:
        raise HTTPException(status_code=http_status.HTTP_403_FORBIDDEN, detail='Usuario desactivado')

    # Verify against Linux /etc/shadow
    authenticated = verify_system_user(username, password)

    if not authenticated:
        log_activity(username, 'LOGIN_FAILED', 'Contraseña incorrecta', client_ip)
        raise HTTPException(status_code=http_status.HTTP_401_UNAUTHORIZED, detail='Credenciales incorrectas')

    update_last_login(username)

    payload = {
        'sub': str(user['id']),
        'username': user['username'],
        'email': user['username'],  # Compatibility fallback
        'role': 'authenticated',
        'user_role': user['role'],
        'exp': int(time.time()) + 24 * 3600,
    }
    token = jwt.encode(payload, JWT_SECRET, algorithm=JWT_ALGORITHM)
    log_activity(username, 'LOGIN', 'Inicio exitoso (sistema)', client_ip)

    return {
        'access_token': token,
        'user': {
            'username': user['username'],
            'role': user['role'],
        }
    }


@app.get('/api/health')
def health():
    return {'status': 'ok'}


@app.get('/api/services/config')
def get_services_config():
    return {
        'orthanc': {
            'name': 'Orthanc DICOM',
            'url': 'http://192.0.2.10:8042',
            'container': 'orthanc',
        },
        'recetas': {
            'name': 'Recetas App',
            'url': 'http://192.0.2.10:4001',
            'container': 'recetas_app',
        },
        'ekg': {
            'name': 'Electrocardiogramas',
            'url': 'http://192.0.2.10:4000',
            'container': 'ekg_manager',
        },
        'videototem': {
            'name': 'VideoTotem',
            'url': 'http://192.0.2.10:7070',
            'studio_url': 'http://192.0.2.10:3001',
            'api_url': 'http://192.0.2.10:8000',
            'compose_path': '/home/admin/Desktop/MultiTotemVideo',
        },
    }


# ─── Dashboard ───

@app.get('/api/dashboard')
def dashboard_status(user: dict = Depends(get_current_user)):
    # Orthanc: check via Docker
    orthanc = run_remote_command('docker ps --filter name=^/orthanc$ --format "{{.Status}}" 2>/dev/null')
    status = orthanc['stdout'].strip() if orthanc['stdout'] else ''
    orthanc['stdout'] = 'active' if status.startswith('Up') else 'inactive'
    
    # Recetas: check via Docker
    recetas = run_remote_command('docker ps --filter name=^/recetas_app$ --format "{{.Status}}" 2>/dev/null')
    recetas_status = recetas['stdout'].strip() if recetas['stdout'] else ''
    recetas['stdout'] = 'active' if recetas_status.startswith('Up') else 'inactive'

    # EKG: check via Docker
    ekg = run_remote_command('docker ps --filter name=^/ekg_manager$ --format "{{.Status}}" 2>/dev/null')
    ekg_status = ekg['stdout'].strip() if ekg['stdout'] else ''
    ekg['stdout'] = 'active' if ekg_status.startswith('Up') else 'inactive'

    # VideoTotem: check all containers, not just running ones
    video_all = run_remote_command(
        'docker compose -f /home/admin/Desktop/MultiTotemVideo/docker-compose.yml ps '
        '--format "{{.Name}}|{{.Status}}" 2>/dev/null'
    )
    video_running = run_remote_command(
        'docker compose -f /home/admin/Desktop/MultiTotemVideo/docker-compose.yml ps '
        '--filter status=running --format "{{.Name}}" 2>/dev/null'
    )

    uptime = run_remote_command('uptime')
    hostname = run_remote_command('hostname')
    memory = run_remote_command("free -h | awk 'NR==2{printf \"%s/%s (%.1f%%)\", $3,$2,$3/$2*100}'")
    cpu = run_remote_command("top -bn1 | grep 'Cpu(s)' | awk '{printf \"%.1f%%\", $2+$4}'")

    # Parse VideoTotem services
    all_services = []
    if video_all['stdout']:
        for line in video_all['stdout'].splitlines():
            if '|' in line:
                name, status = line.split('|', 1)
                all_services.append({'name': name.strip(), 'status': status.strip()})

    running_services = [s.strip() for s in video_running['stdout'].splitlines() if s.strip()]

    return {
        'server': {
            'hostname': hostname['stdout'] or 'unknown',
            'uptime': uptime['stdout'],
            'status': 'online' if uptime['exit_code'] == 0 else 'offline',
            'memory': memory['stdout'] or 'N/A',
            'cpu': cpu['stdout'] or 'N/A',
        },
        'recetas': {
            'status': recetas['stdout'].strip() if recetas['stdout'] else 'unknown',
            'exit_code': recetas['exit_code'],
            'error': recetas['stderr'],
        },
        'orthanc': {
            'status': orthanc['stdout'].strip() if orthanc['stdout'] else 'unknown',
            'exit_code': orthanc['exit_code'],
            'error': orthanc['stderr'],
        },
        'ekg': {
            'status': ekg['stdout'].strip() if ekg['stdout'] else 'unknown',
            'exit_code': ekg['exit_code'],
            'error': ekg['stderr'],
        },
        'videoTotem': {
            'running_services': running_services,
            'all_services': all_services,
            'raw': video_all['stdout'],
            'error': video_all['stderr'],
            'exit_code': video_all['exit_code'],
        },
    }


def build_service_command(service: str, action: str) -> str:
    """Build command without sudo — runs as host user via mounted socket/systemctl."""
    if service == 'orthanc':
        return f'docker {action} orthanc'

    if service == 'recetas':
        container_name = 'recetas_app'
        if action == 'restart':
            return f'docker restart {container_name}'
        elif action == 'start':
            return f'docker start {container_name}'
        elif action == 'stop':
            return f'docker stop {container_name}'

    if service == 'ekg':
        container_name = 'ekg_manager'
        if action == 'restart':
            return f'docker restart {container_name}'
        elif action == 'start':
            return f'docker start {container_name}'
        elif action == 'stop':
            return f'docker stop {container_name}'

    if service == 'videototem':
        compose_path = '/home/admin/Desktop/MultiTotemVideo'
        if action == 'restart':
            return f'docker compose -f {compose_path}/docker-compose.yml restart'
        elif action == 'start':
            return f'docker compose -f {compose_path}/docker-compose.yml up -d'
        elif action == 'stop':
            return f'docker compose -f {compose_path}/docker-compose.yml stop'

    raise HTTPException(status_code=http_status.HTTP_404_NOT_FOUND, detail='Service not found')


@app.post('/api/service/{service}/{action}')
def control_service(service: str, action: str, request: Request, user: dict = Depends(get_current_user)):
    if action not in {'start', 'stop', 'restart'}:
        raise HTTPException(status_code=http_status.HTTP_400_BAD_REQUEST, detail='Invalid action')

    command = build_service_command(service, action)
    result = run_remote_command(command)
    
    log_activity(
        user.get('email', '?'), 
        f'SERVICE_{action.upper()}',
        f'service={service} exit_code={result["exit_code"]}',
        request.client.host if request.client else None
    )
    
    return {
        'service': service,
        'action': action,
        'stdout': result['stdout'],
        'stderr': result['stderr'],
        'exit_code': result['exit_code'],
    }


# ─── Storage ───

@app.get('/api/storage')
def storage(user: dict = Depends(get_current_user)):
    # Run df and lsblk on the remote host to see real physical disks
    df = run_remote_command(
        "df -h --output=source,fstype,size,used,avail,pcent,target "
        "-x tmpfs -x devtmpfs -x squashfs -x overlay -x fuse.portal "
        "2>/dev/null | grep -v '^none ' | grep -v '^udev '"
    )
    lsblk = run_remote_command(
        "lsblk -o NAME,SIZE,MOUNTPOINT,TYPE,FSTYPE -J --exclude 7 2>/dev/null"
    )

    try:
        block_devices = json.loads(lsblk['stdout']) if lsblk['stdout'] else {}
    except json.JSONDecodeError:
        block_devices = {'error': lsblk['stdout']}

    return {
        'disk_usage': df['stdout'],
        'disk_usage_error': df['stderr'],
        'block_devices': block_devices,
        'lsblk_error': lsblk['stderr'],
        'df_exit_code': df['exit_code'],
        'lsblk_exit_code': lsblk['exit_code'],
    }


def _get_ata_raw(attr: dict | None):
    if attr is None:
        return None
    raw = attr.get('raw')
    if isinstance(raw, dict):
        return raw.get('value', 0)
    return raw


@app.get('/api/storage/health')
def storage_health(user: dict = Depends(get_current_user)):
    lsblk = run_remote_command("lsblk -J -o NAME,TYPE --exclude 7 2>/dev/null")
    disks = []
    try:
        data = json.loads(lsblk['stdout'])
        for d in data.get('blockdevices', []):
            if d.get('type') == 'disk':
                disks.append(d['name'])
    except Exception:
        disks = ["nvme0n1", "nvme1n1", "sda"]

    results = []
    for dev in disks:
        res = run_remote_command(f"smartctl -a -j /dev/{dev} 2>/dev/null")
        if res['exit_code'] not in (0, 4):
            results.append({'device': dev, 'passed': None, 'error': res['stderr'][:200]})
            continue
        try:
            data = json.loads(res['stdout'])
            is_nvme = 'nvme_smart_health_information_log' in data
            nvme_log = data.get('nvme_smart_health_information_log', {})
            ata_attrs = {a.get('name', ''): a for a in data.get('ata_smart_attributes', {}).get('table', [])}
            capacity = data.get('nvme_total_capacity') or data.get('user_capacity', {}).get('bytes', 0)
            results.append({
                'device': dev,
                'type': 'nvme' if is_nvme else 'ata',
                'passed': data.get('smart_status', {}).get('passed', False),
                'temperature': data.get('temperature', {}).get('current', None),
                'power_on_hours': data.get('power_on_time', {}).get('hours', None),
                'model': data.get('model_name', ''),
                'serial': data.get('serial_number', ''),
                'firmware': data.get('firmware_version', ''),
                'capacity': capacity,
                'logical_block_size': data.get('logical_block_size', 0),
                'nvme_version': data.get('nvme_version', ''),
                'critical_warning': nvme_log.get('critical_warning', None),
                'media_errors': nvme_log.get('media_errors', None),
                'percentage_used': nvme_log.get('percentage_used', None),
                'available_spare': nvme_log.get('available_spare', None),
                'available_spare_threshold': nvme_log.get('available_spare_threshold', None),
                'data_units_read': nvme_log.get('data_units_read', None),
                'data_units_written': nvme_log.get('data_units_written', None),
                'host_reads': nvme_log.get('host_reads', None),
                'host_writes': nvme_log.get('host_writes', None),
                'controller_busy_time': nvme_log.get('controller_busy_time', None),
                'power_cycles': nvme_log.get('power_cycles') or data.get('power_cycle_count', None),
                'unsafe_shutdowns': nvme_log.get('unsafe_shutdowns', None),
                'num_err_log_entries': nvme_log.get('num_err_log_entries', None),
                'warning_temp_time': nvme_log.get('warning_temp_time', None),
                'critical_comp_time': nvme_log.get('critical_comp_time', None),
                'temperature_sensors': nvme_log.get('temperature_sensors', None),
                'ata_reallocated_sectors': _get_ata_raw(ata_attrs.get('Reallocated_Sector_Ct')),
                'ata_pending_sectors': _get_ata_raw(ata_attrs.get('Current_Pending_Sector')),
                'ata_uncorrectable': _get_ata_raw(ata_attrs.get('Uncorrectable_Sector_Ct')),
                'ata_power_cycles': _get_ata_raw(ata_attrs.get('Power_Cycle_Count')),
                'ata_media_wear': _get_ata_raw(ata_attrs.get('Media_Wearout_Indicator')),
            })
        except Exception:
            results.append({'device': dev, 'passed': False, 'error': res['stdout'][:200]})
    return {'disks': results}


@app.post('/api/server/reboot')
def reboot_server(request: Request, user: dict = Depends(get_current_user)):
    log_activity(user.get('username', '?'), 'SERVER_REBOOT', 'Reinicio del servidor solicitado', request.client.host if request.client else None)
    result = run_remote_command('systemctl reboot -i 2>/dev/null || shutdown -r now 2>/dev/null || reboot -f')
    return {
        'action': 'reboot',
        'stdout': result['stdout'],
        'stderr': result['stderr'],
        'exit_code': result['exit_code'],
    }


# ─── Docker API ───

@app.get('/api/docker/containers')
def get_docker_containers(user: dict = Depends(get_current_user)):
    res = run_remote_command("docker ps -a --format '{\"ID\":\"{{.ID}}\",\"Names\":\"{{.Names}}\",\"Image\":\"{{.Image}}\",\"State\":\"{{.State}}\",\"Status\":\"{{.Status}}\",\"Ports\":\"{{.Ports}}\"}'")
    containers = []
    for line in res['stdout'].splitlines():
        if line.strip():
            try:
                container = json.loads(line)
                if 'Ports' in container and container['Ports']:
                    ports_list = [p for p in container['Ports'].split(', ') if '30000-30100' not in p]
                    container['Ports'] = ', '.join(ports_list)
                containers.append(container)
            except Exception:
                pass
    return containers


@app.post('/api/docker/containers/{container_id}/{action}')
def control_container(container_id: str, action: str, request: Request, user: dict = Depends(get_current_user)):
    if action not in {'start', 'stop', 'restart', 'remove'}:
        raise HTTPException(status_code=400, detail="Acción no permitida")
    
    import re
    if not re.match(r'^[a-zA-Z0-9_.-]+$', container_id):
        raise HTTPException(status_code=400, detail="ID o nombre de contenedor inválido")
    
    cmd = f"docker {action if action != 'remove' else 'rm -f'} {container_id}"
    res = run_remote_command(cmd)
    
    log_activity(user.get('username', '?'), f'DOCKER_{action.upper()}', f'container={container_id}', request.client.host if request.client else None)
    
    return {
        'exit_code': res['exit_code'],
        'stdout': res['stdout'],
        'stderr': res['stderr']
    }


@app.get('/api/docker/containers/{container_id}/logs')
def get_container_logs(container_id: str, tail: int = 200, user: dict = Depends(get_current_user)):
    import re
    if not re.match(r'^[a-zA-Z0-9_.-]+$', container_id):
        raise HTTPException(status_code=400, detail="ID o nombre de contenedor inválido")
    
    if tail < 1 or tail > 5000:
        raise HTTPException(status_code=400, detail="El límite de logs debe estar entre 1 y 5000 líneas")

    res = run_remote_command(f"docker logs --tail {int(tail)} {container_id} 2>&1")
    logs = res['stdout']
    if res['stderr']:
        logs += "\n" + res['stderr']
    return {'logs': logs}


@app.get('/api/docker/images')
def get_docker_images(user: dict = Depends(get_current_user)):
    res = run_remote_command("docker images --format '{\"ID\":\"{{.ID}}\",\"Repository\":\"{{.Repository}}\",\"Tag\":\"{{.Tag}}\",\"Size\":\"{{.Size}}\",\"CreatedAt\":\"{{.CreatedAt}}\"}'")
    images = []
    for line in res['stdout'].splitlines():
        if line.strip():
            try:
                images.append(json.loads(line))
            except Exception:
                pass
    return images


@app.post('/api/docker/images/{image_id}/remove')
def remove_image(image_id: str, request: Request, user: dict = Depends(get_current_user)):
    import re
    if not re.match(r'^[a-zA-Z0-9_.-]+$', image_id):
        raise HTTPException(status_code=400, detail="ID de imagen inválido")
        
    res = run_remote_command(f"docker rmi -f {image_id}")
    log_activity(user.get('username', '?'), 'DOCKER_IMAGE_REMOVE', f'image={image_id}', request.client.host if request.client else None)
    return {
        'exit_code': res['exit_code'],
        'stdout': res['stdout'],
        'stderr': res['stderr']
    }


@app.get('/api/docker/volumes')
def get_docker_volumes(user: dict = Depends(get_current_user)):
    res = run_remote_command("docker volume ls --format '{\"Name\":\"{{.Name}}\",\"Driver\":\"{{.Driver}}\"}'")
    volumes = []
    for line in res['stdout'].splitlines():
        if line.strip():
            try:
                volumes.append(json.loads(line))
            except Exception:
                pass
    return volumes


@app.post('/api/docker/volumes/{volume_name}/remove')
def remove_volume(volume_name: str, request: Request, user: dict = Depends(get_current_user)):
    import re
    if not re.match(r'^[a-zA-Z0-9_.-]+$', volume_name):
        raise HTTPException(status_code=400, detail="Nombre de volumen inválido")
        
    res = run_remote_command(f"docker volume rm -f {volume_name}")
    log_activity(user.get('username', '?'), 'DOCKER_VOLUME_REMOVE', f'volume={volume_name}', request.client.host if request.client else None)
    return {
        'exit_code': res['exit_code'],
        'stdout': res['stdout'],
        'stderr': res['stderr']
    }


@app.get('/api/docker/networks')
def get_docker_networks(user: dict = Depends(get_current_user)):
    res = run_remote_command("docker network ls --format '{\"ID\":\"{{.ID}}\",\"Name\":\"{{.Name}}\",\"Driver\":\"{{.Driver}}\",\"Scope\":\"{{.Scope}}\"}'")
    networks = []
    for line in res['stdout'].splitlines():
        if line.strip():
            try:
                networks.append(json.loads(line))
            except Exception:
                pass
    return networks


# ─── Network & Connections API ───

@app.get('/api/network/interfaces')
def get_network_interfaces(user: dict = Depends(get_current_user)):
    res = run_remote_command("ip -j addr")
    if res['exit_code'] == 0:
        try:
            return json.loads(res['stdout'])
        except Exception:
            pass
    return {'error': 'No se pudo obtener la información de interfaces', 'details': res['stderr']}


@app.get('/api/network/connections')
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
        recv_q = parts[2]
        send_q = parts[3]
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


@app.post('/api/network/ping')
def run_ping(ping_data: PingRequest, user: dict = Depends(get_current_user)):
    host = ping_data.host.strip()
    if not re.match(r'^[a-zA-Z0-9.\-]+$', host):
        raise HTTPException(status_code=400, detail="Nombre de host o IP no válido")
        
    res = run_remote_command(f"ping -c 3 {host}")
    return {
        'exit_code': res['exit_code'],
        'stdout': res['stdout'],
        'stderr': res['stderr']
    }


# ─── System Monitoring API ───

@app.get('/api/monitoring/stats')
def get_system_stats(user: dict = Depends(get_current_user)):
    # Memory
    res_mem = run_remote_command("free -m | grep Mem | awk '{print $3/$2 * 100.0}'")
    mem_usage = 0.0
    if res_mem['stdout']:
        try: mem_usage = float(res_mem['stdout'])
        except: pass
    
    # CPU
    # top -bn1 format varies slightly, typical user+sys sum:
    res_cpu = run_remote_command("top -bn1 | grep 'Cpu(s)' | awk '{print 100 - $8}'")
    cpu_usage = 0.0
    if res_cpu['stdout']:
        try: cpu_usage = float(res_cpu['stdout'])
        except: pass
        
    return {'cpu_percent': round(cpu_usage, 1), 'ram_percent': round(mem_usage, 1)}

@app.get('/api/monitoring/processes')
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


@app.post('/api/monitoring/processes/kill/{pid}')
def kill_process(pid: str, request: Request, user: dict = Depends(get_current_user)):
    if not pid.isdigit():
        raise HTTPException(status_code=400, detail="PID no válido")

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


# ══════════════════════════════════════════════════════
#  Server Updates Management API
# ══════════════════════════════════════════════════════

SERVICE_COMPOSE = {
    'videototem': '/home/admin/Desktop/MultiTotemVideo',
}
STANDALONE_CONTAINERS = {
    'orthanc': 'orthanc',
    'recetas': 'recetas_app',
    'ekg': 'ekg_manager',
}


@app.get('/api/updates/status')
def updates_status(user: dict = Depends(get_current_user)):
    # Docker images currently present on the host
    images = []
    imgs = run_remote_command(
        "docker images --format '{\"ID\":\"{{.ID}}\",\"Repository\":\"{{.Repository}}\",\"Tag\":\"{{.Tag}}\",\"Size\":\"{{.Size}}\"}'"
    )
    for line in imgs['stdout'].splitlines():
        if line.strip():
            try:
                images.append(json.loads(line))
            except Exception:
                pass

    # Git repos
    git = run_remote_command("find /home/admin/Desktop -maxdepth 2 -name '.git' -type d")
    repos = []
    for line in git['stdout'].splitlines():
        if line.strip():
            path = line.replace('/.git', '')
            repos.append({'name': path.split('/')[-1], 'path': path})

    return {'docker_images': images, 'git_repos': repos}


@app.post('/api/updates/os/check')
def os_check_updates(request: Request, user: dict = Depends(get_current_user)):
    res = run_remote_command("apt update -qq 2>&1 && apt list --upgradable 2>/dev/null", timeout=180)
    packages = []
    if res['stdout']:
        for line in res['stdout'].splitlines():
            if '[upgradable]' in line:
                # Format: name/stable version arch [upgradable from: old]
                parts = line.split()
                name = parts[0].split('/')[0] if parts else line
                packages.append(line.strip())

    log_activity(user.get('username', '?'), 'OS_UPDATE_CHECK', f'available={len(packages)}', request.client.host if request.client else None)
    return {
        'exit_code': res['exit_code'],
        'available_count': len(packages),
        'packages': packages,
        'stdout': res['stdout'],
        'stderr': res['stderr'],
    }


@app.post('/api/updates/os/upgrade')
def os_upgrade(request: Request, user: dict = Depends(get_current_user)):
    res = run_remote_command("apt upgrade -y 2>&1", timeout=900)
    log_activity(user.get('username', '?'), 'OS_UPDATE_UPGRADE', f'exit_code={res["exit_code"]}', request.client.host if request.client else None)
    return {
        'exit_code': res['exit_code'],
        'stdout': res['stdout'],
        'stderr': res['stderr'],
    }


@app.post('/api/updates/os/clean')
def os_clean(request: Request, user: dict = Depends(get_current_user)):
    res = run_remote_command("apt autoremove -y 2>&1 && apt autoclean 2>&1", timeout=300)
    log_activity(user.get('username', '?'), 'OS_UPDATE_CLEAN', f'exit_code={res["exit_code"]}', request.client.host if request.client else None)
    return {
        'exit_code': res['exit_code'],
        'stdout': res['stdout'],
        'stderr': res['stderr'],
    }


@app.post('/api/updates/docker/pull')
def docker_update(request: Request, user: dict = Depends(get_current_user)):
    results = []

    # Compose-based stacks
    for name, compose_path in SERVICE_COMPOSE.items():
        pull = run_remote_command(f"docker compose -f {compose_path}/docker-compose.yml pull 2>&1", timeout=600)
        up = run_remote_command(f"docker compose -f {compose_path}/docker-compose.yml up -d 2>&1", timeout=300)
        results.append({
            'service': name,
            'type': 'compose',
            'pull_exit_code': pull['exit_code'],
            'pull_stdout': pull['stdout'],
            'pull_stderr': pull['stderr'],
            'up_exit_code': up['exit_code'],
            'up_stdout': up['stdout'],
            'up_stderr': up['stderr'],
        })

    # Standalone containers: pull current image and recreate
    for name, container in STANDALONE_CONTAINERS.items():
        inspect = run_remote_command(f"docker inspect -f '{{{{.Config.Image}}}}' {container} 2>/dev/null")
        image = inspect['stdout'].strip()
        if not image:
            results.append({'service': name, 'type': 'container', 'error': f'Contenedor {container} no encontrado'})
            continue
        pull = run_remote_command(f"docker pull {image} 2>&1", timeout=600)
        restart = run_remote_command(f"docker restart {container} 2>&1", timeout=120)
        results.append({
            'service': name,
            'type': 'container',
            'image': image,
            'pull_exit_code': pull['exit_code'],
            'pull_stdout': pull['stdout'],
            'pull_stderr': pull['stderr'],
            'restart_exit_code': restart['exit_code'],
            'restart_stdout': restart['stdout'],
            'restart_stderr': restart['stderr'],
        })

    log_activity(user.get('username', '?'), 'DOCKER_UPDATE', f'services={len(results)}', request.client.host if request.client else None)
    return {'results': results}


# ══════════════════════════════════════════════════════
#  Git Management API
# ══════════════════════════════════════════════════════

@app.get('/api/git/repos')
def list_git_repos(user: dict = Depends(get_current_user)):
    res = run_remote_command("find /home/admin/Desktop -maxdepth 2 -name '.git' -type d")
    repos = []
    for line in res['stdout'].splitlines():
        if line.strip():
            path = line.replace('/.git', '')
            name = path.split('/')[-1]
            repos.append({
                'name': name,
                'path': path
            })
    return repos

@app.post('/api/git/{repo_name}/pull')
def git_pull(repo_name: str, request: Request, user: dict = Depends(get_current_user)):
    import re
    if not re.match(r'^[a-zA-Z0-9_.-]+$', repo_name):
        raise HTTPException(status_code=400, detail="Invalid repo name")
        
    path = f"/home/admin/Desktop/{repo_name}"
    cmd = f"cd {path} && git pull"
    res = run_remote_command(cmd)
    
    log_activity(user.get('username', '?'), 'GIT_PULL', f'repo={repo_name}', request.client.host if request.client else None)
    
    return {
        'exit_code': res['exit_code'],
        'stdout': res['stdout'],
        'stderr': res['stderr']
    }

@app.post('/api/git/{repo_name}/push')
def git_push(repo_name: str, request: Request, user: dict = Depends(get_current_user)):
    import re
    if not re.match(r'^[a-zA-Z0-9_.-]+$', repo_name):
        raise HTTPException(status_code=400, detail="Invalid repo name")
        
    path = f"/home/admin/Desktop/{repo_name}"
    cmd = f"cd {path} && git add . && git commit -m 'Actualización vía ServerManager'; git push"
    res = run_remote_command(cmd)
    
    log_activity(user.get('username', '?'), 'GIT_PUSH', f'repo={repo_name}', request.client.host if request.client else None)
    
    return {
        'exit_code': res['exit_code'],
        'stdout': res['stdout'],
        'stderr': res['stderr']
    }

# ══════════════════════════════════════════════════════
#  User Management API
# ══════════════════════════════════════════════════════

@app.get('/api/system-users')
def get_system_users(user: dict = Depends(get_current_user)):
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


@app.get('/api/users')
def list_users(user: dict = Depends(get_current_user)):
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


@app.post('/api/users')
def create_user(data: CreateUserRequest, request: Request, user: dict = Depends(get_current_user)):
    username = data.username.strip()
    if data.role not in ('admin', 'superadmin', 'viewer'):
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


@app.put('/api/users/{user_id}')
def update_user(user_id: int, data: UpdateUserRequest, request: Request, user: dict = Depends(get_current_user)):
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
        if data.role not in ('admin', 'superadmin', 'viewer'):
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


@app.delete('/api/users/{user_id}')
def delete_user(user_id: int, request: Request, user: dict = Depends(get_current_user)):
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

@app.get('/api/logs')
def get_activity_logs(limit: int = 200, user: dict = Depends(get_current_user)):
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute(
        "SELECT id, username, action, details, ip_address, created_at FROM activity_log ORDER BY created_at DESC LIMIT ?",
        (min(limit, 500),)
    )
    logs = [dict(r) for r in cursor.fetchall()]
    conn.close()
    return logs


# ══════════════════════════════════════════════════════
#  Service Credentials & Docker Inspect API
# ══════════════════════════════════════════════════════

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


@app.get('/api/services/inspect/{container_name}')
def inspect_container(container_name: str, user: dict = Depends(get_current_user)):
    import re
    if not re.match(r'^[a-zA-Z0-9_.-]+$', container_name):
        raise HTTPException(status_code=400, detail="Nombre de contenedor no válido")
        
    res = run_remote_command(f"docker inspect {container_name}")
    if res['exit_code'] != 0 or not res['stdout']:
        raise HTTPException(status_code=404, detail=f"Contenedor {container_name} no encontrado")
        
    try:
        data = json.loads(res['stdout'])
        if not data or not isinstance(data, list):
            raise HTTPException(status_code=500, detail="Formato de respuesta inválido de docker inspect")
        c = data[0]
        
        # State
        state = c.get('State', {})
        status = state.get('Status', 'unknown')
        
        # Image
        config = c.get('Config', {})
        image = config.get('Image', '')
        
        # Network & IP
        network_settings = c.get('NetworkSettings', {})
        networks = {}
        for net_name, net_data in network_settings.get('Networks', {}).items():
            networks[net_name] = {
                'ip_address': net_data.get('IPAddress', ''),
                'gateway': net_data.get('Gateway', '')
            }
            
        # Ports
        ports = []
        for port_proto, bindings in network_settings.get('Ports', {}).items():
            # Filter out passive FTP range from the visualizer
            try:
                port_num = int(port_proto.split('/')[0])
                if 30000 <= port_num <= 30100:
                    continue
            except Exception:
                pass
                
            host_ports = []
            if bindings:
                for b in bindings:
                    host_ports.append(f"{b.get('HostIp', '')}:{b.get('HostPort', '')}")
            ports.append({
                'container_port': port_proto,
                'host_bindings': host_ports
            })
            
        # Mounts
        mounts = []
        for m in c.get('Mounts', []):
            mounts.append({
                'source': m.get('Source', ''),
                'destination': m.get('Destination', ''),
                'mode': m.get('Mode', ''),
                'rw': m.get('RW', True)
            })
            
        return {
            'name': container_name,
            'status': status,
            'image': image,
            'networks': networks,
            'ports': ports,
            'mounts': mounts
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Error al parsear inspect: {e}")


class VerifyAuthRequest(BaseModel):
    service: str
    username: str
    password: str

@app.post('/api/auth/verify')
def verify_service_auth(data: VerifyAuthRequest):
    if data.service not in ('recetas', 'ekg', 'orthanc', 'videototem'):
        raise HTTPException(status_code=400, detail="Servicio no válido")

    try:
        conn = get_db_connection()
        cursor = conn.cursor()
        cursor.execute(
            "SELECT username FROM service_credentials WHERE service = ? AND username = ? AND password = ?",
            (data.service, data.username.strip(), data.password)
        )
        row = cursor.fetchone()
        conn.close()
        if row:
            return {"valid": True, "username": row['username']}
    except Exception as e:
        print(f"[Auth Verify] Error: {e}")

    return {"valid": False}


@app.get('/api/service-credentials/{service}')
def get_service_credentials(service: str, user: dict = Depends(get_current_user)):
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


@app.post('/api/service-credentials')
def create_service_credential(data: ServiceCredentialCreate, request: Request, user: dict = Depends(get_current_user)):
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


@app.put('/api/service-credentials/{cred_id}')
def update_service_credential(cred_id: int, data: ServiceCredentialUpdate, request: Request, user: dict = Depends(get_current_user)):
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


@app.delete('/api/service-credentials/{cred_id}')
def delete_service_credential(cred_id: int, request: Request, user: dict = Depends(get_current_user)):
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


# ─── Service User Management (Recetas and EKG Manager) ───

class ServiceUserRequest(BaseModel):
    service: str  # 'recetas' or 'ekg'
    username: str
    password: str

class UpdateServiceUserPasswordRequest(BaseModel):
    password: str

def get_service_db_connection(service: str):
    if service == 'recetas':
        db_path = "/app/data/recetas.db"
    elif service == 'ekg':
        db_path = "/app/data/ekg.db"
    else:
        raise HTTPException(status_code=400, detail="Servicio no válido")
    
    if not os.path.exists(db_path):
        raise HTTPException(status_code=404, detail=f"Base de datos del servicio {service} no encontrada")
        
    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    return conn

@app.get('/api/services/users')
def list_services_users(user: dict = Depends(get_current_user)):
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

@app.post('/api/services/users')
def create_service_user(req: ServiceUserRequest, user: dict = Depends(get_current_user)):
    username = req.username.strip()
    if not username:
        raise HTTPException(status_code=400, detail="El usuario no puede estar vacío")
        
    import re
    if not re.match(r'^[a-zA-Z0-9_-]+$', username):
        raise HTTPException(status_code=400, detail="El nombre de usuario contiene caracteres no válidos")

    try:
        conn = get_service_db_connection(req.service)
        cursor = conn.cursor()
        cursor.execute("INSERT INTO users (username, password) VALUES (?, ?)", (username, req.password))
        conn.commit()
        conn.close()
        log_activity(user['username'], 'CREATE_SERVICE_USER', f"Usuario {username} creado en {req.service}")
    except sqlite3.IntegrityError:
        raise HTTPException(status_code=400, detail=f"El usuario {username} ya existe en {req.service}")
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
        
    return {"success": True, "message": "Usuario creado correctamente"}

@app.put('/api/services/users/{service}/{username}')
def update_service_user_password(service: str, username: str, req: UpdateServiceUserPasswordRequest, user: dict = Depends(get_current_user)):
    try:
        conn = get_service_db_connection(service)
        cursor = conn.cursor()
        cursor.execute("UPDATE users SET password = ? WHERE username = ?", (req.password, username))
        conn.commit()
        conn.close()
        log_activity(user['username'], 'UPDATE_SERVICE_USER', f"Contraseña actualizada para {username} en {service}")
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
        
    return {"success": True, "message": "Contraseña actualizada correctamente"}

@app.delete('/api/services/users/{service}/{username}')
def delete_service_user(service: str, username: str, user: dict = Depends(get_current_user)):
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
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
        
    return {"success": True, "message": "Usuario eliminado correctamente"}


# ══════════════════════════════════════════════════════
#  Scheduling API
# ══════════════════════════════════════════════════════

class ScheduleCreate(BaseModel):
    container_name: str
    action: str
    cron_expression: str

@app.get('/api/schedules/{container_name}')
def get_schedules(container_name: str, user: dict = Depends(get_current_user)):
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("SELECT * FROM container_schedules WHERE container_name = ? ORDER BY created_at DESC", (container_name,))
    schedules = [dict(row) for row in cursor.fetchall()]
    conn.close()
    return schedules

@app.post('/api/schedules')
def create_schedule(data: ScheduleCreate, user: dict = Depends(get_current_user)):
    if data.action not in ['start', 'stop']:
        raise HTTPException(status_code=400, detail="Action must be start or stop")
    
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

@app.delete('/api/schedules/{schedule_id}')
def delete_schedule(schedule_id: int, user: dict = Depends(get_current_user)):
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("DELETE FROM container_schedules WHERE id = ?", (schedule_id,))
    conn.commit()
    conn.close()
    
    reload_schedules()
    log_activity(user.get('username', '?'), 'SCHEDULE_DELETED', f"ID: {schedule_id}")
    return {"status": "success"}


@app.exception_handler(HTTPException)
def http_exception_handler(request: Request, exc: HTTPException):
    return JSONResponse(status_code=exc.status_code, content={'detail': exc.detail})
