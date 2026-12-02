/* "Resumen & Hardware" tab: host status, resource usage and host reboot. */
import { api } from './api.js';
import { parseDf, renderStorageDisks } from './monitoring.js';
import { $, confirmModal, makeBadge, setButtonLoading, showToast } from './utils.js';

export async function refreshDashboardTab() {
  const [status, storage, health] = await Promise.all([
    api('api/dashboard'),
    api('api/storage'),
    api('api/storage/health').catch(() => ({ disks: [] })),
  ]);

  const srv = status.server;
  $('srv-status').innerHTML = srv.status === 'online' ? makeBadge('En línea', 'status-online') : makeBadge('Apagado', 'status-offline');
  $('srv-hostname').textContent = srv.hostname || '—';
  $('srv-uptime').textContent = (srv.uptime || '').replace(/^.*up\s+/, 'up ').trim() || '—';

  const cpuPct = parseFloat((srv.cpu || '0%').replace('%', '')) || 0;
  $('monitor-cpu-val').textContent = `${cpuPct.toFixed(1)}%`;
  $('monitor-cpu-fill').style.width = `${cpuPct}%`;

  const ramMatch = (srv.memory || '').match(/^([^\s]+)\s*\(([^)]+)%\)/);
  if (ramMatch) {
    const ramPct = parseFloat(ramMatch[2]) || 0;
    $('monitor-ram-val').textContent = ramMatch[1];
    $('monitor-ram-pct').textContent = `${ramPct.toFixed(1)}% en uso`;
    $('monitor-ram-fill').style.width = `${ramPct}%`;
  }

  const root = parseDf(storage.disk_usage).find((d) => d.mount === '/');
  const rootPct = root ? root.percent : 0;
  $('monitor-disk-val').textContent = `${rootPct}%`;
  const fill = $('monitor-disk-fill');
  fill.style.width = `${rootPct}%`;
  fill.className = 'progress-fill' + (rootPct >= 90 ? ' critical' : rootPct >= 75 ? ' warn' : '');

  renderStorageDisks(storage, health);
}

export async function handleReboot() {
  if (!await confirmModal('Reiniciar Servidor', 'Se enviará orden de reinicio inmediato. ¿Confirmar?')) return;
  const btn = $('reboot-button');
  setButtonLoading(btn, true);
  showToast('Enviando comando de reinicio...', 'info');
  try {
    await api('api/server/reboot', 'POST');
    showToast('Reinicio enviado. El servidor tardará ~2 minutos en volver.', 'success', 8000);
  } catch (err) {
    showToast(`Error: ${err.message}`, 'error');
  } finally {
    setButtonLoading(btn, false);
  }
}
