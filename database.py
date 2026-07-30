import sqlite3
import os

DB_PATH = os.getenv("DB_PATH", "data/server_manager.db")

# Paths to host's /etc/passwd and /etc/shadow (mounted from host)
HOST_PASSWD = os.getenv("HOST_PASSWD", "/etc/host_passwd")
HOST_SHADOW = os.getenv("HOST_SHADOW", "/etc/host_shadow")


def init_db():
    db_dir = os.path.dirname(DB_PATH)
    if db_dir:
        os.makedirs(db_dir, exist_ok=True)

    conn = get_db_connection()
    cursor = conn.cursor()

    # Drop old table to migrate to username only (local environment, it is safe to reset users)
    try:
        cursor.execute("SELECT email FROM users LIMIT 1")
        cursor.fetchone()
        cursor.execute("DROP TABLE users")
    except Exception:
        pass

    # Users table — supports system auth only
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT UNIQUE NOT NULL,
            role TEXT NOT NULL DEFAULT 'admin',
            active INTEGER NOT NULL DEFAULT 1,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            last_login TIMESTAMP
        )
    ''')

    # Drop old activity log if it has user_email column
    try:
        cursor.execute("SELECT user_email FROM activity_log LIMIT 1")
        cursor.fetchone()
        cursor.execute("DROP TABLE activity_log")
    except Exception:
        pass

    # Activity log table
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS activity_log (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT NOT NULL,
            action TEXT NOT NULL,
            details TEXT,
            ip_address TEXT,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
    ''')

    # Seed default soporte user if table is empty
    cursor.execute("SELECT COUNT(*) FROM users")
    if cursor.fetchone()[0] == 0:
        cursor.execute("INSERT INTO users (username, role, active) VALUES (?, ?, ?)", ('soporte', 'superadmin', 1))

    # Service credentials table
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS service_credentials (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            service TEXT NOT NULL,
            label TEXT NOT NULL,
            username TEXT NOT NULL,
            password TEXT NOT NULL,
            notes TEXT,
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
    ''')

    # Seed default service credentials if table is empty
    cursor.execute("SELECT COUNT(*) FROM service_credentials")
    if cursor.fetchone()[0] == 0:
        default_creds = [
            ('orthanc', 'Acceso Web Orthanc', 'REDACTED', 'REDACTED', 'Credenciales por defecto en el puerto 8042 (DICOM).'),
            ('recetas', 'Administrador Recetas', 'admin', 'REDACTED', 'Usuario administrador por defecto.'),
            ('videototem', 'Supabase Postgres', 'postgres', 'REDACTED', 'Contraseña de la base de datos local en docker-compose.'),
            ('videototem', 'Supabase Studio', 'admin@localhost', '— (Autoconfirmado)', 'Credenciales para el panel de administración Studio en el puerto 3001.')
        ]
        cursor.executemany(
            "INSERT INTO service_credentials (service, label, username, password, notes) VALUES (?, ?, ?, ?, ?)",
            default_creds
        )

    # Container schedules table
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS container_schedules (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            container_name TEXT NOT NULL,
            action TEXT NOT NULL,
            cron_expression TEXT NOT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
    ''')

    conn.commit()
    conn.close()


def get_db_connection():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn


# ─── System User Auth via SSH ───

def verify_system_user(username: str, password: str) -> bool:
    """Authenticate a Linux system user by attempting to connect to the remote host via SSH."""
    import os
    import paramiko
    
    ssh_host = os.getenv("SSH_HOST")
    ssh_port = int(os.getenv("SSH_PORT", "22"))
    
    if not ssh_host:
        return False
        
    ssh = paramiko.SSHClient()
    ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    try:
        ssh.connect(
            hostname=ssh_host,
            port=ssh_port,
            username=username,
            password=password,
            timeout=10
        )
        return True
    except Exception:
        return False
    finally:
        ssh.close()


def get_system_user_info(username: str) -> dict | None:
    """Get info about a system user from the remote host's /etc/passwd."""
    import re
    if not re.match(r'^[a-zA-Z0-9_-]+$', username):
        return None
        
    from cli_runner import run_local_command
    res = run_local_command(f"grep -w '^{username}' /etc/passwd")
    if res['exit_code'] == 0 and res['stdout']:
        parts = res['stdout'].split(':')
        if len(parts) >= 7:
            return {
                'username': parts[0],
                'uid': int(parts[2]),
                'gid': int(parts[3]),
                'home': parts[5],
                'shell': parts[6],
            }
    return None


def list_system_users() -> list[dict]:
    """Return all real system users (UID 1000-60000) from the remote host's /etc/passwd."""
    from cli_runner import run_local_command
    users = []
    res = run_local_command("cat /etc/passwd")
    if res['exit_code'] == 0 and res['stdout']:
        for line in res['stdout'].splitlines():
            parts = line.strip().split(':')
            if len(parts) >= 7:
                try:
                    uid = int(parts[2])
                    if 1000 <= uid < 65534:
                        users.append({
                            'username': parts[0],
                            'uid': uid,
                            'home': parts[5],
                            'shell': parts[6],
                         })
                except ValueError:
                    pass
    return users


# ─── Activity Logging ───

def log_activity(username: str, action: str, details: str = None, ip_address: str = None):
    try:
        conn = get_db_connection()
        cursor = conn.cursor()
        cursor.execute(
            "INSERT INTO activity_log (username, action, details, ip_address) VALUES (?, ?, ?, ?)",
            (username, action, details, ip_address)
        )
        conn.commit()
        conn.close()
    except Exception:
        pass


def update_last_login(username: str):
    try:
        conn = get_db_connection()
        cursor = conn.cursor()
        cursor.execute(
            "UPDATE users SET last_login = CURRENT_TIMESTAMP WHERE username = ?",
            (username,)
        )
        conn.commit()
        conn.close()
    except Exception:
        pass
