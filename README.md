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

- **Orthanc** — Servidor DICOM (via systemctl)
- **VideoTotem** — Carrusel de videos (via docker compose)
- **Almacenamiento** — Monitoreo de discos
- **Reinicio remoto** — Reinicio seguro del servidor
