/* ======================================================
   Server Manager Pro — Frontend Controller
   ====================================================== */

let accessToken = null;
let refreshInterval = null;
let activeTab = 'tab-resumen';
let activeDockerSub = 'docker-containers';
let processInterval = null;
let logRefreshInterval = null;
let currentLoggingContainerId = null;
let editingUserId = null;

// ─── DOM References ───
const $ = (id) => document.getElementById(id);
const loginPanel = $('login-panel');
const logoutButton = $('logout-button');
const refreshButton = $('refresh-button');
const rebootButton = $('reboot-button');
const loginMessage = $('login-message');
const toastContainer = $('toast-container');
const lastUpdate = $('last-update');
const sidebar = $('app-sidebar');
const toggleSidebarBtn = $('toggle-sidebar');
const pageTitle = $('page-title');
const pageSubtitle = $('page-subtitle');

// ─── Toast Notifications ───
function showToast(message, type = 'info', duration = 4000) {
  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  const icons = { info: 'ℹ️', success: '✅', error: '❌' };
  toast.innerHTML = `<span>${icons[type] || ''}</span><span>${message}</span>`;
  toastContainer.appendChild(toast);
  setTimeout(() => {
    toast.classList.add('leaving');
    setTimeout(() => toast.remove(), 300);
  }, duration);
}

// ─── Status Badge Generator ───
function makeBadge(text, statusClass) {
  return `<span class="status-badge ${statusClass}"><span class="dot"></span>${text}</span>`;
}

function serviceStatusBadge(statusText) {
  const s = (statusText || '').toLowerCase().trim();
  if (s === 'active' || s === 'running' || s === 'online' || s === 'up') return makeBadge('Activo', 'status-online');
  if (s === 'inactive' || s === 'stopped' || s === 'dead' || s === 'exited' || s === 'offline') return makeBadge('Detenido', 'status-offline');
  if (s === 'activating' || s === 'reloading' || s === 'restarting') return makeBadge('Iniciando', 'status-warning');
  if (s === 'failed') return makeBadge('Error', 'status-offline');
  return makeBadge(statusText || 'Desconocido', 'status-unknown');
}

// ─── Confirmation Modal ───
function confirmModal(title, message) {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.innerHTML = `
      <div class="modal-box">
        <h3>⚠️ ${title}</h3>
        <p>${message}</p>
        <div class="modal-actions">
          <button class="btn btn-secondary" id="modal-cancel">Cancelar</button>
          <button class="btn btn-danger" id="modal-confirm">Confirmar</button>
        </div>
      </div>`;
    document.body.appendChild(overlay);
    overlay.querySelector('#modal-confirm').addEventListener('click', () => { overlay.remove(); resolve(true); });
    overlay.querySelector('#modal-cancel').addEventListener('click', () => { overlay.remove(); resolve(false); });
    overlay.addEventListener('click', (e) => { if (e.target === overlay) { overlay.remove(); resolve(false); } });
  });
}

// ─── Button Loading State ───
function setButtonLoading(btn, loading) {
  if (!btn) return;
  if (loading) {
    btn.dataset.originalHtml = btn.innerHTML;
    btn.innerHTML = '<span class="spinner"></span>';
    btn.disabled = true;
  } else {
    btn.innerHTML = btn.dataset.originalHtml || btn.innerHTML;
    btn.disabled = false;
  }
}

// ─── API Fetcher ───
async function api(path, method = 'GET', body = null) {
  const options = {
    method,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
  };
  if (body) options.body = JSON.stringify(body);
  const res = await fetch(path, options);
  if (res.status === 401) {
    showToast('Sesión expirada. Redirigiendo...', 'error');
    setTimeout(() => handleLogout(), 1200);
    throw new Error('Sesión no autorizada');
  }
  if (!res.ok) {
    const errorData = await res.json().catch(() => ({}));
    throw new Error(errorData.detail || `Error ${res.status}`);
  }
  return await res.json();
}

// ─── Bootstrapper ───
async function initialize() {
  try {
    const storedToken = localStorage.getItem('access_token');
    const storedUsername = localStorage.getItem('user_username');
    const storedRole = localStorage.getItem('user_role');
    if (storedToken && storedUsername) {
      accessToken = storedToken;
      loginPanel.classList.add('hidden');
      $('user-username').textContent = storedUsername;
      $('user-avatar').textContent = storedUsername.charAt(0).toUpperCase();
      if ($('user-role-label')) $('user-role-label').textContent = storedRole || 'Admin';

      document.querySelectorAll('.hidden-auth').forEach(el => el.classList.remove('hidden-auth'));
      sidebar.classList.remove('hidden', 'collapsed');
      await switchTab('tab-resumen');
      startAutoRefresh();
    } else {
      sidebar.classList.add('hidden');
    }

    $('login-button').addEventListener('click', handleLogin);
    $('password').addEventListener('keydown', (e) => { if (e.key === 'Enter') handleLogin(); });
    logoutButton.addEventListener('click', handleLogout);
    $('logout-button-header').addEventListener('click', handleLogout);

    toggleSidebarBtn.addEventListener('click', () => {
      sidebar.classList.toggle('collapsed');
      toggleSidebarBtn.title = sidebar.classList.contains('collapsed') ? 'Expandir menú' : 'Colapsar menú';
    });

    document.querySelectorAll('.nav-item').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.target));
    });

    document.querySelectorAll('.sub-nav-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.sub-nav-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        activeDockerSub = btn.dataset.sub;
        document.querySelectorAll('.sub-pane-content').forEach(pane => pane.classList.add('hidden'));
        $(activeDockerSub).classList.remove('hidden');
        refreshDockerTab();
      });
    });

    refreshButton.addEventListener('click', () => refreshActiveTab());
    rebootButton.addEventListener('click', handleReboot);

    $('health-card-close').addEventListener('click', () => $('card-disk-health').classList.add('hidden'));
    document.addEventListener('click', (e) => {
      const btn = e.target.closest('.health-check-btn');
      if (btn) showDiskHealth(btn.dataset.device);
    });

    document.querySelectorAll('[data-service]').forEach((btn) => {
      btn.addEventListener('click', () => handleServiceAction(btn));
    });

    $('ping-submit').addEventListener('click', handlePing);
    $('ping-host').addEventListener('keydown', (e) => { if (e.key === 'Enter') handlePing(); });

    $('docker-search').addEventListener('input', (e) => filterTableRows('docker-containers-list', e.target.value.toLowerCase()));
    $('connection-filter-state').addEventListener('change', () => refreshNetworkTab());
    $('connection-search').addEventListener('input', (e) => filterTableRows('network-connections-list', e.target.value.toLowerCase()));
    $('process-search').addEventListener('input', (e) => filterTableRows('process-list', e.target.value.toLowerCase()));
    $('process-auto-refresh').addEventListener('change', (e) => {
      if (e.target.checked) startProcessInterval();
      else if (processInterval) clearInterval(processInterval);
    });

    $('logs-modal-close').addEventListener('click', closeLogsModal);
    $('logs-refresh').addEventListener('click', () => loadDockerLogs(currentLoggingContainerId));
    $('logs-tail').addEventListener('change', () => {
      if (currentLoggingContainerId) loadDockerLogs(currentLoggingContainerId);
    });

    // Users tab
    $('btn-new-user').addEventListener('click', () => openUserModal(null));
    $('user-modal-cancel').addEventListener('click', closeUserModal);
    $('user-modal-save').addEventListener('click', saveUser);
    $('user-modal').addEventListener('click', (e) => { if (e.target === $('user-modal')) closeUserModal(); });

    // Logs tab
    $('btn-refresh-logs').addEventListener('click', loadActivityLogs);
    $('log-search').addEventListener('input', (e) => filterTableRows('logs-list', e.target.value.toLowerCase()));

  } catch (err) {
    showToast(`Error al inicializar: ${err.message}`, 'error');
  }
}

// ─── Login Flow ───
async function handleLogin() {
  loginMessage.classList.remove('visible');
  const username = $('username').value.trim();
  const password = $('password').value.trim();
  if (!username || !password) {
    loginMessage.textContent = 'Completa usuario y contraseña.';
    loginMessage.classList.add('visible');
    return;
  }
  setButtonLoading($('login-button'), true);
  try {
    const res = await fetch('api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    if (!res.ok) {
      const errorData = await res.json().catch(() => ({}));
      loginMessage.textContent = errorData.detail || 'Error de autenticación';
      loginMessage.classList.add('visible');
      return;
    }
    const data = await res.json();
    accessToken = data.access_token;
    localStorage.setItem('access_token', accessToken);
    localStorage.setItem('user_username', username);
    localStorage.setItem('user_role', data.user.role);

    loginPanel.classList.add('hidden');
    sidebar.classList.remove('hidden', 'collapsed');
    document.querySelectorAll('.hidden-auth').forEach(el => el.classList.remove('hidden-auth'));
    $('user-username').textContent = username;
    $('user-avatar').textContent = username.charAt(0).toUpperCase();
    if ($('user-role-label')) $('user-role-label').textContent = data.user.role;
    showToast(`Sesión iniciada como ${username}`, 'success');
    await switchTab('tab-resumen');
    startAutoRefresh();
  } catch (err) {
    loginMessage.textContent = err.message;
    loginMessage.classList.add('visible');
  } finally {
    setButtonLoading($('login-button'), false);
  }
}

// ─── Logout Flow ───
async function handleLogout() {
  accessToken = null;
  localStorage.removeItem('access_token');
  localStorage.removeItem('user_username');
  localStorage.removeItem('user_role');
  if (refreshInterval) clearInterval(refreshInterval);
  if (processInterval) clearInterval(processInterval);
  closeLogsModal();
  sidebar.classList.add('hidden');
  document.querySelectorAll('.tab-pane').forEach(p => p.classList.add('hidden'));
  document.querySelectorAll('.hidden-auth').forEach(el => el.classList.add('hidden-auth'));
  loginPanel.classList.remove('hidden');
  $('username').value = '';
  $('password').value = '';
  loginMessage.classList.remove('visible');
}

// ─── Tab Switching ───
async function switchTab(tabId) {
  activeTab = tabId;
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.classList.remove('active');
    if (btn.dataset.target === tabId) {
      btn.classList.add('active');
      pageTitle.textContent = btn.querySelector('.nav-label').textContent;
      pageSubtitle.textContent = getSubtitleForTab(tabId);
    }
  });
  document.querySelectorAll('.tab-pane').forEach((pane) => pane.classList.add('hidden'));
  $(tabId).classList.remove('hidden');
  if (processInterval) clearInterval(processInterval);
  await refreshActiveTab();
  if (tabId === 'tab-monitoreo' && $('process-auto-refresh').checked) startProcessInterval();
}

function getSubtitleForTab(tabId) {
  const map = {
    'tab-resumen': 'Información general de salud y servicios locales del servidor',
    'tab-docker': 'Administración completa de contenedores, imágenes, volúmenes y redes Docker',
    'tab-redes': 'Inspección de sockets TCP/UDP, interfaces de red locales y diagnósticos',
    'tab-monitoreo': 'Monitoreo de recursos del sistema en tiempo real y administrador de tareas',
    'tab-usuarios': 'Gestión de cuentas de acceso al panel de control',
    'tab-logs': 'Historial de cambios y acciones realizadas en el sistema',
  };
  return map[tabId] || 'Supervisión y gestión del servidor';
}

// ─── Auto Refresh ───
function startAutoRefresh() {
  if (refreshInterval) clearInterval(refreshInterval);
  refreshInterval = setInterval(() => {
    if (activeTab !== 'tab-monitoreo') refreshActiveTab(true);
  }, 30000);
}

function startProcessInterval() {
  if (processInterval) clearInterval(processInterval);
  processInterval = setInterval(() => {
    if (activeTab === 'tab-monitoreo') loadProcesses(true);
  }, 5000);
}

async function refreshActiveTab(silent = false) {
  if (!silent) setButtonLoading(refreshButton, true);
  try {
    if (activeTab === 'tab-resumen') await refreshResumenTab();
    else if (activeTab === 'tab-docker') await refreshDockerTab();
    else if (activeTab === 'tab-redes') await refreshNetworkTab();
    else if (activeTab === 'tab-monitoreo') await refreshMonitoringTab();
    else if (activeTab === 'tab-usuarios') await loadUsers();
    else if (activeTab === 'tab-logs') await loadActivityLogs();
    const now = new Date().toLocaleTimeString('es-CR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    lastUpdate.textContent = `Actualizado: ${now}`;
  } catch (err) {
    if (err.message !== 'Sesión no autorizada') showToast(`Error al actualizar: ${err.message}`, 'error');
  } finally {
    if (!silent) setButtonLoading(refreshButton, false);
  }
}

// ══════════════════════════════════════════════════════
//  1. TAB: RESUMEN
// ══════════════════════════════════════════════════════
async function refreshResumenTab() {
  const [status, storage, health] = await Promise.all([
    api('api/dashboard'),
    api('api/storage'),
    api('api/storage/health').catch(() => ({disks:[]})),
  ]);

  const srv = status.server;
  const isOnline = srv.status === 'online';
  $('srv-status').innerHTML = isOnline ? makeBadge('En línea', 'status-online') : makeBadge('Apagado', 'status-offline');
  $('srv-hostname').textContent = srv.hostname || '—';
  $('srv-cpu').textContent = srv.cpu || '—';
  $('srv-memory').textContent = srv.memory || '—';
  $('srv-uptime').textContent = (srv.uptime || '').replace(/^.*up\s+/, 'up ').trim() || '—';

  // Recetas status
  const recetasSt = (status.recetas && status.recetas.status) || 'unknown';
  const recetasBadge = document.getElementById('recetas-badge');
  const recetasDetail = document.getElementById('recetas-detail');
  if (recetasBadge) recetasBadge.innerHTML = serviceStatusBadge(recetasSt);
  if (recetasDetail) recetasDetail.textContent = `Estado Docker: ${recetasSt}`;

  // Orthanc status
  const orthancSt = status.orthanc.status || 'unknown';
  const orthancBadge = document.getElementById('orthanc-badge');
  const orthancDetail = document.getElementById('orthanc-detail');
  if (orthancBadge) orthancBadge.innerHTML = serviceStatusBadge(orthancSt);
  if (orthancDetail) orthancDetail.textContent = `Estado Docker: ${orthancSt}`;

  // VideoTotem — show
  const allServices = status.videoTotem.all_services || [];
  const runningServices = status.videoTotem.running_services || [];
  const totalContainers = allServices.length;
  const runningCount = runningServices.length;

  if (totalContainers === 0) {
    // No info at all — could be compose not found
    $('videototem-badge').innerHTML = makeBadge('No disponible', 'status-unknown');
    $('videototem-detail').textContent = status.videoTotem.error || 'No se pudo leer el estado de compose';
    $('videototem-services-table').style.display = 'none';
  } else if (runningCount === 0) {
    $('videototem-badge').innerHTML = makeBadge('Detenido', 'status-offline');
    $('videototem-detail').textContent = `0 / ${totalContainers} contenedores activos`;
    renderVideoTotemTable(allServices);
  } else if (runningCount === totalContainers) {
    $('videototem-badge').innerHTML = makeBadge(`Activo (${runningCount})`, 'status-online');
    $('videototem-detail').textContent = `${runningCount} / ${totalContainers} contenedores corriendo`;
    renderVideoTotemTable(allServices);
  } else {
    $('videototem-badge').innerHTML = makeBadge(`Parcial (${runningCount}/${totalContainers})`, 'status-warning');
    $('videototem-detail').textContent = `${runningCount} / ${totalContainers} contenedores activos`;
    renderVideoTotemTable(allServices);
  }

  renderStorageDisks(storage, health);
}

function renderVideoTotemTable(services) {
  const tableEl = $('videototem-services-table');
  const bodyEl = $('videototem-services-body');
  if (!services || services.length === 0) {
    tableEl.style.display = 'none';
    return;
  }
  tableEl.style.display = '';
  bodyEl.innerHTML = services.map(s => {
    const isUp = /up/i.test(s.status);
    const badge = isUp ? makeBadge('running', 'status-online') : makeBadge('stopped', 'status-offline');
    const shortName = s.name.replace('multitotemvideo-', '').replace(/-1$/, '');
    return `<tr>
      <td class="mono" style="font-size:0.78rem;">${shortName}</td>
      <td>${badge} <span style="font-size:0.72rem; color:var(--text-muted);">${s.status}</span></td>
    </tr>`;
  }).join('');
}

function renderStorageDisks(data, health) {
  const container = $('storage-bars');
  const deviceSection = $('device-list-section');
  const healthMap = {};
  if (health && health.disks) {
    health.disks.forEach(d => { healthMap[d.device] = d; });
  }

  if (data.disk_usage) {
    const lines = data.disk_usage.trim().split('\n');
    const disks = [];
    for (let i = 1; i < lines.length; i++) {
      const parts = lines[i].trim().split(/\s+/);
      if (parts.length >= 7) {
        const source = parts[0];
        const mount = parts.slice(6).join(' ');
        // Filter out unimportant mounts
        if (mount.startsWith('/boot/efi') && mount !== '/') continue;
        if (source === 'none') continue;
        const pct = parseInt(parts[5], 10);
        disks.push({
          source, size: parts[2], used: parts[3], avail: parts[4],
          percent: isNaN(pct) ? 0 : pct, mount,
        });
      }
    }

    container.innerHTML = disks.length === 0
      ? '<p class="text-muted">Sin información de discos.</p>'
      : disks.map((d) => {
          const fillClass = d.percent >= 90 ? 'critical' : d.percent >= 75 ? 'warn' : '';
          const label = d.mount === '/' ? '/ (raíz)' : d.mount || d.source;
          return `
            <div class="disk-item">
              <div class="disk-header">
                <span class="disk-label">💽 ${label}</span>
                <span class="disk-usage-text">${d.used} / ${d.size} (${d.percent}%)</span>
              </div>
              <div class="progress-bar">
                <div class="progress-fill ${fillClass}" style="width: ${d.percent}%"></div>
              </div>
            </div>`;
        }).join('');
  } else {
    container.innerHTML = '<p class="text-muted">No se pudo obtener información de disco.</p>';
  }

  // Show only physical disks (type=disk) in lsblk with S.M.A.R.T. health
  if (data.block_devices && data.block_devices.blockdevices) {
    const physicalDisks = data.block_devices.blockdevices.filter(d => d.type === 'disk');
    if (physicalDisks.length > 0) {
      deviceSection.innerHTML = `
        <div class="device-list" style="margin-top:12px;">
          <div class="device-list-title">Dispositivos físicos — Salud S.M.A.R.T.</div>
          ${physicalDisks.map((d) => {
            const h = healthMap[d.name];
            let badge = '<span class="badge badge-warn">Sin datos</span>';
            let extra = '';
            if (h) {
              if (h.passed === true) badge = '<span class="badge badge-ok">✔ PASSED</span>';
              else if (h.passed === false) badge = '<span class="badge badge-critical">✘ FAILED</span>';
              else badge = '<span class="badge badge-warn">? N/A</span>';
              if (h.temperature != null) extra += ` <span class="dev-temp">🌡️ ${h.temperature}°C</span>`;
              if (h.percentage_used != null) extra += ` <span class="dev-wear">⚠️ ${h.percentage_used}% usado</span>`;
              if (h.power_on_hours != null) extra += ` <span class="dev-poh">⏱ ${h.power_on_hours}h</span>`;
              if (h.media_errors != null && h.media_errors > 0) extra += ` <span class="dev-errs" style="color:var(--danger);">⚠ ${h.media_errors} error(es)</span>`;
            }
            return `
            <div class="device-row">
              <span class="dev-icon">💿</span>
              <span class="dev-name">/dev/${d.name}</span>
              <span class="dev-size">${d.size || ''}</span>
              <span class="dev-health">${badge}${extra}</span>
              <button class="btn btn-ghost btn-sm health-check-btn" data-device="${d.name}" title="Verificar salud">🔍</button>
            </div>`;
          }).join('')}
        </div>`;
    } else {
      deviceSection.innerHTML = '';
    }
  } else {
    deviceSection.innerHTML = '';
  }
}

// ─── Disk Health Detail ───
async function showDiskHealth(devName) {
  const card = $('card-disk-health');
  const body = $('health-card-body');
  $('health-card-title').textContent = `🩺 Salud de /dev/${devName}`;
  body.innerHTML = '<p class="text-muted" style="text-align:center;padding:20px;">⏳ Verificando salud del disco...</p>';
  card.classList.remove('hidden');

  try {
    const health = await api('api/storage/health');
    const disk = health.disks.find(d => d.device === devName);
    if (!disk) { body.innerHTML = '<p class="text-muted">Sin datos de salud para este disco.</p>'; return; }

    const isNvme = disk.type === 'nvme';
    const pct = disk.percentage_used != null ? disk.percentage_used : (disk.ata_media_wear != null ? disk.ata_media_wear : null);
    const temp = disk.temperature != null ? `${disk.temperature}°C` : '—';
    const poh = disk.power_on_hours != null ? `${disk.power_on_hours} h` : '—';
    const spare = disk.available_spare != null ? `${disk.available_spare}%` : '—';
    const spareThr = disk.available_spare_threshold != null ? `${disk.available_spare_threshold}%` : '—';
    const dataRead = disk.data_units_read != null ? `${(disk.data_units_read * 512000 / 1e12).toFixed(2)} TB` : '—';
    const dataWrit = disk.data_units_written != null ? `${(disk.data_units_written * 512000 / 1e12).toFixed(2)} TB` : '—';
    const pc = disk.power_cycles != null ? disk.power_cycles : (disk.ata_power_cycles != null ? disk.ata_power_cycles : '—');
    const unsafe = disk.unsafe_shutdowns != null ? disk.unsafe_shutdowns : '—';
    const busyt = disk.controller_busy_time != null ? `${disk.controller_busy_time} min` : '—';
    const mediaErr = isNvme ? (disk.media_errors != null ? disk.media_errors : '—') : '—';
    const hostR = disk.host_reads != null ? disk.host_reads.toLocaleString() : '—';
    const hostW = disk.host_writes != null ? disk.host_writes.toLocaleString() : '—';
    const capacity = disk.capacity ? `${(disk.capacity / 1e12).toFixed(1)} TB` : '—';
    const realloc = disk.ata_reallocated_sectors != null ? disk.ata_reallocated_sectors : null;
    const pending = disk.ata_pending_sectors != null ? disk.ata_pending_sectors : null;
    const uncorr = disk.ata_uncorrectable != null ? disk.ata_uncorrectable : null;

    const statusBadge = disk.passed === true
      ? '<span class="badge badge-ok" style="font-size:0.85rem;padding:4px 14px;">✔ APROBADO</span>'
      : disk.passed === false
        ? '<span class="badge badge-critical" style="font-size:0.85rem;padding:4px 14px;">✘ FALLADO</span>'
        : '<span class="badge badge-warn">? N/A</span>';

    const nvmeSection = isNvme ? `
      <div class="health-section">
        <div class="health-section-title">NVMe — Desgaste y E/S</div>
        <table class="health-table">
          <tr><td>Porcentaje usado</td><td><strong>${pct}%</strong></td></tr>
          <tr><td>Spare disponible</td><td>${spare} (umbral: ${spareThr})</td></tr>
          <tr><td>Datos leídos</td><td>${dataRead}</td></tr>
          <tr><td>Datos escritos</td><td>${dataWrit}</td></tr>
          <tr><td>Lecturas de host</td><td>${hostR}</td></tr>
          <tr><td>Escrituras de host</td><td>${hostW}</td></tr>
          <tr><td>Errores de medio</td><td><strong>${mediaErr}</strong></td></tr>
          <tr><td>Tiempo ocupado</td><td>${busyt}</td></tr>
        </table>
      </div>` : '';

    const ataSection = !isNvme ? `
      <div class="health-section">
        <div class="health-section-title">ATA — Sectores Reasignados</div>
        <table class="health-table">
          <tr><td>Sectores reasignados</td><td><strong>${realloc != null ? realloc : '—'}</strong></td></tr>
          <tr><td>Sectores pendientes</td><td><strong>${pending != null ? pending : '—'}</strong></td></tr>
          <tr><td>Sectores incorregibles</td><td><strong>${uncorr != null ? uncorr : '—'}</strong></td></tr>
        </table>
      </div>` : '';

    body.innerHTML = `
      <div class="health-grid">
        <div class="health-section">
          <div class="health-section-title">Estado General</div>
          <div class="health-status">${statusBadge}</div>
          <table class="health-table">
            <tr><td>Modelo</td><td>${disk.model || '—'}</td></tr>
            <tr><td>Serial</td><td>${disk.serial || '—'}</td></tr>
            <tr><td>Firmware</td><td>${disk.firmware || '—'}</td></tr>
            <tr><td>Capacidad</td><td>${capacity}</td></tr>
            ${isNvme ? '<tr><td>NVMe Version</td><td>' + (disk.nvme_version || '—') + '</td></tr>' : ''}
          </table>
        </div>
        <div class="health-section">
          <div class="health-section-title">Temperatura y Tiempo</div>
          <table class="health-table">
            <tr><td>Temperatura</td><td><strong>${temp}</strong></td></tr>
            <tr><td>Horas encendido</td><td>${poh}</td></tr>
            <tr><td>Ciclos de energía</td><td>${pc}</td></tr>
            <tr><td>Apagados inseguros</td><td>${unsafe}</td></tr>
          </table>
        </div>
        ${nvmeSection}
        ${ataSection}
      </div>
      <div class="health-footer">
        <span class="text-muted" style="font-size:0.72rem;">Última verificación: ${new Date().toLocaleString()}</span>
      </div>`;
  } catch (err) {
    body.innerHTML = `<p class="text-muted">Error al verificar salud: ${err.message}</p>`;
  }
}

// ══════════════════════════════════════════════════════
//  2. TAB: DOCKER
// ══════════════════════════════════════════════════════
async function refreshDockerTab() {
  if (activeDockerSub === 'docker-containers') await loadDockerContainers();
  else if (activeDockerSub === 'docker-images') await loadDockerImages();
  else if (activeDockerSub === 'docker-volumes') await loadDockerVolumes();
  else if (activeDockerSub === 'docker-networks') await loadDockerNetworks();
}

async function loadDockerContainers() {
  const listEl = $('docker-containers-list');
  try {
    const data = await api('api/docker/containers');
    if (data.length === 0) {
      listEl.innerHTML = `<tr><td colspan="6" class="text-center text-muted">No se encontraron contenedores Docker en el host.</td></tr>`;
      return;
    }
    listEl.innerHTML = data.map((c) => {
      const isRunning = c.State.toLowerCase() === 'running';
      const badge = isRunning ? makeBadge('Running', 'status-online') : makeBadge(c.State, 'status-offline');
      const startBtn = !isRunning ? `<button class="btn btn-success btn-sm" onclick="runContainerAction('${c.ID}', 'start')">▶ Iniciar</button>` : '';
      const stopBtn = isRunning ? `<button class="btn btn-danger btn-sm" onclick="runContainerAction('${c.ID}', 'stop')">⏹ Detener</button>` : '';
      const restartBtn = `<button class="btn btn-warning btn-sm" onclick="runContainerAction('${c.ID}', 'restart')">🔄</button>`;
      const removeBtn = `<button class="btn btn-secondary btn-sm" onclick="runContainerAction('${c.ID}', 'remove')" title="Eliminar"><span style="color:var(--danger)">🗑</span></button>`;
      const logsBtn = `<button class="btn btn-secondary btn-sm" onclick="openLogsModal('${c.ID}', '${c.Names}')">📋 Logs</button>`;
      return `
        <tr>
          <td style="font-weight:600; color:#fff;">${c.Names}</td>
          <td class="mono" title="${c.Image}">${c.Image.substring(0, 38)}${c.Image.length > 38 ? '…' : ''}</td>
          <td>${badge}</td>
          <td>${c.Status}</td>
          <td class="mono" style="font-size:0.76rem;">${c.Ports || '—'}</td>
          <td class="text-right"><div style="display:inline-flex; gap:5px;">${startBtn}${stopBtn}${restartBtn}${logsBtn}${removeBtn}</div></td>
        </tr>`;
    }).join('');
    const query = $('docker-search').value.toLowerCase();
    if (query) filterTableRows('docker-containers-list', query);
  } catch (err) {
    listEl.innerHTML = `<tr><td colspan="6" class="text-center" style="color:var(--danger)">Error: ${err.message}</td></tr>`;
  }
}

async function loadDockerImages() {
  const listEl = $('docker-images-list');
  try {
    const data = await api('api/docker/images');
    if (data.length === 0) {
      listEl.innerHTML = `<tr><td colspan="6" class="text-center text-muted">No se encontraron imágenes Docker.</td></tr>`;
      return;
    }
    listEl.innerHTML = data.map((img) => `
      <tr>
        <td class="mono">${img.ID.substring(0, 12)}</td>
        <td style="font-weight:600; color:#fff;">${img.Repository}</td>
        <td class="mono">${img.Tag}</td>
        <td>${img.Size}</td>
        <td class="mono" style="font-size:0.75rem;">${img.CreatedAt}</td>
        <td class="text-right"><button class="btn btn-danger btn-sm" onclick="removeDockerImage('${img.ID}')">🗑 Eliminar</button></td>
      </tr>`).join('');
  } catch (err) {
    listEl.innerHTML = `<tr><td colspan="6" class="text-center" style="color:var(--danger)">Error: ${err.message}</td></tr>`;
  }
}

async function loadDockerVolumes() {
  const listEl = $('docker-volumes-list');
  try {
    const data = await api('api/docker/volumes');
    if (data.length === 0) {
      listEl.innerHTML = `<tr><td colspan="3" class="text-center text-muted">No se encontraron volúmenes Docker.</td></tr>`;
      return;
    }
    listEl.innerHTML = data.map((v) => `
      <tr>
        <td class="mono" style="font-weight:500; color:#fff;" title="${v.Name}">${v.Name.substring(0, 50)}${v.Name.length > 50 ? '...' : ''}</td>
        <td class="mono">${v.Driver}</td>
        <td class="text-right"><button class="btn btn-danger btn-sm" onclick="removeDockerVolume('${v.Name}')">🗑 Eliminar</button></td>
      </tr>`).join('');
  } catch (err) {
    listEl.innerHTML = `<tr><td colspan="3" class="text-center" style="color:var(--danger)">Error: ${err.message}</td></tr>`;
  }
}

async function loadDockerNetworks() {
  const listEl = $('docker-networks-list');
  try {
    const data = await api('api/docker/networks');
    if (data.length === 0) {
      listEl.innerHTML = `<tr><td colspan="4" class="text-center text-muted">No se encontraron redes Docker.</td></tr>`;
      return;
    }
    listEl.innerHTML = data.map((n) => `
      <tr>
        <td class="mono">${n.ID.substring(0, 12)}</td>
        <td style="font-weight:600; color:#fff;">${n.Name}</td>
        <td class="mono">${n.Driver}</td>
        <td class="mono">${n.Scope}</td>
      </tr>`).join('');
  } catch (err) {
    listEl.innerHTML = `<tr><td colspan="4" class="text-center" style="color:var(--danger)">Error: ${err.message}</td></tr>`;
  }
}

window.runContainerAction = async function(containerId, action) {
  const verbs = { start: 'iniciar', stop: 'detener', restart: 'reiniciar', remove: 'eliminar' };
  if (action === 'remove') {
    const ok = await confirmModal('Eliminar contenedor', `¿Forzar la eliminación del contenedor ${containerId}?`);
    if (!ok) return;
  }
  showToast(`Ejecutando ${verbs[action]}...`, 'info');
  try {
    const res = await api(`api/docker/containers/${containerId}/${action}`, 'POST');
    if (res.exit_code === 0) {
      showToast(`Contenedor ${verbs[action]} exitosamente`, 'success');
      setTimeout(() => loadDockerContainers(), 1200);
    } else {
      showToast(`Error: ${res.stderr || res.stdout || 'Ver logs'}`, 'error');
    }
  } catch (err) {
    showToast(`Error: ${err.message}`, 'error');
  }
};

window.removeDockerImage = async function(imageId) {
  if (!await confirmModal('Eliminar imagen', `¿Forzar eliminación de la imagen ${imageId}?`)) return;
  showToast('Eliminando imagen...', 'info');
  try {
    const res = await api(`api/docker/images/${imageId}/remove`, 'POST');
    if (res.exit_code === 0) { showToast('Imagen eliminada', 'success'); setTimeout(() => loadDockerImages(), 1000); }
    else showToast(`Error: ${res.stderr || res.stdout}`, 'error');
  } catch (err) { showToast(`Error: ${err.message}`, 'error'); }
};

window.removeDockerVolume = async function(volName) {
  if (!await confirmModal('Eliminar volumen', `¿Eliminar el volumen "${volName}"?`)) return;
  showToast('Eliminando volumen...', 'info');
  try {
    const res = await api(`api/docker/volumes/${volName}/remove`, 'POST');
    if (res.exit_code === 0) { showToast('Volumen eliminado', 'success'); setTimeout(() => loadDockerVolumes(), 1000); }
    else showToast(`Error: ${res.stderr || res.stdout}`, 'error');
  } catch (err) { showToast(`Error: ${err.message}`, 'error'); }
};

// ─── Docker Logs Modal ───
window.openLogsModal = function(containerId, containerName) {
  currentLoggingContainerId = containerId;
  $('logs-modal-title').innerHTML = `📋 Logs: <span style="color:var(--accent);">${containerName}</span>`;
  $('logs-content').textContent = 'Cargando logs...';
  $('logs-modal').classList.remove('hidden');
  loadDockerLogs(containerId);
  if (logRefreshInterval) clearInterval(logRefreshInterval);
  logRefreshInterval = setInterval(() => loadDockerLogs(containerId), 3000);
};

async function loadDockerLogs(containerId) {
  const logBox = $('logs-content');
  try {
    const tail = $('logs-tail') ? $('logs-tail').value : 200;
    const res = await api(`api/docker/containers/${containerId}/logs?tail=${tail}`);
    logBox.textContent = res.logs || '--- Sin logs ---';
    logBox.scrollTop = logBox.scrollHeight;
  } catch (err) {
    logBox.textContent = `Error: ${err.message}`;
  }
}

function closeLogsModal() {
  $('logs-modal').classList.add('hidden');
  currentLoggingContainerId = null;
  if (logRefreshInterval) { clearInterval(logRefreshInterval); logRefreshInterval = null; }
}

// ══════════════════════════════════════════════════════
//  3. TAB: REDES & CONEXIONES
// ══════════════════════════════════════════════════════
async function refreshNetworkTab() {
  await Promise.all([loadNetworkInterfaces(), loadNetworkConnections()]);
}

async function loadNetworkInterfaces() {
  const container = $('network-interfaces-list');
  try {
    const data = await api('api/network/interfaces');
    if (data.error || !Array.isArray(data)) {
      container.innerHTML = `<p style="color:var(--danger)">Error: ${data.details || 'Respuesta inválida'}</p>`;
      return;
    }
    container.innerHTML = data.map((iface) => {
      const isUp = iface.flags.includes('UP');
      const badge = isUp ? makeBadge('UP', 'status-online') : makeBadge('DOWN', 'status-offline');
      const addresses = (iface.addr_info || []).map(a => `<span class="interface-ip-item">IP: ${a.local}/${a.prefixlen} (${a.family})</span>`).join('');
      return `
        <div class="interface-row">
          <div class="interface-top">
            <span class="interface-name">🔌 ${iface.ifname}</span>
            ${badge}
          </div>
          <div style="font-size:0.75rem; color:var(--text-muted); margin-top:2px;">MTU: ${iface.mtu} | Type: ${iface.link_type}</div>
          <div class="interface-ips">${addresses || '<span class="interface-ip-item" style="color:var(--text-muted)">Sin IP asignada</span>'}</div>
        </div>`;
    }).join('');
  } catch (err) {
    container.innerHTML = `<p style="color:var(--danger)">Error: ${err.message}</p>`;
  }
}

async function loadNetworkConnections() {
  const listEl = $('network-connections-list');
  const stateFilter = $('connection-filter-state').value;
  try {
    const data = await api('api/network/connections');
    if (data.length === 0) {
      listEl.innerHTML = `<tr><td colspan="7" class="text-center text-muted">No se encontraron sockets.</td></tr>`;
      return;
    }
    let filtered = data;
    if (stateFilter !== 'ALL') filtered = data.filter(c => c.state.toUpperCase() === stateFilter);
    listEl.innerHTML = filtered.map((c) => {
      let stClass = 'status-unknown';
      if (c.state === 'LISTEN') stClass = 'status-warning';
      if (c.state === 'ESTAB') stClass = 'status-online';
      return `
        <tr>
          <td><span style="font-weight:bold; color:var(--accent); font-size:0.75rem;">${c.protocol}</span></td>
          <td><span class="status-badge ${stClass}" style="padding:2px 8px; font-size:0.7rem;">${c.state}</span></td>
          <td class="mono">${c.local_ip || '*'}</td>
          <td class="mono" style="font-weight:600; color:#fff;">${c.local_port}</td>
          <td class="mono">${c.remote_ip || '*'}</td>
          <td class="mono">${c.remote_port || '*'}</td>
          <td class="mono" style="color:#a5b4fc; font-size:0.8rem;">${c.processes}</td>
        </tr>`;
    }).join('');
    const query = $('connection-search').value.toLowerCase();
    if (query) filterTableRows('network-connections-list', query);
  } catch (err) {
    listEl.innerHTML = `<tr><td colspan="7" class="text-center" style="color:var(--danger)">Error: ${err.message}</td></tr>`;
  }
}

async function handlePing() {
  const host = $('ping-host').value.trim();
  const term = $('ping-output');
  const submitBtn = $('ping-submit');
  if (!host) { showToast('Ingresa un host o IP', 'error'); return; }
  setButtonLoading(submitBtn, true);
  term.textContent = `$ ping -c 3 ${host}\nEnviando...`;
  try {
    const res = await api('api/network/ping', 'POST', { host });
    term.textContent = `$ ping -c 3 ${host}\n\n${res.stdout || ''}\n${res.stderr || ''}`;
    showToast(res.exit_code === 0 ? 'Ping exitoso' : 'Ping fallido', res.exit_code === 0 ? 'success' : 'error');
  } catch (err) {
    term.textContent += `\nError: ${err.message}`;
    showToast(`Error: ${err.message}`, 'error');
  } finally {
    setButtonLoading(submitBtn, false);
  }
}

// ══════════════════════════════════════════════════════
//  4. TAB: MONITOREO PRO
// ══════════════════════════════════════════════════════
async function refreshMonitoringTab() {
  await Promise.all([loadResourceMetrics(), loadProcesses()]);
}

async function loadResourceMetrics() {
  try {
    const [data, storageData] = await Promise.all([api('api/dashboard'), api('api/storage')]);
    const srv = data.server;

    const cpuPct = parseFloat((srv.cpu || '0%').replace('%', '')) || 0;
    $('monitor-cpu-val').textContent = `${cpuPct.toFixed(1)}%`;
    $('monitor-cpu-fill').style.width = `${cpuPct}%`;

    const ramStr = srv.memory || '';
    const ramMatch = ramStr.match(/^([^\s]+)\s*\(([^)]+)%\)/);
    if (ramMatch) {
      $('monitor-ram-val').textContent = ramMatch[1];
      const ramPct = parseFloat(ramMatch[2]) || 0;
      $('monitor-ram-pct').textContent = `${ramPct.toFixed(1)}% en uso`;
      $('monitor-ram-fill').style.width = `${ramPct}%`;
    }

    if (storageData.disk_usage) {
      const lines = storageData.disk_usage.trim().split('\n');
      let rootDiskPct = 0;
      for (let i = 1; i < lines.length; i++) {
        const parts = lines[i].trim().split(/\s+/);
        if (parts.length >= 7 && parts[6] === '/') {
          rootDiskPct = parseInt(parts[5], 10) || 0;
          break;
        }
      }
      $('monitor-disk-val').textContent = `${rootDiskPct}%`;
      const fillEl = $('monitor-disk-fill');
      fillEl.style.width = `${rootDiskPct}%`;
      fillEl.className = 'progress-fill' + (rootDiskPct >= 90 ? ' critical' : rootDiskPct >= 75 ? ' warn' : '');
    }
  } catch (err) {
    console.error('Error métricas:', err);
  }
}

async function loadProcesses(silent = false) {
  const listEl = $('process-list');
  if (!silent && listEl.children.length <= 1) {
    listEl.innerHTML = `<tr><td colspan="6" class="text-center text-muted">Cargando procesos...</td></tr>`;
  }
  try {
    const data = await api('api/monitoring/processes');
    if (data.length === 0) {
      listEl.innerHTML = `<tr><td colspan="6" class="text-center text-muted">No se recuperaron procesos.</td></tr>`;
      return;
    }
    listEl.innerHTML = data.map((p) => `
      <tr>
        <td class="mono">${p.pid}</td>
        <td style="font-weight:500;">${p.user}</td>
        <td class="mono" style="color:var(--warning); font-weight:600;">${p.cpu}%</td>
        <td class="mono" style="color:var(--accent); font-weight:600;">${p.mem}%</td>
        <td class="mono" style="font-size:0.8rem; color:#fff;" title="${p.command}">${p.command}</td>
        <td class="text-right">
          <button class="btn btn-danger btn-sm" onclick="killProcessTask('${p.pid}', '${p.command}')">💀 Kill</button>
        </td>
      </tr>`).join('');
    const query = $('process-search').value.toLowerCase();
    if (query) filterTableRows('process-list', query);
  } catch (err) {
    if (!silent) listEl.innerHTML = `<tr><td colspan="6" class="text-center" style="color:var(--danger)">Error: ${err.message}</td></tr>`;
  }
}

window.killProcessTask = async function(pid, commandName) {
  if (!await confirmModal('Finalizar Proceso', `¿Forzar detención (SIGKILL) del proceso PID ${pid} (${commandName})?`)) return;
  showToast(`Enviando SIGKILL a PID ${pid}...`, 'info');
  try {
    const res = await api(`api/monitoring/processes/kill/${pid}`, 'POST');
    if (res.exit_code === 0) { showToast(`Proceso ${pid} terminado`, 'success'); setTimeout(() => loadProcesses(), 1000); }
    else showToast(`Error: ${res.stderr || res.stdout || 'Sin permisos'}`, 'error');
  } catch (err) { showToast(`Error: ${err.message}`, 'error'); }
};

// ══════════════════════════════════════════════════════
//  5. TAB: GESTIÓN DE USUARIOS
// ══════════════════════════════════════════════════════
let systemUsersCache = [];

async function loadUsers() {
  const listEl = $('users-list');
  try {
    const data = await api('api/users');
    if (data.length === 0) {
      listEl.innerHTML = `<tr><td colspan="7" class="text-center text-muted">No hay usuarios registrados.</td></tr>`;
      return;
    }
    const currentUsername = localStorage.getItem('user_username');
    listEl.innerHTML = data.map(u => {
      const isMe = u.username === currentUsername;
      const activeBadge = u.active ? makeBadge('Activo', 'status-online') : makeBadge('Inactivo', 'status-offline');
      const roleBadge = u.role === 'superadmin'
        ? `<span style="color:#f59e0b; font-weight:700;">👑 superadmin</span>`
        : u.role === 'viewer'
        ? `<span style="color:var(--text-muted);">👁 viewer</span>`
        : `<span style="color:var(--accent);">🔧 admin</span>`;
      const lastLogin = u.last_login ? new Date(u.last_login + 'Z').toLocaleString('es-CR') : '—';
      const created = u.created_at ? new Date(u.created_at + 'Z').toLocaleDateString('es-CR') : '—';
      const editBtn = `<button class="btn btn-secondary btn-sm" onclick="editUser(${u.id}, '${u.username}', '${u.role}', ${u.active})">✏️ Editar</button>`;
      const deleteBtn = !isMe ? `<button class="btn btn-danger btn-sm" onclick="deleteUser(${u.id}, '${u.username}')">🗑</button>` : '';
      const toggleBtn = `<button class="btn btn-warning btn-sm" onclick="toggleUserActive(${u.id}, ${u.active})">${u.active ? '🔒' : '🔓'}</button>`;
      return `<tr ${isMe ? 'style="background:rgba(99,102,241,0.08);"' : ''}>
        <td class="mono">${u.id}</td>
        <td>
          <span style="font-weight:600;">${u.username}</span>
          ${isMe ? '<span style="color:var(--accent); font-size:0.7rem;"> (tú)</span>' : ''}
        </td>
        <td>${roleBadge}</td>
        <td>${activeBadge}</td>
        <td style="font-size:0.78rem; color:var(--text-muted);">${created}</td>
        <td style="font-size:0.78rem; color:var(--text-muted);">${lastLogin}</td>
        <td class="text-right"><div style="display:inline-flex; gap:5px;">${editBtn}${toggleBtn}${deleteBtn}</div></td>
      </tr>`;
    }).join('');
  } catch (err) {
    listEl.innerHTML = `<tr><td colspan="7" class="text-center" style="color:var(--danger)">Error: ${err.message}</td></tr>`;
  }
}

async function loadSystemUsersForModal() {
  const select = $('u-sysuser');
  try {
    if (systemUsersCache.length === 0) {
      systemUsersCache = await api('api/system-users');
    }
    const available = systemUsersCache.filter(u => !u.registered);
    if (available.length === 0) {
      select.innerHTML = '<option value="">Todos los usuarios del sistema ya están registrados</option>';
    } else {
      select.innerHTML = available.map(u =>
        `<option value="${u.username}">${u.username} (UID ${u.uid}) — ${u.home}</option>`
      ).join('');
    }
  } catch (err) {
    select.innerHTML = `<option value="">Error al cargar: ${err.message}</option>`;
  }
}

function openUserModal(userId) {
  editingUserId = userId;
  $('user-modal-title').textContent = userId ? '✏️ Editar Rol de Usuario' : '➕ Registrar Usuario del Sistema';
  $('user-modal-msg').textContent = '';
  $('u-role').value = 'admin';

  const userSelectField = $('u-sysuser').parentNode;

  if (userId) {
    // Edit mode: hide username selection
    if (userSelectField) userSelectField.style.display = 'none';
  } else {
    // New mode: show username selection
    if (userSelectField) userSelectField.style.display = '';
    systemUsersCache = [];
    loadSystemUsersForModal();
  }

  $('user-modal').classList.remove('hidden');
}

window.editUser = function(id, username, role, active) {
  editingUserId = id;
  $('user-modal-title').textContent = '✏️ Editar Rol de Usuario';
  const userSelectField = $('u-sysuser').parentNode;
  if (userSelectField) userSelectField.style.display = 'none';

  $('u-role').value = role;
  $('user-modal-msg').textContent = '';
  $('user-modal').classList.remove('hidden');
};

function closeUserModal() {
  $('user-modal').classList.add('hidden');
  editingUserId = null;
  const userSelectField = $('u-sysuser').parentNode;
  if (userSelectField) userSelectField.style.display = '';
}

async function saveUser() {
  const role = $('u-role').value;
  $('user-modal-msg').textContent = '';

  try {
    if (editingUserId) {
      // Only update role
      await api(`api/users/${editingUserId}`, 'PUT', { role });
      showToast('Usuario actualizado', 'success');
    } else {
      // Register system user
      const username = $('u-sysuser').value;
      if (!username) { $('user-modal-msg').textContent = 'Selecciona un usuario del sistema.'; return; }
      await api('api/users', 'POST', { username, role });
      showToast(`Usuario del sistema '${username}' registrado`, 'success');
    }
    closeUserModal();
    await loadUsers();
  } catch (err) {
    $('user-modal-msg').textContent = err.message;
  }
}

window.deleteUser = async function(id, username) {
  if (!await confirmModal('Eliminar usuario', `¿Eliminar definitivamente la cuenta de ${username}?`)) return;
  try {
    await api(`api/users/${id}`, 'DELETE');
    showToast(`Usuario ${username} eliminado`, 'success');
    await loadUsers();
  } catch (err) {
    showToast(`Error: ${err.message}`, 'error');
  }
};

window.toggleUserActive = async function(id, currentActive) {
  try {
    await api(`api/users/${id}`, 'PUT', { active: !currentActive });
    showToast(currentActive ? 'Usuario desactivado' : 'Usuario activado', 'success');
    await loadUsers();
  } catch (err) {
    showToast(`Error: ${err.message}`, 'error');
  }
};

// ══════════════════════════════════════════════════════
//  6. TAB: LOGS DE ACTIVIDAD
// ══════════════════════════════════════════════════════
async function loadActivityLogs() {
  const listEl = $('logs-list');
  try {
    const data = await api('api/logs?limit=200');
    if (data.length === 0) {
      listEl.innerHTML = `<tr><td colspan="5" class="text-center text-muted">No hay logs registrados.</td></tr>`;
      return;
    }

    const actionColors = {
      'LOGIN': '#4ade80', 'LOGIN_FAILED': '#f87171', 'LOGOUT': '#94a3b8',
      'SERVICE_START': '#34d399', 'SERVICE_STOP': '#f87171', 'SERVICE_RESTART': '#fbbf24',
      'DOCKER_START': '#34d399', 'DOCKER_STOP': '#f87171', 'DOCKER_RESTART': '#fbbf24',
      'DOCKER_REMOVE': '#f87171', 'DOCKER_IMAGE_REMOVE': '#f87171', 'DOCKER_VOLUME_REMOVE': '#f87171',
      'USER_CREATE': '#818cf8', 'USER_UPDATE': '#818cf8', 'USER_DELETE': '#f87171',
      'PROCESS_KILL': '#fb923c', 'SERVER_REBOOT': '#ef4444',
    };

    listEl.innerHTML = data.map(log => {
      const dt = log.created_at ? new Date(log.created_at + 'Z').toLocaleString('es-CR') : '—';
      const color = actionColors[log.action] || '#94a3b8';
      return `<tr>
        <td class="mono" style="font-size:0.78rem; color:var(--text-muted);">${dt}</td>
        <td style="font-weight:600;">${log.username}</td>
        <td><span style="color:${color}; font-weight:700; font-size:0.8rem;">${log.action}</span></td>
        <td style="font-size:0.78rem; color:var(--text-secondary);">${log.details || '—'}</td>
        <td class="mono" style="font-size:0.75rem; color:var(--text-muted);">${log.ip_address || '—'}</td>
      </tr>`;
    }).join('');

    const query = $('log-search').value.toLowerCase();
    if (query) filterTableRows('logs-list', query);
  } catch (err) {
    listEl.innerHTML = `<tr><td colspan="5" class="text-center" style="color:var(--danger)">Error: ${err.message}</td></tr>`;
  }
}

// ══════════════════════════════════════════════════════
//  SERVICES & GENERAL ACTIONS
// ══════════════════════════════════════════════════════
async function handleServiceAction(btn) {
  const service = btn.dataset.service;
  const action = btn.dataset.action;
  const verbs = { start: 'Iniciando', stop: 'Deteniendo', restart: 'Reiniciando' };
  showToast(`${verbs[action] || action} ${service}...`, 'info');
  setButtonLoading(btn, true);
  try {
    const result = await api(`api/service/${service}/${action}`, 'POST');
    const isOk = result.exit_code === 0;
    showToast(
      isOk ? `${service}: ${action} completado` : `${service}: ${action} fallido — ${result.stderr || result.stdout || 'Error'}`,
      isOk ? 'success' : 'error'
    );
    setTimeout(() => refreshActiveTab(), 2000);
  } catch (err) {
    showToast(`Error: ${err.message}`, 'error');
  } finally {
    setButtonLoading(btn, false);
  }
}

async function handleReboot() {
  if (!await confirmModal('Reiniciar Servidor', 'Se enviará orden de reinicio inmediato. ¿Confirmar?')) return;
  setButtonLoading(rebootButton, true);
  showToast('Enviando comando de reinicio...', 'info');
  try {
    await api('api/server/reboot', 'POST');
    showToast('Reinicio enviado. El servidor tardará ~2 minutos en volver.', 'success', 8000);
  } catch (err) {
    showToast(`Error: ${err.message}`, 'error');
  } finally {
    setButtonLoading(rebootButton, false);
  }
}

// ─── Helper Table Filter ───
function filterTableRows(tableBodyId, query) {
  const tbody = $(tableBodyId);
  if (!tbody) return;
  for (const row of tbody.getElementsByTagName('tr')) {
    if (row.cells.length <= 1) continue;
    let text = '';
    for (const cell of row.cells) text += cell.textContent.toLowerCase() + ' ';
    row.classList.toggle('hidden', !text.includes(query));
  }
}

// Boot
initialize();
