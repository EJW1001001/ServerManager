"""Health, service metadata, dashboard, storage and host reboot."""
import json

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi import status as http_status

from ..config import settings
from ..database import (
    log_activity,
)
from ..remote import run_remote_command
from ..security import get_current_user, require_admin
from ..validators import is_safe_name

router = APIRouter(prefix="/api")

@router.get('/health')
def health():
    return {'status': 'ok'}


def _url(port: int) -> str:
    return f"http://{settings.public_host}:{port}"


@router.get('/services/config')
def get_services_config(user: dict = Depends(get_current_user)):
    """Deployment-specific service metadata consumed by the frontend."""
    return {
        'public_host': settings.public_host,
        'orthanc': {
            'name': 'Orthanc DICOM',
            'url': _url(8042),
            'container': settings.orthanc_container,
        },
        'recetas': {
            'name': 'Recetas App',
            'url': _url(4001),
            'container': settings.recetas_container,
        },
        'ekg': {
            'name': 'Electrocardiogramas',
            'url': _url(4000),
            'container': settings.ekg_container,
        },
        'videototem': {
            'name': 'VideoTotem',
            'url': _url(7070),
            'studio_url': _url(3001),
            'api_url': _url(8000),
            'compose_path': settings.videototem_compose_dir,
        },
    }


# ─── Dashboard ───

@router.get('/dashboard')
def dashboard_status(user: dict = Depends(get_current_user)):
    # Orthanc: check via Docker
    orthanc = run_remote_command(f'docker ps --filter name=^/{settings.orthanc_container}$ --format "{{{{.Status}}}}" 2>/dev/null')
    status = orthanc['stdout'].strip() if orthanc['stdout'] else ''
    orthanc['stdout'] = 'active' if status.startswith('Up') else 'inactive'
    
    # Recetas: check via Docker
    recetas = run_remote_command(f'docker ps --filter name=^/{settings.recetas_container}$ --format "{{{{.Status}}}}" 2>/dev/null')
    recetas_status = recetas['stdout'].strip() if recetas['stdout'] else ''
    recetas['stdout'] = 'active' if recetas_status.startswith('Up') else 'inactive'

    # EKG: check via Docker
    ekg = run_remote_command(f'docker ps --filter name=^/{settings.ekg_container}$ --format "{{{{.Status}}}}" 2>/dev/null')
    ekg_status = ekg['stdout'].strip() if ekg['stdout'] else ''
    ekg['stdout'] = 'active' if ekg_status.startswith('Up') else 'inactive'

    # VideoTotem: check all containers, not just running ones
    compose_file = f'{settings.videototem_compose_dir}/docker-compose.yml'
    video_all = run_remote_command(
        f'docker compose -f {compose_file} ps '
        '--format "{{.Name}}|{{.Status}}" 2>/dev/null'
    )
    video_running = run_remote_command(
        f'docker compose -f {compose_file} ps '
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
    """Map a (service, action) pair to a fixed docker command. No user input is interpolated."""
    containers = {
        'orthanc': settings.orthanc_container,
        'recetas': settings.recetas_container,
        'ekg': settings.ekg_container,
    }
    if service in containers:
        return f'docker {action} {containers[service]}'

    if service == 'videototem':
        compose_file = f'{settings.videototem_compose_dir}/docker-compose.yml'
        compose_action = {'restart': 'restart', 'start': 'up -d', 'stop': 'stop'}[action]
        return f'docker compose -f {compose_file} {compose_action}'

    raise HTTPException(status_code=http_status.HTTP_404_NOT_FOUND, detail='Service not found')


@router.post('/service/{service}/{action}')
def control_service(service: str, action: str, request: Request, user: dict = Depends(require_admin)):
    if action not in {'start', 'stop', 'restart'}:
        raise HTTPException(status_code=http_status.HTTP_400_BAD_REQUEST, detail='Invalid action')

    command = build_service_command(service, action)
    result = run_remote_command(command)
    
    log_activity(
        user.get('username', '?'),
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

@router.get('/storage')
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


@router.get('/storage/health')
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
        if not is_safe_name(dev):
            continue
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


@router.post('/server/reboot')
def reboot_server(request: Request, user: dict = Depends(require_admin)):
    log_activity(user.get('username', '?'), 'SERVER_REBOOT', 'Reinicio del servidor solicitado', request.client.host if request.client else None)
    result = run_remote_command('systemctl reboot -i 2>/dev/null || shutdown -r now 2>/dev/null || reboot -f')
    return {
        'action': 'reboot',
        'stdout': result['stdout'],
        'stderr': result['stderr'],
        'exit_code': result['exit_code'],
    }
