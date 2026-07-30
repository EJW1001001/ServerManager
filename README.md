# Server Manager

Panel de control remoto para la gestión de servicios del servidor — Orthanc, VideoTotem, almacenamiento y reinicio seguro.

## Estructura

```
ServerManager/
├── app.py                 # API FastAPI (backend)
├── ssh_client.py          # Cliente SSH remoto (paramiko)
├── requirements.txt       # Dependencias Python
├── Dockerfile             # Imagen Docker
├── docker-compose.yml     # Orquestación Docker
├── .env                   # Variables de entorno (no versionado)
└── frontend/
    ├── index.html          # Interfaz web
    ├── app.js              # Lógica frontend
    └── app.css             # Estilos premium dark theme
```

## Variables de entorno requeridas

| Variable | Descripción |
|---|---|
| `VITE_SUPABASE_URL` | URL de Supabase |
| `VITE_SUPABASE_ANON_KEY` | Clave anónima de Supabase |
| `JWT_SECRET` | Secreto para validación de tokens |
| `SSH_HOST` | IP del servidor remoto |
| `SSH_USER` | Usuario SSH |
| `SSH_PASSWORD` | Contraseña SSH |
| `SSH_PORT` | Puerto SSH (default: 22) |
| `ALLOWED_NETWORK` | CIDR de red permitida |

## Despliegue con Docker

```bash
# Construir y levantar
docker compose up -d --build

# Ver logs
docker compose logs -f

# Detener
docker compose down
```

El panel se expone en el puerto **8082**: `http://localhost:8082`

## Servicios gestionados

- **Orthanc** — Servidor DICOM (via docker container)
- **Servicio Recetas** — Gestión y recetas médicas (via docker container, control de base de datos de usuarios unificada)
- **Electrocardiogramas** — Registro e historial clínico (via docker container, control de base de datos de usuarios unificada)
- **VideoTotem** — Carrusel de videos (via docker compose)

## Características principales

1. **Métricas en Tiempo Real**: Gráficos dinámicos integrados en el dashboard (actualizados cada 3 segundos) para monitorear el consumo de CPU y RAM de la máquina host.
2. **Actualizador Git Integrado (1-Click Update)**: Botones para descargar actualizaciones (`git pull`) y subir modificaciones (`git push` automático con commits autogenerados) directamente desde la sección de cada servicio.
3. **Programación Automática (Schedules)**: Motor interno (`APScheduler`) en segundo plano que permite configurar horarios de encendido (`docker start`) y apagado (`docker stop`) automático para los servicios en días laborables, fines de semana o diariamente.
4. **Base de Datos Centralizada de Usuarios**: Autenticación centralizada para administrar las credenciales médicas y del sistema unificadamente.
5. **Monitoreo de Almacenamiento**: Estado y almacenamiento libre/usado de los discos del sistema.
6. **Reinicio Seguro**: Sistema para reiniciar el host de manera segura mediante la API.
