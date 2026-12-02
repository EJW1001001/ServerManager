"""SQLite persistence for the panel: users, activity log, credentials, schedules."""
import os
import re
import shlex
import sqlite3

from .config import settings
from .crypto import encrypt_secret, is_encrypted
from .remote import run_remote_command

USERNAME_RE = re.compile(r"^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,31}$")


def init_db():
    db_dir = os.path.dirname(settings.db_path)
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

    # Optionally bootstrap the first superadmin (a Linux user on the managed host)
    cursor.execute("SELECT COUNT(*) FROM users")
    if cursor.fetchone()[0] == 0 and settings.initial_superadmin:
        cursor.execute(
            "INSERT INTO users (username, role, active) VALUES (?, ?, ?)",
            (settings.initial_superadmin, 'superadmin', 1),
        )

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

    # No default credentials are seeded: add them from the UI.
    migrate_plaintext_credentials(cursor)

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


def migrate_plaintext_credentials(cursor) -> int:
    """One-time migration: encrypt service credentials stored in plaintext.

    Older versions stored ``service_credentials.password`` as plain text.
    Rows without the encryption prefix are encrypted in place. The function
    is idempotent, so it simply runs on every start.
    """
    cursor.execute("SELECT id, password FROM service_credentials")
    pending = [(row[0], row[1]) for row in cursor.fetchall() if not is_encrypted(row[1])]
    for cred_id, plaintext in pending:
        cursor.execute(
            "UPDATE service_credentials SET password = ? WHERE id = ?",
            (encrypt_secret(plaintext or ""), cred_id),
        )
    if pending:
        print(f"[server-manager] Encrypted {len(pending)} legacy plaintext service credential(s).")
    return len(pending)


def get_db_connection():
    conn = sqlite3.connect(settings.db_path)
    conn.row_factory = sqlite3.Row
    return conn


# ─── Linux users on the managed host ───

def get_system_user_info(username: str) -> dict | None:
    """Get info about a system user from the remote host's /etc/passwd."""
    if not USERNAME_RE.match(username):
        return None

    res = run_remote_command(f"getent passwd {shlex.quote(username)}")
    if res['exit_code'] == 0 and res['stdout']:
        parts = res['stdout'].splitlines()[0].split(':')
        if len(parts) >= 7 and parts[0] == username:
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
    users = []
    res = run_remote_command("cat /etc/passwd")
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
