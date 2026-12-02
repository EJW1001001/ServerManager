"""Health, service metadata, dashboard, storage and host reboot."""
import json
import shlex

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi import status as http_status

from ..config import settings
from ..database import (
    log_activity,
)
from ..remote import run_remote_command
from ..security import get_current_user, require_admin
from ..services import (
    InvalidActionError,
    ManagedService,
    UnknownServiceError,
    build_service_command,
    compose_ps_command,
    container_status_command,
    get_service,
    get_services,
)
from ..validators import is_safe_name

router = APIRouter(prefix="/api")

@router.get('/health')
def health():
    return {'status': 'ok'}


@router.get('/services/config')
def get_services_config(user: dict = Depends(get_current_user)):
    """Deployment-specific service metadata consumed by the frontend."""
    return {
        'public_host': settings.public_host,
        'services': [svc.public_dict(settings.public_host) for svc in get_services().values()],
    }


# ─── Service status ───

def _container_status(svc: ManagedService) -> dict:
    res = run_remote_command(container_status_command(svc.container))
    is_up = (res['stdout'] or '').strip().startswith('Up')
    return {
        'type': 'container',
        'status': 'active' if is_up else 'inactive',
        'exit_code': res['exit_code'],
        'error': res['stderr'],
    }


def _compose_status(svc: ManagedService) -> dict:
    all_res = run_remote_command(compose_ps_command(svc.compose_file))
    running_res = run_remote_command(compose_ps_command(svc.compose_file, running_only=True))

    all_services = []
    for line in (all_res['stdout'] or '').splitlines():
        if '|' in line:
            name, status = line.split('|', 1)
            all_services.append({'name': name.strip(), 'status': status.strip()})
    running = [s.strip() for s in (running_res['stdout'] or '').splitlines() if s.strip()]

    if not all_services:
        status = 'unknown'
    elif not running:
        status = 'inactive'
    elif len(running) == len(all_services):
        status = 'active'
    else:
        status = 'partial'
    return {
        'type': 'compose',
        'status': status,
        'running_services': running,
        'all_services': all_services,
        'exit_code': all_res['exit_code'],
        'error': all_res['stderr'],
    }


def service_status(svc: ManagedService) -> dict:
    return _container_status(svc) if svc.type == 'container' else _compose_status(svc)


@router.get('/services/{service_id}/status')
def get_service_status(service_id: str, user: dict = Depends(get_current_user)):
    svc = get_service(service_id)
    if svc is None:
        raise HTTPException(status_code=http_status.HTTP_404_NOT_FOUND, detail='Service not found')
    return service_status(svc)


# ─── Dashboard ───

@router.get('/dashboard')
def dashboard_status(user: dict = Depends(get_current_user)):
    uptime = run_remote_command('uptime')
    hostname = run_remote_command('hostname')
    memory = run_remote_command("free -h | awk 'NR==2{printf \"%s/%s (%.1f%%)\", $3,$2,$3/$2*100}'")
    cpu = run_remote_command("top -bn1 | grep 'Cpu(s)' | awk '{printf \"%.1f%%\", $2+$4}'")

    return {
        'server': {
            'hostname': hostname['stdout'] or 'unknown',
            'uptime': uptime['stdout'],
            'status': 'online' if uptime['exit_code'] == 0 else 'offline',
            'memory': memory['stdout'] or 'N/A',
            'cpu': cpu['stdout'] or 'N/A',
        },
        'services': {sid: service_status(svc) for sid, svc in get_services().items()},
    }


@router.post('/service/{service}/{action}')
def control_service(service: str, action: str, request: Request, user: dict = Depends(require_admin)):
    # build_service_command re-validates both values itself (defense in depth)
    try:
        command = build_service_command(service, action)
    except InvalidActionError:
        raise HTTPException(status_code=http_status.HTTP_400_BAD_REQUEST, detail='Invalid action')
    except UnknownServiceError:
        raise HTTPException(status_code=http_status.HTTP_404_NOT_FOUND, detail='Service not found')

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
        res = run_remote_command(f"smartctl -a -j {shlex.quote('/dev/' + dev)} 2>/dev/null")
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
