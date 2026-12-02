/* Docker containers: actions, live logs modal and `docker inspect` details. */
import { api } from './api.js';
import { serverHost } from './state.js';
import { $, confirmModal, esc, requestRefresh, showToast } from './utils.js';

let logsContainer = null;
let logsInterval = null;

const VERBS = { start: 'iniciar', stop: 'detener', restart: 'reiniciar', remove: 'eliminar' };

export async function runContainerAction(container, action) {
  if (action === 'remove' && !await confirmModal('Eliminar contenedor', `¿Forzar la eliminación del contenedor ${container}?`)) return;
  showToast(`Ejecutando ${VERBS[action] || action}...`, 'info');
  try {
    const res = await api(`api/docker/containers/${encodeURIComponent(container)}/${action}`, 'POST');
    if (res.exit_code === 0) {
      showToast(`Contenedor ${container}: ${VERBS[action] || action} completado`, 'success');
      requestRefresh(1200);
    } else {
      showToast(`Error: ${res.stderr || res.stdout || 'Ver logs'}`, 'error');
    }
  } catch (err) {
    showToast(`Error: ${err.message}`, 'error');
  }
}

// ─── Logs modal ───
async function loadLogs() {
  if (!logsContainer) return;
  const box = $('logs-content');
  try {
    const tail = $('logs-tail').value || 200;
    const res = await api(`api/docker/containers/${encodeURIComponent(logsContainer)}/logs?tail=${encodeURIComponent(tail)}`);
    box.textContent = res.logs || '--- Sin logs ---';
    box.scrollTop = box.scrollHeight;
  } catch (err) {
    box.textContent = `Error: ${err.message}`;
  }
}

export function openLogsModal(container, label) {
  logsContainer = container;
  $('logs-modal-title').innerHTML = `📋 Logs: <span style="color:var(--accent);">${esc(label || container)}</span>`;
  $('logs-content').textContent = 'Cargando logs...';
  $('logs-modal').classList.remove('hidden');
  loadLogs();
  if (logsInterval) clearInterval(logsInterval);
  logsInterval = setInterval(loadLogs, 3000);
}

export function closeLogsModal() {
  $('logs-modal').classList.add('hidden');
  logsContainer = null;
  if (logsInterval) clearInterval(logsInterval);
  logsInterval = null;
}

export function initDockerModals() {
  $('logs-modal-close').addEventListener('click', closeLogsModal);
  $('logs-refresh').addEventListener('click', loadLogs);
  $('logs-tail').addEventListener('change', loadLogs);
}

// ─── docker inspect ───
export function inspectContainer(name) {
  return api(`api/services/inspect/${encodeURIComponent(name)}`);
}

export function renderInspectInfo(inspect, container) {
  if (!container) return;
  if (!inspect) {
    container.innerHTML = '<p class="text-muted" style="text-align:center;padding:20px;">⚠️ Contenedor no encontrado o detenido.</p>';
    return;
  }
  const host = serverHost();
  const portsHtml = inspect.ports.map((p) => {
    const bindings = (p.host_bindings.length ? p.host_bindings.join(', ') : 'Ninguno')
      .replace(/0\.0\.0\.0/g, host).replace(/::/g, host);
    return `<tr><td>${esc(p.container_port)}</td><td>➜</td><td><strong>${esc(bindings)}</strong></td></tr>`;
  }).join('');
  const networksHtml = Object.entries(inspect.networks).map(([name, net]) =>
    `<tr><td>Red: <strong>${esc(name)}</strong></td><td>IP: <strong>${esc(net.ip_address || '—')}</strong></td><td>Gateway: ${esc(net.gateway || '—')}</td></tr>`
  ).join('');
  const mountsHtml = inspect.mounts.map((m) => {
    const short = m.source.length > 45 ? `${m.source.substring(0, 45)}…` : m.source;
    const rw = m.rw
      ? '<span class="badge badge-ok" style="font-size:0.7rem;padding:1px 6px;">Lectura/Escritura</span>'
      : '<span class="badge badge-warn" style="font-size:0.7rem;padding:1px 6px;">Solo Lectura</span>';
    return `
      <div style="padding: 8px 12px; background: rgba(255,255,255,0.02); border: 1px solid var(--border); border-radius: 6px; margin-bottom: 8px; font-size: 0.8rem;">
        <div style="font-weight: 600; color: #fff;">📁 ${esc(m.destination)}</div>
        <div class="mono" style="color: var(--text-muted); font-size: 0.74rem; margin-top: 2px;" title="${esc(m.source)}">Host: ${esc(short)}</div>
        <div style="margin-top: 4px;">${rw}</div>
      </div>`;
  }).join('') || '<p class="text-muted">Sin volúmenes montados.</p>';

  container.innerHTML = `
    <div style="display: grid; grid-template-columns: 1fr; gap: 14px;">
      <div>
        <div style="font-size: 0.74rem; color: var(--text-muted); margin-bottom: 2px;">Imagen Docker</div>
        <div class="mono" style="color: #fff; font-size: 0.8rem; background: rgba(0,0,0,0.2); padding: 4px 8px; border-radius: 4px; display: inline-block; word-break: break-all;">${esc(inspect.image)}</div>
      </div>
      <div>
        <div style="font-size: 0.74rem; color: var(--text-muted); margin-bottom: 4px;">Redes y Direcciones IP</div>
        <table class="health-table" style="font-size: 0.8rem; margin: 0;">${networksHtml}</table>
      </div>
      <div>
        <div style="font-size: 0.74rem; color: var(--text-muted); margin-bottom: 4px;">Puertos Mapeados</div>
        <table class="health-table" style="font-size: 0.8rem; margin: 0; width: auto;">${portsHtml || '<tr><td colspan="3" class="text-muted">Ningún puerto expuesto</td></tr>'}</table>
      </div>
      <div>
        <div style="font-size: 0.74rem; color: var(--text-muted); margin-bottom: 6px;">Montajes de Volumen</div>
        ${mountsHtml}
      </div>
    </div>`;
}
