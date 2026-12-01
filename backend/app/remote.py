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

_MOCK_CONTAINERS = [
    {"ID": "a1b2c3d4e5f6", "Names": "orthanc", "Image": "orthancteam/orthanc", "State": "running", "Status": "Up 2 hours", "Ports": "0.0.0.0:8042->8042/tcp"},
    {"ID": "b2c3d4e5f6a1", "Names": "recetas_app", "Image": "recetas:latest", "State": "running", "Status": "Up 2 hours", "Ports": "0.0.0.0:4001->3000/tcp"},
    {"ID": "c3d4e5f6a1b2", "Names": "ekg_manager", "Image": "ekg-manager:latest", "State": "exited", "Status": "Exited (0) 1 hour ago", "Ports": ""},
]


def _mock_command(command: str) -> dict:
    if command.startswith("docker ps -a"):
        return _result("\n".join(json.dumps(c) for c in _MOCK_CONTAINERS))
    if command.startswith("docker ps --filter"):
        return _result("Up 2 hours" if "ekg" not in command else "")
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
        return _result(json.dumps([{"ifname": "lo", "addr_info": [{"local": "127.0.0.1", "prefixlen": 8}]}]))
    if command == "cat /etc/passwd":
        return _result("demo:x:1000:1000:Demo:/home/demo:/bin/bash")
    if command.startswith("grep -w '^demo'"):
        return _result("demo:x:1000:1000:Demo:/home/demo:/bin/bash")
    if command.startswith("grep -w"):
        return _result("", exit_code=1)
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
