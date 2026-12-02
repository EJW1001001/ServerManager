"""Bridge to the managed host.

All shell commands issued by the API go through :func:`run_remote_command`,
which executes them on ``SSH_HOST`` over SSH. Callers are responsible for
validating any user-supplied fragment (see :mod:`app.validators`) before it is
interpolated into a command string.

With ``REMOTE_MODE=mock`` no connection is made and a small set of canned
outputs is returned instead, so the panel can be started and tested without a
real server.
"""
import json
import re

import paramiko

from .config import settings

SUDO_COMMANDS = {"systemctl", "journalctl", "smartctl", "ss", "kill", "shutdown", "reboot", "apt"}


def _result(stdout: str = "", stderr: str = "", exit_code: int = 0) -> dict:
    return {"stdout": stdout, "stderr": stderr, "exit_code": exit_code}


def _ssh_client() -> paramiko.SSHClient:
    client = paramiko.SSHClient()
    if settings.ssh_known_hosts:
        client.load_host_keys(settings.ssh_known_hosts)
        client.set_missing_host_key_policy(paramiko.RejectPolicy())
    else:
        # Trust-on-first-use. Set SSH_KNOWN_HOSTS to pin the host key instead.
        client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    return client


# ─── Mock backend (REMOTE_MODE=mock) ───
# Canned data that matches services.example.yaml, so the demo shows a mix of
# running/stopped containers and a compose stack.

_MOCK_CONTAINERS = [
    {"ID": "a1b2c3d4e5f6", "Names": "dicom-server", "Image": "orthancteam/orthanc:latest", "State": "running", "Status": "Up 2 hours", "Ports": "0.0.0.0:8042->8042/tcp"},
    {"ID": "b2c3d4e5f6a1", "Names": "web-app", "Image": "example/web-app:latest", "State": "exited", "Status": "Exited (0) 1 hour ago", "Ports": ""},
    {"ID": "c3d4e5f6a1b2", "Names": "media-stack-web-1", "Image": "nginx:stable", "State": "running", "Status": "Up 3 hours", "Ports": "0.0.0.0:7070->80/tcp"},
    {"ID": "d4e5f6a1b2c3", "Names": "media-stack-db-1", "Image": "postgres:16", "State": "running", "Status": "Up 3 hours", "Ports": "5432/tcp"},
]
_MOCK_RUNNING = {c["Names"] for c in _MOCK_CONTAINERS if c["State"] == "running"}
_MOCK_FILTER_RE = re.compile(r"name=\^/([A-Za-z0-9_.-]+)\$")


def _mock_command(command: str) -> dict:
    if command.startswith("docker ps -a"):
        return _result("\n".join(json.dumps(c) for c in _MOCK_CONTAINERS))
    if command.startswith("docker ps --filter"):
        match = _MOCK_FILTER_RE.search(command)
        name = match.group(1) if match else ""
        return _result("Up 2 hours" if name in _MOCK_RUNNING else "")
    if command.startswith("docker compose -f") and " ps " in command:
        stack = [c for c in _MOCK_CONTAINERS if c["Names"].startswith("media-stack-")]
        if "status=running" in command:
            return _result("\n".join(c["Names"] for c in stack if c["State"] == "running"))
        return _result("\n".join(f"{c['Names']}|{c['Status']}" for c in stack))
    if command.startswith("docker inspect") and "-f" not in command.split():
        name = command.split()[-1].strip("'")
        container = next((c for c in _MOCK_CONTAINERS if c["Names"] == name), None)
        if not container:
            return _result(stderr=f"Error: No such object: {name}", exit_code=1)
        return _result(json.dumps([{
            "State": {"Status": container["State"]},
            "Config": {"Image": container["Image"]},
            "NetworkSettings": {"Networks": {"bridge": {"IPAddress": "172.17.0.2", "Gateway": "172.17.0.1"}}, "Ports": {}},
            "Mounts": [{"Source": f"/var/lib/docker/volumes/{name}-data/_data", "Destination": "/data", "Mode": "", "RW": True}],
        }]))
    if command.startswith("docker"):
        # start/stop/restart/compose up etc. succeed silently in the demo
        return _result("")
    if command == "hostname":
        return _result("demo-server")
    if command == "uptime":
        return _result(" 10:00:00 up 3 days,  2:01,  1 user,  load average: 0.10, 0.12, 0.09")
    if command.startswith("free -h"):
        return _result("3.1G/15G (20.7%)")
    if command.startswith("free -m"):
        return _result("20.7")
    if command.startswith("top -bn1"):
        return _result("7.5")
    if command.startswith("df -h"):
        return _result(
            "Filesystem     Type  Size  Used Avail Use% Mounted on\n"
            "/dev/sda1      ext4  100G   40G   60G  40% /"
        )
    if command.startswith("lsblk"):
        return _result(json.dumps({"blockdevices": [{"name": "sda", "size": "100G", "type": "disk"}]}))
    if command.startswith("ip -j addr"):
        return _result(json.dumps([
            {"ifname": "lo", "mtu": 65536, "flags": ["LOOPBACK", "UP"], "addr_info": [{"local": "127.0.0.1", "prefixlen": 8}]},
            {"ifname": "eth0", "mtu": 1500, "flags": ["BROADCAST", "UP"], "addr_info": [{"local": "192.0.2.10", "prefixlen": 24}]},
        ]))
    if command == "cat /etc/passwd":
        return _result("demo:x:1000:1000:Demo:/home/demo:/bin/bash")
    if command.startswith("getent passwd"):
        user = command.split()[-1].strip("'")
        return _result("demo:x:1000:1000:Demo:/home/demo:/bin/bash") if user == "demo" else _result("", exit_code=2)
    return _result("")


def run_remote_command(command: str, timeout: int = 60) -> dict:
    """Execute ``command`` on the managed host and return stdout/stderr/exit code."""
    if settings.remote_mode == "mock":
        return _mock_command(command.strip())

    if not settings.ssh_host or not settings.ssh_user:
        return _result(
            stderr="Error: SSH_HOST y SSH_USER deben estar configurados (ver .env.example).",
            exit_code=-1,
        )

    command_str = command.strip()
    cmd_base = command_str.split()[0] if command_str else ""

    needs_sudo = settings.ssh_user != "root" and cmd_base in SUDO_COMMANDS
    if needs_sudo and not command_str.startswith("sudo"):
        command_str = f"sudo -S {command_str}"

    ssh = _ssh_client()
    try:
        ssh.connect(
            hostname=settings.ssh_host,
            port=settings.ssh_port,
            username=settings.ssh_user,
            password=settings.ssh_password,
            timeout=15,
        )
        stdin, stdout, stderr = ssh.exec_command(command_str, timeout=timeout)

        if needs_sudo and settings.sudo_password:
            stdin.write(f"{settings.sudo_password}\n")
            stdin.flush()

        stdout_str = stdout.read().decode("utf-8", errors="ignore")
        stderr_str = stderr.read().decode("utf-8", errors="ignore")
        exit_code = stdout.channel.recv_exit_status()

        # Strip the password prompt from stderr when sudo -S was used
        if needs_sudo and "[sudo]" in stderr_str:
            stderr_str = "\n".join(line for line in stderr_str.splitlines() if "[sudo]" not in line)

        return _result(stdout_str.strip(), stderr_str.strip(), exit_code)
    except Exception as e:  # noqa: BLE001 - surfaced to the UI as an error message
        return _result(stderr=f"Error de conexión SSH: {e}", exit_code=-1)
    finally:
        ssh.close()


def verify_system_user(username: str, password: str) -> bool:
    """Authenticate a Linux user by opening an SSH session with their credentials."""
    if settings.remote_mode == "mock":
        return bool(settings.mock_login_password) and password == settings.mock_login_password

    if not settings.ssh_host:
        return False

    ssh = _ssh_client()
    try:
        ssh.connect(
            hostname=settings.ssh_host,
            port=settings.ssh_port,
            username=username,
            password=password,
            timeout=10,
            allow_agent=False,
            look_for_keys=False,
        )
        return True
    except Exception:  # noqa: BLE001
        return False
    finally:
        ssh.close()
