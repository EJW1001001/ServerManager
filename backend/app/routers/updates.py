"""APT, Docker image and Git repository updates."""
import json
import re

from fastapi import APIRouter, Depends, HTTPException, Request

from ..config import settings
from ..database import (
    log_activity,
)
from ..remote import run_remote_command
from ..security import get_current_user, require_admin
from ..validators import is_safe_name

router = APIRouter(prefix="/api")

# ══════════════════════════════════════════════════════
#  Server Updates Management API
# ══════════════════════════════════════════════════════

IMAGE_RE = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9_./:@-]{0,254}$")


def _service_compose() -> dict:
    return {'videototem': settings.videototem_compose_dir}


def _standalone_containers() -> dict:
    return {
        'orthanc': settings.orthanc_container,
        'recetas': settings.recetas_container,
        'ekg': settings.ekg_container,
    }


def _find_git_repos() -> list[dict]:
    res = run_remote_command(f"find {settings.services_base_dir} -maxdepth 2 -name '.git' -type d")
    repos = []
    for line in res['stdout'].splitlines():
        if line.strip():
            path = line.strip()[: -len('/.git')] if line.strip().endswith('/.git') else line.strip()
            repos.append({'name': path.split('/')[-1], 'path': path})
    return repos


@router.get('/updates/status')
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

    return {'docker_images': images, 'git_repos': _find_git_repos()}


@router.post('/updates/os/check')
def os_check_updates(request: Request, user: dict = Depends(require_admin)):
    res = run_remote_command("apt update -qq 2>&1 && apt list --upgradable 2>/dev/null", timeout=180)
    packages = []
    if res['stdout']:
        for line in res['stdout'].splitlines():
            if '[upgradable]' in line:
                # Format: name/stable version arch [upgradable from: old]
                packages.append(line.strip())

    log_activity(user.get('username', '?'), 'OS_UPDATE_CHECK', f'available={len(packages)}', request.client.host if request.client else None)
    return {
        'exit_code': res['exit_code'],
        'available_count': len(packages),
        'packages': packages,
        'stdout': res['stdout'],
        'stderr': res['stderr'],
    }


@router.post('/updates/os/upgrade')
def os_upgrade(request: Request, user: dict = Depends(require_admin)):
    res = run_remote_command("apt upgrade -y 2>&1", timeout=900)
    log_activity(user.get('username', '?'), 'OS_UPDATE_UPGRADE', f'exit_code={res["exit_code"]}', request.client.host if request.client else None)
    return {
        'exit_code': res['exit_code'],
        'stdout': res['stdout'],
        'stderr': res['stderr'],
    }


@router.post('/updates/os/clean')
def os_clean(request: Request, user: dict = Depends(require_admin)):
    res = run_remote_command("apt autoremove -y 2>&1 && apt autoclean 2>&1", timeout=300)
    log_activity(user.get('username', '?'), 'OS_UPDATE_CLEAN', f'exit_code={res["exit_code"]}', request.client.host if request.client else None)
    return {
        'exit_code': res['exit_code'],
        'stdout': res['stdout'],
        'stderr': res['stderr'],
    }


@router.post('/updates/docker/pull')
def docker_update(request: Request, user: dict = Depends(require_admin)):
    results = []

    # Compose-based stacks
    for name, compose_path in _service_compose().items():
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
    for name, container in _standalone_containers().items():
        inspect = run_remote_command(f"docker inspect -f '{{{{.Config.Image}}}}' {container} 2>/dev/null")
        image = inspect['stdout'].strip()
        if not image or not IMAGE_RE.match(image):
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

@router.get('/git/repos')
def list_git_repos(user: dict = Depends(get_current_user)):
    return _find_git_repos()

@router.post('/git/{repo_name}/pull')
def git_pull(repo_name: str, request: Request, user: dict = Depends(require_admin)):
    if not is_safe_name(repo_name):
        raise HTTPException(status_code=400, detail="Invalid repo name")
        
    path = f"{settings.services_base_dir}/{repo_name}"
    cmd = f"cd {path} && git pull"
    res = run_remote_command(cmd)
    
    log_activity(user.get('username', '?'), 'GIT_PULL', f'repo={repo_name}', request.client.host if request.client else None)
    
    return {
        'exit_code': res['exit_code'],
        'stdout': res['stdout'],
        'stderr': res['stderr']
    }

@router.post('/git/{repo_name}/push')
def git_push(repo_name: str, request: Request, user: dict = Depends(require_admin)):
    if not is_safe_name(repo_name):
        raise HTTPException(status_code=400, detail="Invalid repo name")
        
    path = f"{settings.services_base_dir}/{repo_name}"
    # Only stage already-tracked files (git add -u) so that local databases,
    # .env files or other untracked artefacts are never committed by accident.
    cmd = f"cd {path} && git add -u && git commit -m 'Actualización vía ServerManager'; git push"
    res = run_remote_command(cmd)
    
    log_activity(user.get('username', '?'), 'GIT_PUSH', f'repo={repo_name}', request.client.host if request.client else None)
    
    return {
        'exit_code': res['exit_code'],
        'stdout': res['stdout'],
        'stderr': res['stderr']
    }
