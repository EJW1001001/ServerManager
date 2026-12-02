/* Managed services: one tab per entry in the services file, rendered from
   GET /api/services/config. Includes the credentials vault UI. */
import { api } from './api.js';
import { inspectContainer, renderInspectInfo } from './docker.js';
import { loadInlineSchedules } from './schedules.js';
import { findService, serviceTabId, services } from './state.js';
import { gitButtons } from './updates.js';
import { $, confirmModal, emptyRow, errorRow, esc, makeBadge, requestRefresh, setButtonLoading, showToast } from './utils.js';

const ACTIONS = [
  { op: 'start', cls: 'btn-success', label: '▶ Iniciar' },
  { op: 'restart', cls: 'btn-warning', label: '🔄 Reiniciar' },
  { op: 'stop', cls: 'btn-danger', label: '⏹ Detener' },
];

// ─── Rendering ───
function panel(title, body) {
  return `
    <div class="card" style="padding: 16px; background: rgba(0,0,0,0.2);">
      <h4 style="margin-top:0; font-size: 0.95rem; color: #a0aabf; margin-bottom: 12px;">${esc(title)}</h4>
      ${body}
    </div>`;
}

function serviceTabHtml(svc) {
  const id = esc(svc.id);
  const controls = ACTIONS.map((a) =>
    `<button class="btn ${a.cls}" data-action="service-action" data-service="${id}" data-op="${a.op}">${a.label}</button>`
  ).join('') + (svc.type === 'container'
    ? `<button class="btn btn-secondary" data-action="open-logs" data-container="${esc(svc.container)}" data-label="${esc(svc.name)}">📋 Logs</button>`
    : '');

  const links = svc.links.length
    ? `<div style="display:flex; flex-wrap:wrap; gap:8px; margin-top:12px;">${svc.links.map((l) =>
        `<a class="btn btn-ghost btn-sm" href="${esc(l.url)}" target="_blank" rel="noopener noreferrer">${esc(l.label)} ↗</a>`).join('')}</div>`
    : '';

  const detailsCard = svc.type === 'container'
    ? `<article class="card">
         <div class="card-title"><span class="icon">🐳</span> Detalles de Red y Docker</div>
         <div class="inspect-container-info" data-svc-inspect="${id}">
           <p class="text-muted" style="text-align:center;padding:20px;">Cargando detalles de Docker...</p>
         </div>
       </article>`
    : `<article class="card">
         <div class="card-title"><span class="icon">🐳</span> Estado del Stack (Contenedores)</div>
         <p class="note mono" style="font-size:0.75rem;">${esc(svc.compose_file)}</p>
         <div class="table-responsive" style="margin-top: 10px;">
           <table class="table-premium table-compact">
             <thead><tr><th>Contenedor</th><th>Estado</th><th>Acciones</th></tr></thead>
             <tbody data-svc-compose="${id}">${emptyRow(3, 'Cargando contenedores...')}</tbody>
           </table>
         </div>
       </article>`;

  return `
    <div id="${esc(serviceTabId(svc.id))}" class="tab-pane hidden">
      <div class="dashboard-grid">
        <article class="card">
          <div class="card-title"><span class="icon">${esc(svc.icon)}</span> ${esc(svc.name)}</div>
          <div class="service-item" style="margin-top: 10px;">
            <div class="service-info">
              <div class="service-icon type-${esc(svc.type)}">${esc(svc.icon)}</div>
              <div>
                <div class="service-name" style="font-size: 1.1rem;">${esc(svc.name)}</div>
                <div class="service-detail" data-svc-detail="${id}">${esc(svc.description || (svc.type === 'compose' ? 'Docker Compose' : `Contenedor ${svc.container}`))}</div>
              </div>
            </div>
            <div data-svc-badge="${id}"></div>
          </div>
          ${links}
          <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 16px; margin-top: 20px;">
            ${panel('Control Principal', `<div style="display: flex; flex-wrap: wrap; gap: 8px;">${controls}</div>`)}
            ${svc.git_repo ? panel('Gestión de Código (Git)', `<div style="display: flex; flex-wrap: wrap; gap: 8px;">${gitButtons(svc.git_repo, false)}</div>`) : ''}
            ${panel('Automatización', `
              <button class="btn btn-secondary" data-action="open-schedules" data-target="${esc(svc.schedule_target)}">⏱️ Programar Horarios</button>
              <div data-inline-schedules="${esc(svc.schedule_target)}" style="margin-top: 12px; font-size: 0.85rem;"></div>`)}
          </div>
        </article>

        ${detailsCard}

        <article class="card">
          <div class="table-header-tools">
            <h3>🔑 Credenciales de Acceso</h3>
            <button class="btn btn-primary btn-sm" data-action="new-credential" data-service="${id}">+ Nueva Credencial</button>
          </div>
          <div class="table-responsive" style="margin-top: 12px;">
            <table class="table-premium table-compact">
              <thead><tr><th>Descripción</th><th>Usuario</th><th>Contraseña</th><th>Notas</th><th class="text-right">Acciones</th></tr></thead>
              <tbody data-svc-creds="${id}">${emptyRow(5, 'Cargando credenciales...')}</tbody>
            </table>
          </div>
        </article>
      </div>
    </div>`;
}

/** Build the sidebar entries and tab panes for every configured service. */
export function renderServiceTabs() {
  const nav = $('service-nav');
  const panes = $('service-tabs');
  const list = services();
  nav.innerHTML = list.map((svc) => `
    <button class="nav-item" data-target="${esc(serviceTabId(svc.id))}">
      <span class="nav-icon">${esc(svc.icon)}</span>
      <span class="nav-label">${esc(svc.name)}</span>
    </button>`).join('');
  panes.innerHTML = list.map(serviceTabHtml).join('');
  if (list.length === 0) {
    nav.innerHTML = '<p class="note" style="padding: 0 16px; font-size:0.75rem;">Sin servicios configurados (services.yaml)</p>';
  }
}

const q = (attr, id) => document.querySelector(`[${attr}="${CSS.escape(id)}"]`);

// ─── Refresh ───
function renderComposeTable(svcId, rows) {
  const body = q('data-svc-compose', svcId);
  if (!rows.length) { body.innerHTML = emptyRow(3, 'Stack no desplegado o no encontrado.'); return; }
  body.innerHTML = rows.map((s) => {
    const up = /up/i.test(s.status);
    const action = up
      ? `<button class="btn btn-danger btn-sm" data-action="container-action" data-op="stop" data-container="${esc(s.name)}">⏹</button>`
      : `<button class="btn btn-success btn-sm" data-action="container-action" data-op="start" data-container="${esc(s.name)}">▶</button>`;
    return `<tr>
      <td class="mono" style="font-size:0.78rem; font-weight:600; color:#fff;">${esc(s.name)}</td>
      <td>${up ? makeBadge('running', 'status-online') : makeBadge('stopped', 'status-offline')} <span style="font-size:0.72rem; color:var(--text-muted);">${esc(s.status)}</span></td>
      <td><div style="display:inline-flex; gap:5px;">${action}<button class="btn btn-secondary btn-sm" data-action="open-logs" data-container="${esc(s.name)}" data-label="${esc(s.name)}">📋 Logs</button></div></td>
    </tr>`;
  }).join('');
}

export async function refreshServiceTab(svcId) {
  const svc = findService(svcId);
  if (!svc) return;
  const badge = q('data-svc-badge', svc.id);
  const credsPromise = loadCredentials(svc.id);
  loadInlineSchedules(svc.schedule_target);

  if (svc.type === 'container') {
    const inspect = await inspectContainer(svc.container).catch(() => null);
    badge.innerHTML = statusBadgeFor(inspect ? inspect.status : 'inactive');
    renderInspectInfo(inspect, q('data-svc-inspect', svc.id));
  } else {
    const st = await api(`api/services/${encodeURIComponent(svc.id)}/status`);
    const total = st.all_services.length;
    const running = st.running_services.length;
    const detail = q('data-svc-detail', svc.id);
    if (total === 0) {
      badge.innerHTML = makeBadge('No disponible', 'status-unknown');
      detail.textContent = st.error || 'No se pudo leer el estado de compose';
    } else {
      const cls = running === 0 ? 'status-offline' : running === total ? 'status-online' : 'status-warning';
      const label = running === 0 ? 'Detenido' : running === total ? `Activo (${running})` : `Parcial (${running}/${total})`;
      badge.innerHTML = makeBadge(label, cls);
      detail.textContent = `${running} / ${total} contenedores activos`;
    }
    renderComposeTable(svc.id, st.all_services);
  }
  await credsPromise;
}

function statusBadgeFor(status) {
  return status === 'running' || status === 'active' ? makeBadge('Activo', 'status-online') : makeBadge('Detenido', 'status-offline');
}

export async function runServiceAction(serviceId, action, btn) {
  const verbs = { start: 'Iniciando', stop: 'Deteniendo', restart: 'Reiniciando' };
  showToast(`${verbs[action] || action} ${serviceId}...`, 'info');
  setButtonLoading(btn, true);
  try {
    const r = await api(`api/service/${encodeURIComponent(serviceId)}/${encodeURIComponent(action)}`, 'POST');
    const ok = r.exit_code === 0;
    showToast(ok ? `${serviceId}: ${action} completado` : `${serviceId}: ${action} fallido — ${r.stderr || r.stdout || 'Error'}`, ok ? 'success' : 'error');
    requestRefresh(2000);
  } catch (err) {
    showToast(`Error: ${err.message}`, 'error');
  } finally {
    setButtonLoading(btn, false);
  }
}

// ─── Credentials vault ───
const credentialCache = new Map();

export async function loadCredentials(serviceId) {
  const tbody = q('data-svc-creds', serviceId);
  if (!tbody) return;
  try {
    const creds = await api(`api/service-credentials/${encodeURIComponent(serviceId)}`);
    creds.forEach((c) => credentialCache.set(c.id, c));
    tbody.innerHTML = creds.length === 0
      ? emptyRow(5, 'No hay credenciales guardadas para este servicio.')
      : creds.map((c) => {
          const notes = esc(c.notes || '—');
          const secret = c.password === null
            ? `<span style="color:var(--danger); font-size:0.75rem;">${esc(c.error || 'No disponible')}</span>`
            : `<input type="password" value="${esc(c.password)}" class="mono password-field" readonly style="background:transparent; border:none; color:var(--text-main); font-family:monospace; font-size:0.85rem; width:120px;" />
               <button class="btn btn-ghost btn-sm" data-action="toggle-password">👁️</button>`;
          return `
            <tr>
              <td style="font-weight:600; color:#fff;">${esc(c.label)}</td>
              <td class="mono">${esc(c.username)}</td>
              <td><div style="display: flex; align-items: center; gap: 8px;">${secret}</div></td>
              <td style="font-size: 0.78rem; color:var(--text-muted); max-width: 200px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;" title="${notes}">${notes}</td>
              <td class="text-right"><div style="display:inline-flex; gap:5px;">
                <button class="btn btn-secondary btn-sm" data-action="edit-credential" data-id="${Number(c.id)}">✏️</button>
                <button class="btn btn-danger btn-sm" data-action="delete-credential" data-id="${Number(c.id)}" data-service="${esc(c.service)}">🗑</button>
              </div></td>
            </tr>`;
        }).join('');
  } catch (err) {
    tbody.innerHTML = errorRow(5, err);
  }
}

export function togglePassword(btn) {
  const input = btn.closest('div').querySelector('.password-field');
  const show = input.type === 'password';
  input.type = show ? 'text' : 'password';
  btn.textContent = show ? '🔒' : '👁️';
}

export function openCredentialModal(serviceId, cred = null) {
  $('c-id').value = cred ? cred.id : '';
  $('c-service').value = cred ? cred.service : serviceId;
  $('c-label').value = cred ? cred.label : '';
  $('c-username').value = cred ? cred.username : '';
  $('c-password').value = cred && cred.password !== null ? cred.password : '';
  $('c-notes').value = cred ? cred.notes || '' : '';
  $('service-cred-modal-title').textContent = cred ? '✏️ Editar Credencial' : '➕ Agregar Credencial';
  $('service-cred-modal-msg').textContent = '';
  $('service-cred-modal').classList.remove('hidden');
}

export function editCredential(id) {
  const cred = credentialCache.get(Number(id));
  if (cred) openCredentialModal(cred.service, cred);
}

async function saveCredential() {
  const id = $('c-id').value;
  const service = $('c-service').value;
  const body = {
    label: $('c-label').value.trim(),
    username: $('c-username').value.trim(),
    password: $('c-password').value,
    notes: $('c-notes').value.trim(),
  };
  if (!body.label || !body.username || !body.password) {
    $('service-cred-modal-msg').textContent = 'Por favor completa los campos obligatorios.';
    return;
  }
  try {
    if (id) {
      await api(`api/service-credentials/${Number(id)}`, 'PUT', body);
      showToast('Credencial actualizada', 'success');
    } else {
      await api('api/service-credentials', 'POST', { service, ...body });
      showToast('Credencial agregada', 'success');
    }
    $('service-cred-modal').classList.add('hidden');
    await loadCredentials(service);
  } catch (err) {
    $('service-cred-modal-msg').textContent = err.message;
  }
}

export async function deleteCredential(id, serviceId) {
  if (!await confirmModal('Eliminar credencial', '¿Estás seguro de eliminar esta credencial?')) return;
  try {
    await api(`api/service-credentials/${Number(id)}`, 'DELETE');
    credentialCache.delete(Number(id));
    showToast('Credencial eliminada', 'success');
    await loadCredentials(serviceId);
  } catch (err) {
    showToast(`Error: ${err.message}`, 'error');
  }
}

export function initCredentialModal() {
  const modal = $('service-cred-modal');
  $('service-cred-modal-cancel').addEventListener('click', () => modal.classList.add('hidden'));
  $('service-cred-modal-save').addEventListener('click', saveCredential);
  modal.addEventListener('click', (e) => { if (e.target === modal) modal.classList.add('hidden'); });
}
