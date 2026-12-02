/* Activity log (audit trail) tab. */
import { api } from './api.js';
import { $, emptyRow, errorRow, esc, filterTableRows, formatDateTime } from './utils.js';

const ACTION_COLORS = {
  LOGIN: '#4ade80', LOGIN_FAILED: '#f87171', LOGOUT: '#94a3b8',
  SERVICE_START: '#34d399', SERVICE_STOP: '#f87171', SERVICE_RESTART: '#fbbf24',
  DOCKER_START: '#34d399', DOCKER_STOP: '#f87171', DOCKER_RESTART: '#fbbf24',
  DOCKER_REMOVE: '#f87171', DOCKER_IMAGE_REMOVE: '#f87171', DOCKER_VOLUME_REMOVE: '#f87171',
  USER_CREATE: '#818cf8', USER_UPDATE: '#818cf8', USER_DELETE: '#f87171',
  PROCESS_KILL: '#fb923c', SERVER_REBOOT: '#ef4444',
};

export async function loadActivityLogs() {
  const list = $('logs-list');
  try {
    const data = await api('api/logs?limit=200');
    list.innerHTML = data.length === 0 ? emptyRow(5, 'No hay logs registrados.') : data.map((log) => `
      <tr>
        <td class="mono" style="font-size:0.78rem; color:var(--text-muted);">${formatDateTime(log.created_at)}</td>
        <td style="font-weight:600;">${esc(log.username)}</td>
        <td><span style="color:${ACTION_COLORS[log.action] || '#94a3b8'}; font-weight:700; font-size:0.8rem;">${esc(log.action)}</span></td>
        <td style="font-size:0.78rem; color:var(--text-secondary);">${esc(log.details || '—')}</td>
        <td class="mono" style="font-size:0.75rem; color:var(--text-muted);">${esc(log.ip_address || '—')}</td>
      </tr>`).join('');
    const query = $('log-search').value.toLowerCase();
    if (query) filterTableRows('logs-list', query);
  } catch (err) {
    list.innerHTML = errorRow(5, err);
  }
}

export function initLogs() {
  $('btn-refresh-logs').addEventListener('click', loadActivityLogs);
  $('log-search').addEventListener('input', (e) => filterTableRows('logs-list', e.target.value.toLowerCase()));
}
