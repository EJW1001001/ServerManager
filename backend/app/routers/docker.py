"""Docker containers, images, volumes and networks on the managed host."""
import json

from fastapi import APIRouter, Depends, HTTPException, Request

from ..database import (
    log_activity,
)
from ..remote import run_remote_command
from ..security import get_current_user, require_admin
from ..validators import is_safe_name

router = APIRouter(prefix="/api")

# ─── Docker API ───

@router.get('/docker/containers')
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


@router.post('/docker/containers/{container_id}/{action}')
def control_container(container_id: str, action: str, request: Request, user: dict = Depends(require_admin)):
    if action not in {'start', 'stop', 'restart', 'remove'}:
        raise HTTPException(status_code=400, detail="Acción no permitida")
    if not is_safe_name(container_id):
        raise HTTPException(status_code=400, detail="ID o nombre de contenedor inválido")
    
    cmd = f"docker {action if action != 'remove' else 'rm -f'} {container_id}"
    res = run_remote_command(cmd)
    
    log_activity(user.get('username', '?'), f'DOCKER_{action.upper()}', f'container={container_id}', request.client.host if request.client else None)
    
    return {
        'exit_code': res['exit_code'],
        'stdout': res['stdout'],
        'stderr': res['stderr']
    }


@router.get('/docker/containers/{container_id}/logs')
def get_container_logs(container_id: str, tail: int = 200, user: dict = Depends(get_current_user)):
    if not is_safe_name(container_id):
        raise HTTPException(status_code=400, detail="ID o nombre de contenedor inválido")
    
    if tail < 1 or tail > 5000:
        raise HTTPException(status_code=400, detail="El límite de logs debe estar entre 1 y 5000 líneas")

    res = run_remote_command(f"docker logs --tail {int(tail)} {container_id} 2>&1")
    logs = res['stdout']
    if res['stderr']:
        logs += "\n" + res['stderr']
    return {'logs': logs}


@router.get('/docker/images')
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


@router.post('/docker/images/{image_id}/remove')
def remove_image(image_id: str, request: Request, user: dict = Depends(require_admin)):
    if not is_safe_name(image_id):
        raise HTTPException(status_code=400, detail="ID de imagen inválido")
        
    res = run_remote_command(f"docker rmi -f {image_id}")
    log_activity(user.get('username', '?'), 'DOCKER_IMAGE_REMOVE', f'image={image_id}', request.client.host if request.client else None)
    return {
        'exit_code': res['exit_code'],
        'stdout': res['stdout'],
        'stderr': res['stderr']
    }


@router.get('/docker/volumes')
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


@router.post('/docker/volumes/{volume_name}/remove')
def remove_volume(volume_name: str, request: Request, user: dict = Depends(require_admin)):
    if not is_safe_name(volume_name):
        raise HTTPException(status_code=400, detail="Nombre de volumen inválido")
        
    res = run_remote_command(f"docker volume rm -f {volume_name}")
    log_activity(user.get('username', '?'), 'DOCKER_VOLUME_REMOVE', f'volume={volume_name}', request.client.host if request.client else None)
    return {
        'exit_code': res['exit_code'],
        'stdout': res['stdout'],
        'stderr': res['stderr']
    }


@router.get('/docker/networks')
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


@router.get('/services/inspect/{container_name}')
def inspect_container(container_name: str, user: dict = Depends(get_current_user)):
    if not is_safe_name(container_name):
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
