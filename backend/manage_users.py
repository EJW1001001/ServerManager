#!/usr/bin/env python3
"""CLI to manage the panel's users (run from the backend/ directory).

    python manage_users.py add <linux-username> superadmin
"""
import sqlite3
import sys

from app.database import get_db_connection, get_system_user_info, init_db
from app.security import VALID_ROLES


def usage():
    print("Uso: python3 manage_users.py <accion> [argumentos]")
    print("Acciones:")
    print("  init                        - Inicializa la base de datos")
    print("  add <username> [role]       - Registra un usuario del sistema (roles: admin, superadmin, viewer)")
    print("  list                        - Lista todos los usuarios registrados en el panel")
    print("  delete <username>           - Elimina el registro de un usuario en el panel")
    sys.exit(1)

def cmd_init():
    print("Inicializando base de datos...")
    init_db()
    print("¡Base de datos inicializada con éxito!")

def cmd_add(username, role="admin"):
    init_db() # Ensure DB is initialized
    
    # Check if role is valid
    if role not in VALID_ROLES:
        print(f"Error: Rol '{role}' no válido. Use 'admin', 'superadmin' o 'viewer'.")
        sys.exit(1)
        
    # Check if system user exists
    info = get_system_user_info(username)
    if not info:
        print(f"Advertencia: El usuario del sistema '{username}' no existe en el host.")
        print("Aún así se registrará en la base de datos del panel.")
        
    conn = get_db_connection()
    cursor = conn.cursor()
    
    try:
        cursor.execute("SELECT id, role, active FROM users WHERE username = ?", (username,))
        row = cursor.fetchone()
        if row:
            # User exists, update role
            cursor.execute("UPDATE users SET role = ? WHERE username = ?", (role, username))
            print(f"Usuario '{username}' ya estaba registrado. Rol actualizado a '{role}'.")
        else:
            # Insert new user
            cursor.execute("INSERT INTO users (username, role) VALUES (?, ?)", (username, role))
            print(f"Usuario del sistema '{username}' registrado con éxito con rol '{role}'.")
        conn.commit()
    except sqlite3.Error as e:
        print(f"Error de base de datos: {e}")
    finally:
        conn.close()

def cmd_list():
    init_db()
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("SELECT id, username, role, active, created_at, last_login FROM users")
    rows = cursor.fetchall()
    
    if not rows:
        print("No hay usuarios registrados.")
    else:
        print(f"{'ID':<5} | {'Usuario':<20} | {'Rol':<12} | {'Activo':<8} | {'Creado el':<20} | {'Último login':<20}")
        print("-" * 95)
        for row in rows:
            active_str = "Sí" if row['active'] else "No"
            last_login = row['last_login'] if row['last_login'] else "—"
            print(f"{row['id']:<5} | {row['username']:<20} | {row['role']:<12} | {active_str:<8} | {row['created_at']:<20} | {last_login:<20}")
    conn.close()

def cmd_delete(username):
    init_db()
    conn = get_db_connection()
    cursor = conn.cursor()
    try:
        cursor.execute("DELETE FROM users WHERE username = ?", (username,))
        if cursor.rowcount > 0:
            print(f"Usuario '{username}' eliminado con éxito de la base de datos del panel.")
        else:
            print(f"No se encontró el usuario '{username}' en la base de datos del panel.")
        conn.commit()
    except sqlite3.Error as e:
        print(f"Error de base de datos: {e}")
    finally:
        conn.close()

if __name__ == "__main__":
    if len(sys.argv) < 2:
        usage()
        
    action = sys.argv[1].lower()
    
    if action == "init":
        cmd_init()
    elif action == "add":
        if len(sys.argv) < 3:
            print("Error: Falta el nombre del usuario.")
            usage()
        role = sys.argv[3] if len(sys.argv) > 3 else "admin"
        cmd_add(sys.argv[2], role)
    elif action == "list":
        cmd_list()
    elif action == "delete":
        if len(sys.argv) < 3:
            print("Error: Falta el nombre de usuario a eliminar.")
            usage()
        cmd_delete(sys.argv[2])
    else:
        print(f"Acción desconocida: {action}")
        usage()
