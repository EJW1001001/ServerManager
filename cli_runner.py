import os
import paramiko

def run_local_command(command: str, timeout: int = 60):
    """Execute a command remotely via SSH on the host machine.
    
    This function acts as the bridge to run commands on the target remote
    host, using the SSH configuration defined in environment variables.
    It supports automated sudo escalation for root-privileged commands.
    """
    ssh_host = os.getenv("SSH_HOST")
    ssh_user = os.getenv("SSH_USER")
    ssh_password = os.getenv("SSH_PASSWORD")
    ssh_port = int(os.getenv("SSH_PORT", "22"))
    sudo_password = os.getenv("SUDO_PASSWORD", ssh_password)

    if not ssh_host or not ssh_user:
        return {
            'stdout': '',
            'stderr': "Error: SSH_HOST y SSH_USER deben estar configurados en el archivo .env.",
            'exit_code': -1
        }

    command_str = command.strip()
    cmd_base = command_str.split()[0] if command_str else ''

    # Check if we need to run with sudo
    needs_sudo = False
    SUDO_COMMANDS = {'systemctl', 'journalctl', 'smartctl', 'ss', 'kill', 'shutdown', 'reboot', 'apt'}
    if ssh_user != 'root' and cmd_base in SUDO_COMMANDS:
        needs_sudo = True
        # Ensure we don't double prefix if the command already has sudo
        if not command_str.startswith("sudo"):
            command_str = f"sudo -S {command_str}"

    ssh = paramiko.SSHClient()
    ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    try:
        ssh.connect(
            hostname=ssh_host,
            port=ssh_port,
            username=ssh_user,
            password=ssh_password,
            timeout=15
        )
        stdin, stdout, stderr = ssh.exec_command(command_str, timeout=timeout)
        
        if needs_sudo and sudo_password:
            stdin.write(f"{sudo_password}\n")
            stdin.flush()

        stdout_str = stdout.read().decode('utf-8', errors='ignore')
        stderr_str = stderr.read().decode('utf-8', errors='ignore')
        exit_code = stdout.channel.recv_exit_status()

        # Strip password prompt from stderr if we used sudo -S
        if needs_sudo and "[sudo]" in stderr_str:
            lines = stderr_str.splitlines()
            lines = [l for l in lines if "[sudo]" not in l]
            stderr_str = "\n".join(lines)

        return {
            'stdout': stdout_str.strip(),
            'stderr': stderr_str.strip(),
            'exit_code': exit_code
        }
    except Exception as e:
        return {
            'stdout': '',
            'stderr': f"Error de conexión SSH: {e}",
            'exit_code': -1
        }
    finally:
        ssh.close()

