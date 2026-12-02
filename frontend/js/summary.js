/* Printable summary of the host and every configured service. */
import { api } from './api.js';
import { inspectContainer } from './docker.js';
import { parseDf } from './monitoring.js';
import { interfaceAddresses, loadInterfaces } from './network.js';
import { services } from './state.js';
import { $, esc, makeBadge, serviceStatusBadge } from './utils.js';

const SUMMARY_STYLE = `
  <style>
    .summary-section { margin-top:24px; }
    .summary-section-title { font-size:0.95rem; font-weight:700; color:#fff; margin-bottom:10px; padding-bottom:6px; border-bottom:2px solid var(--accent); display:inline-block; }
    .summary-grid { display:grid; grid-template-columns:1fr 1fr; gap:16px; }
    .summary-card { padding:14px; background:rgba(255,255,255,0.02); border:1px solid var(--border); border-radius:8px; }
    .summary-card-title { font-weight:700; font-size:0.85rem; margin-bottom:8px; color:#fff; }
    .summary-label { font-size:0.75rem; color:var(--text-muted); margin-bottom:2px; }
    .summary-value { font-size:0.85rem; color:var(--text-main); }
    @media (max-width:768px) { .summary-grid { grid-template-columns:1fr; } }
  </style>`;

const muted = (text) => `<span style="color:var(--text-muted);">${esc(text)}</span>`;

function renderCreds(creds) {
  if (!creds || creds.length === 0) return muted('—');
  return creds.map((c) => `<div style="margin-bottom:2px;"><strong>${esc(c.label)}:</strong> <code>${esc(c.username)}</code> / <code>${esc(c.password ?? '—')}</code></div>`).join('');
}

function renderVolumes(svc, inspect) {
  if (svc.type === 'compose') return `<div style="font-size:0.8rem;">Compose: <code>${esc(svc.compose_file)}</code></div>`;
  if (!inspect || !inspect.mounts || inspect.mounts.length === 0) return muted('Sin volúmenes');
  return inspect.mounts.map((m) => {
    const short = m.source.length > 40 ? `${m.source.substring(0, 37)}...` : m.source;
    return `<div style="margin-bottom:2px; font-size:0.8rem;"><code title="${esc(m.source)}">${esc(short)}</code> → <code>${esc(m.destination)}</code> ${muted(`[${m.rw ? 'RW' : 'RO'}]`)}</div>`;
  }).join('');
}

export async function refreshSummaryTab() {
  const el = $('summary-content');
  el.innerHTML = '<p class="text-muted" style="text-align:center;padding:20px;">⏳ Cargando resumen completo del servidor...</p>';
  const list = services();
  try {
    const [dashboard, storage, interfaces, appUsers, creds, inspects] = await Promise.all([
      api('api/dashboard').catch(() => null),
      api('api/storage').catch(() => ({})),
      loadInterfaces(),
      list.some((s) => s.manages_users) ? api('api/services/users').catch(() => []) : [],
      Promise.all(list.map((s) => api(`api/service-credentials/${encodeURIComponent(s.id)}`).catch(() => []))),
      Promise.all(list.map((s) => (s.type === 'container' ? inspectContainer(s.container).catch(() => null) : null))),
    ]);

    const srv = dashboard ? dashboard.server : {};
    const statuses = dashboard ? dashboard.services || {} : {};
    const root = parseDf(storage.disk_usage).find((d) => d.mount === '/');
    const diskRoot = root ? `${root.avail} libre / ${root.size} total (${root.percent}% usado)` : 'N/A';

    const ifaceCards = interfaces.map((i) => `
      <div class="summary-card">
        <div class="summary-card-title">🔌 ${esc(i.ifname)}</div>
        <div class="summary-label">Direcciones IP:</div>
        <div class="summary-value mono" style="font-weight:600; color:var(--accent);">${esc(interfaceAddresses(i))}</div>
        <div class="summary-label" style="margin-top:6px;">MTU: ${esc(i.mtu ?? 'N/A')} | Estado: ${i.flags && i.flags.includes('UP') ? '✅ UP' : '❌ DOWN'}</div>
      </div>`).join('') || `<div class="summary-card">${muted('Sin interfaces')}</div>`;

    const serviceRows = list.map((s) => `
      <tr>
        <td style="font-weight:600;">${esc(s.icon)} ${esc(s.name)}</td>
        <td class="mono" style="font-size:0.8rem;">${esc(s.type === 'container' ? s.container : s.compose_file)}</td>
        <td class="mono" style="color:var(--accent); font-size:0.8rem;">${s.links.map((l) => `${esc(l.label)}: ${esc(l.url)}`).join('<br>') || '—'}</td>
        <td>${serviceStatusBadge(statuses[s.id] ? statuses[s.id].status : 'unknown')}</td>
      </tr>`).join('');

    const serviceCards = list.map((s, idx) => {
      const users = appUsers.filter((u) => u.service === s.id).map((u) => `<code>${esc(u.username)}</code>`).join(', ');
      return `
        <div class="summary-card">
          <div class="summary-card-title">${esc(s.icon)} ${esc(s.name)}</div>
          <div class="summary-label">Almacenamiento:</div>
          <div class="summary-value">${renderVolumes(s, inspects[idx])}</div>
          ${s.manages_users ? `<div class="summary-label" style="margin-top:6px;">Usuarios de aplicación:</div><div class="summary-value" style="font-size:0.82rem;">${users || muted('Sin usuarios registrados')}</div>` : ''}
          <div class="summary-label" style="margin-top:6px;">Credenciales:</div>
          <div class="summary-value" style="font-size:0.82rem;">${renderCreds(creds[idx])}</div>
        </div>`;
    }).join('');

    el.innerHTML = `${SUMMARY_STYLE}
      <div style="margin-bottom:20px; padding:16px; background:rgba(99,102,241,0.06); border:1px solid rgba(99,102,241,0.2); border-radius:10px;">
        <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px;">
          <div>
            <div style="font-size:1.1rem; font-weight:700; color:#fff;">🖥️ Servidor: ${esc((srv.hostname || 'N/A').trim())}</div>
            <div style="font-size:0.8rem; color:var(--text-muted); margin-top:4px;">Generado: ${esc(new Date().toLocaleString())}</div>
          </div>
          <div style="font-size:0.78rem; color:var(--text-muted); text-align:right;">
            Uptime: <span style="color:var(--text-main);">${esc((srv.uptime || '').replace(/^.*up\s+/, 'up ').trim() || 'N/A')}</span>
          </div>
        </div>
      </div>

      <div class="summary-section">
        <div class="summary-section-title">📊 Estado Actual del Servidor</div>
        <div class="summary-grid">
          <div class="summary-card"><div class="summary-card-title">💻 CPU</div><div style="font-size:1.5rem; font-weight:700; color:var(--accent);">${esc(srv.cpu || 'N/A')}</div></div>
          <div class="summary-card"><div class="summary-card-title">🧠 Memoria RAM</div><div style="font-size:1.5rem; font-weight:700; color:var(--accent);">${esc(srv.memory || 'N/A')}</div></div>
          <div class="summary-card" style="grid-column:1/-1;"><div class="summary-card-title">💾 Disco (raíz /)</div><div style="font-size:0.95rem; font-weight:600;">${esc(diskRoot)}</div></div>
        </div>
      </div>

      <div class="summary-section">
        <div class="summary-section-title">🌐 Interfaces de Red</div>
        <div class="summary-grid">${ifaceCards}</div>
      </div>

      <div class="summary-section">
        <div class="summary-section-title">🔗 Servicios — Accesos</div>
        <div class="table-responsive">
          <table class="table-premium">
            <thead><tr><th>Servicio</th><th>Contenedor / Stack</th><th>Enlaces</th><th>Estado</th></tr></thead>
            <tbody>
              ${serviceRows}
              <tr>
                <td style="font-weight:600;">🔐 Server Manager</td><td>—</td>
                <td class="mono" style="color:var(--accent); font-size:0.8rem;">${esc(window.location.origin)}</td>
                <td>${makeBadge('Activo', 'status-online')}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <div class="summary-section">
        <div class="summary-section-title">💾 Almacenamiento, Usuarios y Credenciales</div>
        <div class="summary-grid">${serviceCards || muted('Sin servicios configurados')}</div>
      </div>

      <div style="margin-top:24px; padding:14px; background:rgba(255,255,255,0.02); border:1px solid var(--border); border-radius:8px;">
        <div style="font-weight:600; margin-bottom:8px; color:#fff;">📌 Notas de acceso</div>
        <ul style="font-size:0.82rem; color:var(--text-muted); padding-left:20px; line-height:1.8;">
          <li><strong>Server Manager:</strong> <code>${esc(window.location.origin)}</code></li>
          <li><strong>Panel de administración:</strong> usuario del sistema Linux, misma contraseña</li>
          <li>Este documento contiene credenciales: guárdalo en un lugar seguro.</li>
        </ul>
      </div>`;
  } catch (err) {
    el.innerHTML = `<p class="text-muted" style="color:var(--danger);">Error al cargar resumen: ${esc(err.message)}</p>`;
  }
}

export function printSummary() {
  const content = $('summary-content').innerHTML
    .replace(/class="status-badge status-online"/g, 'class="badge-online"')
    .replace(/class="status-badge status-offline"/g, 'class="badge-offline"')
    .replace(/class="status-badge status-warning"/g, 'style="color:#d97706;font-weight:700"')
    .replace(/class="status-badge status-unknown"/g, 'style="color:#94a3b8"')
    .replace(/<span class="dot"><\/span>/g, '');
  const win = window.open('', '_blank', 'width=900,height=700');
  if (!win) return;
  win.document.write(`<!DOCTYPE html>
    <html lang="es"><head><meta charset="UTF-8"/><title>Resumen de Servicios — Server Manager</title>
    <style>
      * { margin:0; padding:0; box-sizing:border-box; }
      body { font-family: system-ui, -apple-system, 'Segoe UI', sans-serif; padding:30px; color:#1a1a2e; background:#fff; font-size:0.85rem; }
      h1 { font-size:1.3rem; margin-bottom:4px; }
      .subtitle { font-size:0.8rem; color:#666; margin-bottom:20px; }
      table { width:100%; border-collapse:collapse; margin-top:8px; }
      th { background:#f1f5f9; padding:8px 10px; text-align:left; font-size:0.75rem; text-transform:uppercase; color:#475569; border-bottom:2px solid #e2e8f0; }
      td { padding:8px 10px; border-bottom:1px solid #e2e8f0; font-size:0.82rem; }
      code { background:#f1f5f9; padding:1px 4px; border-radius:3px; font-size:0.78rem; color:#334155; }
      .summary-section { margin-top:18px; page-break-inside:avoid; }
      .summary-section-title { font-size:0.9rem; font-weight:700; margin-bottom:8px; padding-bottom:4px; border-bottom:2px solid #6366f1; display:inline-block; }
      .summary-grid { display:grid; grid-template-columns:1fr 1fr; gap:12px; }
      .summary-card { padding:10px 12px; background:#f8fafc; border:1px solid #e2e8f0; border-radius:6px; }
      .summary-card-title { font-weight:700; font-size:0.82rem; margin-bottom:6px; color:#1e293b; }
      .summary-label { font-size:0.72rem; color:#64748b; margin-bottom:1px; }
      .summary-value { font-size:0.82rem; color:#1e293b; }
      .badge-online { color:#16a34a; font-weight:700; }
      .badge-offline { color:#dc2626; font-weight:700; }
      .footer { margin-top:20px; text-align:center; font-size:0.7rem; color:#94a3b8; border-top:1px solid #e2e8f0; padding-top:10px; }
      @media print { body { padding:15px; font-size:0.8rem; } .summary-grid { gap:8px; } }
    </style></head>
    <body>
      <h1>🖥️ Resumen de Servicios del Servidor</h1>
      <div class="subtitle">Server Manager — Referencia de acceso y configuración</div>
      ${content}
      <div class="footer">Generado desde Server Manager — ${esc(new Date().toLocaleString())}</div>
    </body></html>`);
  win.document.close();
  setTimeout(() => win.print(), 500);
}
