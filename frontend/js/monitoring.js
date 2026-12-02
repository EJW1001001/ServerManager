/* Live CPU/RAM charts, storage usage and S.M.A.R.T. disk health. */
import { api } from './api.js';
import { state } from './state.js';
import { $, esc } from './utils.js';

let cpuChart = null;
let ramChart = null;
let chartInterval = null;

// ─── Charts (Chart.js is loaded globally from index.html) ───
export function initCharts() {
  stopCharts();
  const options = {
    responsive: true,
    animation: false,
    scales: {
      x: { display: false },
      y: { min: 0, max: 100, ticks: { color: '#a0aabf' }, grid: { color: 'rgba(255,255,255,0.05)' } },
    },
    plugins: { legend: { display: false } },
  };
  const series = (color, fill) => ({
    labels: Array(20).fill(''),
    datasets: [{ data: Array(20).fill(0), borderColor: color, backgroundColor: fill, fill: true, tension: 0.4 }],
  });
  if (typeof window.Chart === 'undefined') return;
  cpuChart = new window.Chart($('cpuChart').getContext('2d'), { type: 'line', data: series('#42a5f5', 'rgba(66, 165, 245, 0.2)'), options });
  ramChart = new window.Chart($('ramChart').getContext('2d'), { type: 'line', data: series('#66bb6a', 'rgba(102, 187, 106, 0.2)'), options });
  chartInterval = setInterval(updateCharts, 3000);
  updateCharts();
}

export function stopCharts() {
  if (chartInterval) clearInterval(chartInterval);
  chartInterval = null;
  if (cpuChart) cpuChart.destroy();
  if (ramChart) ramChart.destroy();
  cpuChart = ramChart = null;
}

async function updateCharts() {
  if (state.activeTab !== 'tab-resumen' || !cpuChart) return;
  try {
    const stats = await api('api/monitoring/stats');
    for (const [chart, value] of [[cpuChart, stats.cpu_percent], [ramChart, stats.ram_percent]]) {
      chart.data.datasets[0].data.shift();
      chart.data.datasets[0].data.push(value);
      chart.update();
    }
  } catch (e) {
    console.error('Error updating charts', e);
  }
}

// ─── Storage ───
/** Parse `df -h --output=...` text into rows. */
export function parseDf(text) {
  const rows = [];
  const lines = (text || '').trim().split('\n');
  for (let i = 1; i < lines.length; i++) {
    const parts = lines[i].trim().split(/\s+/);
    if (parts.length >= 7) {
      const pct = parseInt(parts[5], 10);
      rows.push({ source: parts[0], size: parts[2], used: parts[3], avail: parts[4], percent: isNaN(pct) ? 0 : pct, mount: parts.slice(6).join(' ') });
    }
  }
  return rows;
}

export function renderStorageDisks(data, health) {
  const container = $('storage-bars');
  const deviceSection = $('device-list-section');
  const healthMap = {};
  (health && health.disks ? health.disks : []).forEach((d) => { healthMap[d.device] = d; });

  if (data.disk_usage) {
    const disks = parseDf(data.disk_usage).filter((d) => d.source !== 'none' && !(d.mount.startsWith('/boot/efi')));
    container.innerHTML = disks.length === 0
      ? '<p class="text-muted">Sin información de discos.</p>'
      : disks.map((d) => {
          const fillClass = d.percent >= 90 ? 'critical' : d.percent >= 75 ? 'warn' : '';
          const label = d.mount === '/' ? '/ (raíz)' : d.mount || d.source;
          return `
            <div class="disk-item">
              <div class="disk-header">
                <span class="disk-label">💽 ${esc(label)}</span>
                <span class="disk-usage-text">${esc(d.used)} / ${esc(d.size)} (${d.percent}%)</span>
              </div>
              <div class="progress-bar"><div class="progress-fill ${fillClass}" style="width: ${d.percent}%"></div></div>
            </div>`;
        }).join('');
  } else {
    container.innerHTML = '<p class="text-muted">No se pudo obtener información de disco.</p>';
  }

  const physical = (data.block_devices && data.block_devices.blockdevices || []).filter((d) => d.type === 'disk');
  if (physical.length === 0) {
    deviceSection.innerHTML = '';
    return;
  }
  deviceSection.innerHTML = `
    <div class="device-list" style="margin-top:12px;">
      <div class="device-list-title">Dispositivos físicos — Salud S.M.A.R.T.</div>
      ${physical.map((d) => {
        const h = healthMap[d.name];
        let badge = '<span class="badge badge-warn">Sin datos</span>';
        let extra = '';
        if (h) {
          if (h.passed === true) badge = '<span class="badge badge-ok">✔ PASSED</span>';
          else if (h.passed === false) badge = '<span class="badge badge-critical">✘ FAILED</span>';
          else badge = '<span class="badge badge-warn">? N/A</span>';
          if (h.temperature != null) extra += ` <span class="dev-temp">🌡️ ${esc(h.temperature)}°C</span>`;
          if (h.percentage_used != null) extra += ` <span class="dev-wear">⚠️ ${esc(h.percentage_used)}% usado</span>`;
          if (h.power_on_hours != null) extra += ` <span class="dev-poh">⏱ ${esc(h.power_on_hours)}h</span>`;
          if (h.media_errors > 0) extra += ` <span class="dev-errs" style="color:var(--danger);">⚠ ${esc(h.media_errors)} error(es)</span>`;
        }
        return `
          <div class="device-row">
            <span class="dev-icon">💿</span>
            <span class="dev-name">/dev/${esc(d.name)}</span>
            <span class="dev-size">${esc(d.size || '')}</span>
            <span class="dev-health">${badge}${extra}</span>
            <button class="btn btn-ghost btn-sm" data-action="disk-health" data-device="${esc(d.name)}" title="Verificar salud">🔍</button>
          </div>`;
      }).join('')}
    </div>`;
}

// ─── Disk health detail card ───
const dash = (v, suffix = '') => (v != null ? `${esc(v)}${suffix}` : '—');

export async function showDiskHealth(devName) {
  const card = $('card-disk-health');
  const body = $('health-card-body');
  $('health-card-title').textContent = `🩺 Salud de /dev/${devName}`;
  body.innerHTML = '<p class="text-muted" style="text-align:center;padding:20px;">⏳ Verificando salud del disco...</p>';
  card.classList.remove('hidden');

  try {
    const health = await api('api/storage/health');
    const disk = health.disks.find((d) => d.device === devName);
    if (!disk) { body.innerHTML = '<p class="text-muted">Sin datos de salud para este disco.</p>'; return; }

    const isNvme = disk.type === 'nvme';
    const tb = (units) => (units != null ? `${(units * 512000 / 1e12).toFixed(2)} TB` : '—');
    const statusBadge = disk.passed === true
      ? '<span class="badge badge-ok" style="font-size:0.85rem;padding:4px 14px;">✔ APROBADO</span>'
      : disk.passed === false
        ? '<span class="badge badge-critical" style="font-size:0.85rem;padding:4px 14px;">✘ FALLADO</span>'
        : '<span class="badge badge-warn">? N/A</span>';

    const nvmeSection = isNvme ? `
      <div class="health-section">
        <div class="health-section-title">NVMe — Desgaste y E/S</div>
        <table class="health-table">
          <tr><td>Porcentaje usado</td><td><strong>${dash(disk.percentage_used, '%')}</strong></td></tr>
          <tr><td>Spare disponible</td><td>${dash(disk.available_spare, '%')} (umbral: ${dash(disk.available_spare_threshold, '%')})</td></tr>
          <tr><td>Datos leídos</td><td>${tb(disk.data_units_read)}</td></tr>
          <tr><td>Datos escritos</td><td>${tb(disk.data_units_written)}</td></tr>
          <tr><td>Lecturas de host</td><td>${disk.host_reads != null ? disk.host_reads.toLocaleString() : '—'}</td></tr>
          <tr><td>Escrituras de host</td><td>${disk.host_writes != null ? disk.host_writes.toLocaleString() : '—'}</td></tr>
          <tr><td>Errores de medio</td><td><strong>${dash(disk.media_errors)}</strong></td></tr>
          <tr><td>Tiempo ocupado</td><td>${dash(disk.controller_busy_time, ' min')}</td></tr>
        </table>
      </div>` : `
      <div class="health-section">
        <div class="health-section-title">ATA — Sectores Reasignados</div>
        <table class="health-table">
          <tr><td>Sectores reasignados</td><td><strong>${dash(disk.ata_reallocated_sectors)}</strong></td></tr>
          <tr><td>Sectores pendientes</td><td><strong>${dash(disk.ata_pending_sectors)}</strong></td></tr>
          <tr><td>Sectores incorregibles</td><td><strong>${dash(disk.ata_uncorrectable)}</strong></td></tr>
        </table>
      </div>`;

    body.innerHTML = `
      <div class="health-grid">
        <div class="health-section">
          <div class="health-section-title">Estado General</div>
          <div class="health-status">${statusBadge}</div>
          <table class="health-table">
            <tr><td>Modelo</td><td>${esc(disk.model || '—')}</td></tr>
            <tr><td>Serial</td><td>${esc(disk.serial || '—')}</td></tr>
            <tr><td>Firmware</td><td>${esc(disk.firmware || '—')}</td></tr>
            <tr><td>Capacidad</td><td>${disk.capacity ? `${(disk.capacity / 1e12).toFixed(1)} TB` : '—'}</td></tr>
            ${isNvme ? `<tr><td>NVMe Version</td><td>${esc(disk.nvme_version || '—')}</td></tr>` : ''}
          </table>
        </div>
        <div class="health-section">
          <div class="health-section-title">Temperatura y Tiempo</div>
          <table class="health-table">
            <tr><td>Temperatura</td><td><strong>${dash(disk.temperature, '°C')}</strong></td></tr>
            <tr><td>Horas encendido</td><td>${dash(disk.power_on_hours, ' h')}</td></tr>
            <tr><td>Ciclos de energía</td><td>${dash(disk.power_cycles ?? disk.ata_power_cycles)}</td></tr>
            <tr><td>Apagados inseguros</td><td>${dash(disk.unsafe_shutdowns)}</td></tr>
          </table>
        </div>
        ${nvmeSection}
      </div>
      <div class="health-footer">
        <span class="text-muted" style="font-size:0.72rem;">Última verificación: ${new Date().toLocaleString()}</span>
      </div>`;
  } catch (err) {
    body.innerHTML = `<p class="text-muted">Error al verificar salud: ${esc(err.message)}</p>`;
  }
}
