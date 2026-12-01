/* ======================================================
   Server Manager Pro — Frontend Controller
   ====================================================== */

let accessToken = null;
let refreshInterval = null;
let activeTab = 'tab-resumen';
let processInterval = null;
let logRefreshInterval = null;
let currentLoggingContainerId = null;
let editingUserId = null;
let cpuChart = null;
let ramChart = null;
let chartInterval = null;
// Deployment-specific values come from the backend (GET /api/services/config)
let SERVER_HOST = window.location.hostname;
let SERVICES_CONFIG = null;

// ─── HTML escaping (all server data must pass through this before innerHTML) ───
function escapeHtml(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
const esc = escapeHtml;
// Safe JS string literal for inline onclick="fn(...)" attributes
const jsArg = (value) => esc(JSON.stringify(String(value ?? '')));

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
  toast.innerHTML = `<span>${icons[type] || ''}</span><span>${esc(message)}</span>`;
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

// ─── Deployment config ───
async function loadServicesConfig() {
  try {
    SERVICES_CONFIG = await api('api/services/config');
    if (SERVICES_CONFIG.public_host) SERVER_HOST = SERVICES_CONFIG.public_host;
  } catch (e) {
    SERVICES_CONFIG = null;
  }
  // Links declared in index.html as <a data-service-port="7070">
  document.querySelectorAll('[data-service-port]').forEach(a => {
    a.href = `http://${SERVER_HOST}:${a.dataset.servicePort}`;
  });
  document.querySelectorAll('[data-config="videototem-path"]').forEach(el => {
    el.textContent = (SERVICES_CONFIG && SERVICES_CONFIG.videototem && SERVICES_CONFIG.videototem.compose_path) || '—';
  });
}

// ─── Bootstrapper ───
async function initialize() {
  try {
    $('login-button').addEventListener('click', handleLogin);
    $('password').addEventListener('keydown', (e) => { if (e.key === 'Enter') handleLogin(); });
    logoutButton.addEventListener('click', handleLogout);
    $('logout-button-header').addEventListener('click', handleLogout);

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
      await loadServicesConfig();
      await switchTab('tab-resumen');
      startAutoRefresh();
      initCharts();
      loadGitRepos();
      loadAllInlineSchedules();
      initUpdatesModule();
    } else {
      sidebar.classList.add('hidden');
    }

    toggleSidebarBtn.addEventListener('click', () => {
      sidebar.classList.toggle('collapsed');
      toggleSidebarBtn.title = sidebar.classList.contains('collapsed') ? 'Expandir menú' : 'Colapsar menú';
    });

    document.querySelectorAll('.nav-item').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.target));
    });

    refreshButton.addEventListener('click', () => refreshActiveTab());
    rebootButton.addEventListener('click', handleReboot);

    $('health-card-close').addEventListener('click', () => $('card-disk-health').classList.add('hidden'));
    document.addEventListener('click', (e) => {
      const btn = e.target.closest('.health-check-btn');
      if (btn) showDiskHealth(btn.dataset.device);
    });

    $('ping-submit').addEventListener('click', handlePing);
    $('ping-host').addEventListener('keydown', (e) => { if (e.key === 'Enter') handlePing(); });

    $('logs-modal-close').addEventListener('click', closeLogsModal);
    $('logs-refresh').addEventListener('click', () => loadDockerLogs(currentLoggingContainerId));
    $('logs-tail').addEventListener('change', () => {
      if (currentLoggingContainerId) loadDockerLogs(currentLoggingContainerId);
    });

    // Service credentials modal
    $('service-cred-modal-cancel').addEventListener('click', () => $('service-cred-modal').classList.add('hidden'));
    $('service-cred-modal-save').addEventListener('click', saveCredential);
    $('service-cred-modal').addEventListener('click', (e) => { if (e.target === $('service-cred-modal')) $('service-cred-modal').classList.add('hidden'); });

    // Users tab
    $('btn-new-user').addEventListener('click', () => openUserModal(null));
    $('user-modal-cancel').addEventListener('click', closeUserModal);
    $('user-modal-save').addEventListener('click', saveUser);
    $('user-modal').addEventListener('click', (e) => { if (e.target === $('user-modal')) closeUserModal(); });

    // Schedule modal
    $('schedule-modal-close').addEventListener('click', () => $('schedule-modal').classList.add('hidden'));
    $('schedule-modal-save').addEventListener('click', saveSchedule);
    $('schedule-modal').addEventListener('click', (e) => { if (e.target === $('schedule-modal')) $('schedule-modal').classList.add('hidden'); });

    // Logs tab
    $('btn-refresh-logs').addEventListener('click', loadActivityLogs);
    $('log-search').addEventListener('input', (e) => filterTableRows('logs-list', e.target.value.toLowerCase()));

    // Summary tab
    $('btn-print-summary').addEventListener('click', printSummary);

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
    await loadServicesConfig();
    await switchTab('tab-resumen');
    startAutoRefresh();
    initCharts();
    loadGitRepos();
    loadAllInlineSchedules();
    initUpdatesModule();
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
  if (chartInterval) clearInterval(chartInterval);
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
  await refreshActiveTab();
}

function getSubtitleForTab(tabId) {
  const map = {
    'tab-resumen': 'Información general de salud, rendimiento de hardware y diagnósticos del servidor',
    'tab-orthanc': 'Detalles técnicos de Docker, redes, volumen de almacenamiento y contraseñas de Orthanc',
    'tab-recetas': 'Detalles técnicos de Docker, redes, volumen de almacenamiento y contraseñas de Recetas',
    'tab-ekg': 'Detalles técnicos de Docker, redes, volumen de almacenamiento y contraseñas de Electrocardiogramas',
    'tab-videototem': 'Detalles de orquestación Compose, puertos y contraseñas internas de VideoTotem',
    'tab-usuarios': 'Gestión de cuentas de acceso al panel de control',
    'tab-logs': 'Historial de cambios y acciones realizadas en el sistema',
    'tab-resumen-descargable': 'Resumen imprimible de servicios, IPs y puertos de acceso',
    'tab-actualizaciones': 'Gestión de actualizaciones del sistema (APT), Docker y aplicaciones (Git)',
  };
  return map[tabId] || 'Supervisión y gestión del servidor';
}

// ─── Auto Refresh ───
function startAutoRefresh() {
  if (refreshInterval) clearInterval(refreshInterval);
  refreshInterval = setInterval(() => {
    refreshActiveTab(true);
  }, 30000);
}

async function refreshActiveTab(silent = false) {
  if (!silent) setButtonLoading(refreshButton, true);
  try {
    if (activeTab === 'tab-resumen') await refreshResumenTab();
    else if (activeTab === 'tab-orthanc') await refreshOrthancTab();
    else if (activeTab === 'tab-recetas') await refreshRecetasTab();
    else if (activeTab === 'tab-ekg') await refreshEkgTab();
    else if (activeTab === 'tab-videototem') await refreshVideoTotemTab();
    else if (activeTab === 'tab-usuarios') await loadUsers();
    else if (activeTab === 'tab-logs') await loadActivityLogs();
    else if (activeTab === 'tab-resumen-descargable') await refreshSummaryTab();
    else if (activeTab === 'tab-actualizaciones') await loadUpdates();
    const now = new Date().toLocaleTimeString('es-CR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    lastUpdate.textContent = `Actualizado: ${now}`;
  } catch (err) {
    if (err.message !== 'Sesión no autorizada') showToast(`Error al actualizar: ${err.message}`, 'error');
  } finally {
    if (!silent) setButtonLoading(refreshButton, false);
  }
}

// ══════════════════════════════════════════════════════
//  CHARTS & GIT
// ══════════════════════════════════════════════════════
function initCharts() {
  if (cpuChart) cpuChart.destroy();
  if (ramChart) ramChart.destroy();
  
  const commonOptions = {
    responsive: true,
    animation: false,
    scales: {
      x: { display: false },
      y: { min: 0, max: 100, ticks: { color: '#a0aabf' }, grid: { color: 'rgba(255,255,255,0.05)' } }
    },
    plugins: { legend: { display: false } }
  };
  
  const ctxCpu = document.getElementById('cpuChart').getContext('2d');
  cpuChart = new Chart(ctxCpu, {
    type: 'line',
    data: { labels: Array(20).fill(''), datasets: [{ data: Array(20).fill(0), borderColor: '#42a5f5', backgroundColor: 'rgba(66, 165, 245, 0.2)', fill: true, tension: 0.4 }] },
    options: commonOptions
  });
  
  const ctxRam = document.getElementById('ramChart').getContext('2d');
  ramChart = new Chart(ctxRam, {
    type: 'line',
    data: { labels: Array(20).fill(''), datasets: [{ data: Array(20).fill(0), borderColor: '#66bb6a', backgroundColor: 'rgba(102, 187, 106, 0.2)', fill: true, tension: 0.4 }] },
    options: commonOptions
  });

  if (chartInterval) clearInterval(chartInterval);
  chartInterval = setInterval(updateCharts, 3000);
  updateCharts();
}

async function updateCharts() {
  try {
    if (activeTab !== 'tab-resumen') return;
    const stats = await api('api/monitoring/stats');
    
    cpuChart.data.datasets[0].data.shift();
    cpuChart.data.datasets[0].data.push(stats.cpu_percent);
    cpuChart.update();
    
    ramChart.data.datasets[0].data.shift();
    ramChart.data.datasets[0].data.push(stats.ram_percent);
    ramChart.update();
  } catch (e) {
    console.error('Error updating charts', e);
  }
}

async function loadGitRepos() {
  const tbody = $('git-repos-list');
  try {
    const repos = await api('api/git/repos');
    if (repos.length === 0) {
      tbody.innerHTML = '<tr><td colspan="3" class="text-center text-muted">No se encontraron repositorios Git.</td></tr>';
      return;
    }
    tbody.innerHTML = repos.map(r => `
      <tr>
        <td style="font-weight:bold; color:#fff;">${esc(r.name)}</td>
        <td class="mono" style="font-size:0.8rem;">${esc(r.path)}</td>
        <td class="text-right">
          <button class="btn btn-secondary btn-sm" onclick="gitAction(${jsArg(r.name)}, 'pull', this)">⬇️ Pull</button>
          <button class="btn btn-primary btn-sm" onclick="gitAction(${jsArg(r.name)}, 'push', this)">⬆️ Push</button>
        </td>
      </tr>
    `).join('');
  } catch (e) {
    tbody.innerHTML = `<tr><td colspan="3" class="text-center" style="color:var(--danger)">Error: ${e.message}</td></tr>`;
  }
}

window.gitAction = async function(repoName, action, btn) {
  setButtonLoading(btn, true);
  try {
    const res = await api(`api/git/${repoName}/${action}`, 'POST');
    if (res.exit_code === 0) {
      showToast(`${action.toUpperCase()} exitoso en ${repoName}`, 'success');
      console.log(res.stdout);
    } else {
      showToast(`Error en ${action}: ${res.stderr || res.stdout}`, 'error');
    }
  } catch (e) {
    showToast(`Error al ejecutar ${action}: ${e.message}`, 'error');
  } finally {
    setButtonLoading(btn, false);
  }
};

// ══════════════════════════════════════════════════════
//  UPDATES MANAGER
// ══════════════════════════════════════════════════════

function initUpdatesModule() {
  const checkBtn = $('btn-os-check');
  const upgradeBtn = $('btn-os-upgrade');
  const cleanBtn = $('btn-os-clean');
  const dockerPullBtn = $('btn-docker-pull');
  const dockerRefreshBtn = $('btn-docker-refresh');

  if (checkBtn) checkBtn.addEventListener('click', () => runOsUpdate('check'));
  if (upgradeBtn) upgradeBtn.addEventListener('click', () => {
    if (!confirm('¿Estás seguro de actualizar el sistema (apt upgrade)? Esta acción puede tardar varios minutos.')) return;
    runOsUpdate('upgrade');
  });
  if (cleanBtn) cleanBtn.addEventListener('click', () => {
    if (!confirm('¿Ejecutar limpieza de paquetes (apt autoremove/autoclean)?')) return;
    runOsUpdate('clean');
  });
  if (dockerPullBtn) dockerPullBtn.addEventListener('click', () => {
    if (!confirm('¿Descargar imágenes nuevas y recrear contenedores de Docker?')) return;
    runDockerUpdate();
  });
  if (dockerRefreshBtn) dockerRefreshBtn.addEventListener('click', loadDockerImages);
}

async function loadUpdates() {
  await Promise.all([loadDockerImages(), loadUpdatesGitRepos()]);
}

async function loadDockerImages() {
  const tbody = $('docker-images-list');
  if (!tbody) return;
  try {
    const data = await api('api/updates/status');
    const images = data.docker_images || [];
    if (images.length === 0) {
      tbody.innerHTML = '<tr><td colspan="3" class="text-center text-muted">No hay imágenes Docker.</td></tr>';
      return;
    }
    tbody.innerHTML = images.map(im => `
      <tr>
        <td class="mono">${im.Repository || '-'}</td>
        <td class="mono">${im.Tag || '-'}</td>
        <td>${im.Size || '-'}</td>
      </tr>
    `).join('');
  } catch (e) {
    tbody.innerHTML = `<tr><td colspan="3" class="text-center" style="color:var(--danger)">Error: ${e.message}</td></tr>`;
  }
}

async function loadUpdatesGitRepos() {
  const tbody = $('updates-git-repos-list');
  if (!tbody) return;
  try {
    const data = await api('api/updates/status');
    const repos = data.git_repos || [];
    if (repos.length === 0) {
      tbody.innerHTML = '<tr><td colspan="3" class="text-center text-muted">No se encontraron repositorios Git.</td></tr>';
      return;
    }
    tbody.innerHTML = repos.map(r => `
      <tr>
        <td style="font-weight:bold; color:#fff;">${esc(r.name)}</td>
        <td class="mono" style="font-size:0.8rem;">${esc(r.path)}</td>
        <td class="text-right">
          <button class="btn btn-secondary btn-sm" onclick="gitAction(${jsArg(r.name)}, 'pull', this)">⬇️ Pull</button>
          <button class="btn btn-primary btn-sm" onclick="gitAction(${jsArg(r.name)}, 'push', this)">⬆️ Push</button>
        </td>
      </tr>
    `).join('');
  } catch (e) {
    tbody.innerHTML = `<tr><td colspan="3" class="text-center" style="color:var(--danger)">Error: ${e.message}</td></tr>`;
  }
}

async function runOsUpdate(action) {
  const btnMap = { check: 'btn-os-check', upgrade: 'btn-os-upgrade', clean: 'btn-os-clean' };
  const btn = $(btnMap[action]);
  const badge = $('os-badge');
  const out = $('os-output');
  const list = $('os-packages-list');
  if (btn) setButtonLoading(btn, true);
  if (badge) badge.textContent = '';
  if (out) out.textContent = 'Ejecutando, por favor espera...';
  try {
    const res = await api(`api/updates/os/${action}`, 'POST');
    if (out) out.textContent = (res.stdout || '') + (res.stderr ? '\n' + res.stderr : '');
    if (res.exit_code !== 0) {
      showToast(`Error en ${action}: código ${res.exit_code}`, 'error');
    } else {
      showToast(`${action} completado`, 'success');
    }
    if (action === 'check') {
      const pkgs = res.packages || [];
      if (badge) {
        badge.textContent = pkgs.length > 0 ? `${pkgs.length} pendientes` : 'Al día';
        badge.className = 'badge ' + (pkgs.length > 0 ? 'badge-warning' : 'badge-success');
      }
      if (list) {
        if (pkgs.length === 0) {
          list.innerHTML = '<tr><td class="text-center text-muted">El sistema está al día.</td></tr>';
        } else {
          list.innerHTML = pkgs.map(p => `<tr><td class="mono" style="font-size:0.82rem;">${esc(p)}</td></tr>`).join('');
        }
      }
    }
  } catch (e) {
    if (out) out.textContent = `Error: ${e.message}`;
    showToast(`Error en ${action}: ${e.message}`, 'error');
  } finally {
    if (btn) setButtonLoading(btn, false);
  }
}

async function runDockerUpdate() {
  const btn = $('btn-docker-pull');
  const out = $('docker-output');
  if (btn) setButtonLoading(btn, true);
  if (out) out.textContent = 'Descargando imágenes y recreando contenedores, por favor espera...';
  try {
    const res = await api('api/updates/docker/pull', 'POST');
    const lines = [];
    (res.results || []).forEach(r => {
      lines.push(`=== ${r.service} (${r.type}) ===`);
      if (r.error) { lines.push('ERROR: ' + r.error); return; }
      if (r.pull_stdout) lines.push(r.pull_stdout);
      if (r.pull_stderr) lines.push(r.pull_stderr);
      if (r.up_stdout) lines.push(r.up_stdout);
      if (r.up_stderr) lines.push(r.up_stderr);
      if (r.restart_stdout) lines.push(r.restart_stdout);
      if (r.restart_stderr) lines.push(r.restart_stderr);
    });
    if (out) out.textContent = lines.join('\n');
    showToast('Actualización Docker completada', 'success');
    await loadDockerImages();
  } catch (e) {
    if (out) out.textContent = `Error: ${e.message}`;
    showToast(`Error en Docker update: ${e.message}`, 'error');
  } finally {
    if (btn) setButtonLoading(btn, false);
  }
}

window.openScheduleModal = async function(containerName) {
  $('sched-container').value = containerName;
  $('schedule-modal-msg').textContent = '';
  $('schedule-modal').classList.remove('hidden');
  await loadSchedules();
};

function humanizeCron(cronStr) {
  const parts = cronStr.split(' ');
  if (parts.length !== 5) return cronStr;
  const min = parts[0].padStart(2, '0');
  const hour = parts[1].padStart(2, '0');
  const days = parts[4];
  let daysText = 'Todos los días';
  if (days === '1-5') daysText = 'Días laborables (Lun-Vie)';
  if (days === '6,0' || days === '6,7') daysText = 'Fines de semana (Sab-Dom)';
  return `A las ${hour}:${min} <br><small style="color:var(--text-muted)">${daysText}</small>`;
}

function loadAllInlineSchedules() {
  const containers = ['orthanc', 'recetas_app', 'ekg_manager', 'videototem'];
  containers.forEach(c => loadInlineSchedules(c));
}

async function loadInlineSchedules(containerName) {
  const el = $(`inline-schedules-${containerName}`);
  if (!el) return;
  try {
    const schedules = await api(`api/schedules/${containerName}`);
    if (schedules.length === 0) {
      el.innerHTML = '<span style="color:var(--text-muted)">Sin horarios programados.</span>';
      return;
    }
    el.innerHTML = '<ul style="margin: 0; padding-left: 20px; color: var(--text-main);">' + schedules.map(s => {
      const actionBadge = s.action === 'start' ? '<span style="color:#66bb6a">▶ Iniciar</span>' : '<span style="color:#ef5350">⏹ Detener</span>';
      return `<li style="margin-bottom:4px;">${actionBadge} - ${humanizeCron(s.cron_expression).replace('<br>', ' ')}</li>`;
    }).join('') + '</ul>';
  } catch (e) {
    el.innerHTML = `<span style="color:var(--danger)">Error: ${e.message}</span>`;
  }
}

async function loadSchedules() {
  const containerName = $('sched-container').value;
  const tbody = $('schedules-list');
  tbody.innerHTML = '<tr><td colspan="3" class="text-center text-muted">Cargando...</td></tr>';
  try {
    const schedules = await api(`api/schedules/${containerName}`);
    if (schedules.length === 0) {
      tbody.innerHTML = '<tr><td colspan="3" class="text-center text-muted">No hay horarios programados.</td></tr>';
      return;
    }
    tbody.innerHTML = schedules.map(s => {
      const actionBadge = s.action === 'start' ? '<span class="badge badge-ok">▶ Iniciar</span>' : '<span class="badge badge-critical">⏹ Detener</span>';
      return `
        <tr>
          <td>${actionBadge}</td>
          <td>${humanizeCron(s.cron_expression)}</td>
          <td class="text-right">
            <button class="btn btn-danger btn-sm" onclick="deleteSchedule(${Number(s.id)})">🗑️</button>
          </td>
        </tr>
      `;
    }).join('');
  } catch (e) {
    tbody.innerHTML = `<tr><td colspan="3" class="text-center" style="color:var(--danger)">Error: ${e.message}</td></tr>`;
  }
}

async function saveSchedule() {
  const containerName = $('sched-container').value;
  const action = $('sched-action').value;
  const time = $('sched-time').value;
  const days = $('sched-days').value;
  const msg = $('schedule-modal-msg');

  if (!time) {
    msg.textContent = 'Por favor selecciona la hora de ejecución.';
    return;
  }

  // Convert time "HH:MM" + days to cron expression: "MM HH * * DAYS"
  const [hour, minute] = time.split(':');
  const cronExpression = `${parseInt(minute)} ${parseInt(hour)} * * ${days}`;

  setButtonLoading($('schedule-modal-save'), true);
  msg.textContent = '';
  try {
    await api('api/schedules', 'POST', {
      container_name: containerName,
      action: action,
      cron_expression: cronExpression
    });
    showToast('Horario programado con éxito', 'success');
    $('sched-time').value = '';
    await loadSchedules();
    loadInlineSchedules(containerName);
  } catch (e) {
    msg.textContent = `Error: ${e.message}`;
  } finally {
    setButtonLoading($('schedule-modal-save'), false);
  }
}

window.deleteSchedule = async function(id) {
  if (!await confirmModal('Eliminar Horario', '¿Estás seguro de que deseas eliminar este horario programado?')) return;
  try {
    await api(`api/schedules/${id}`, 'DELETE');
    showToast('Horario eliminado', 'success');
    await loadSchedules();
    const containerName = $('sched-container').value;
    loadInlineSchedules(containerName);
  } catch (e) {
    showToast(`Error al eliminar: ${e.message}`, 'error');
  }
};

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
  $('srv-uptime').textContent = (srv.uptime || '').replace(/^.*up\s+/, 'up ').trim() || '—';

  // CPU
  const cpuPct = parseFloat((srv.cpu || '0%').replace('%', '')) || 0;
  if ($('monitor-cpu-val')) $('monitor-cpu-val').textContent = `${cpuPct.toFixed(1)}%`;
  if ($('monitor-cpu-fill')) $('monitor-cpu-fill').style.width = `${cpuPct}%`;

  // RAM
  const ramStr = srv.memory || '';
  const ramMatch = ramStr.match(/^([^\s]+)\s*\(([^)]+)%\)/);
  if (ramMatch) {
    if ($('monitor-ram-val')) $('monitor-ram-val').textContent = ramMatch[1];
    const ramPct = parseFloat(ramMatch[2]) || 0;
    if ($('monitor-ram-pct')) $('monitor-ram-pct').textContent = `${ramPct.toFixed(1)}% en uso`;
    if ($('monitor-ram-fill')) $('monitor-ram-fill').style.width = `${ramPct}%`;
  }

  // Disk root
  if (storage.disk_usage) {
    const lines = storage.disk_usage.trim().split('\n');
    let rootDiskPct = 0;
    for (let i = 1; i < lines.length; i++) {
      const parts = lines[i].trim().split(/\s+/);
      if (parts.length >= 7 && parts[6] === '/') {
        rootDiskPct = parseInt(parts[5], 10) || 0;
        break;
      }
    }
    if ($('monitor-disk-val')) $('monitor-disk-val').textContent = `${rootDiskPct}%`;
    const fillEl = $('monitor-disk-fill');
    if (fillEl) {
      fillEl.style.width = `${rootDiskPct}%`;
      fillEl.className = 'progress-fill' + (rootDiskPct >= 90 ? ' critical' : rootDiskPct >= 75 ? ' warn' : '');
    }
  }

  renderStorageDisks(storage, health);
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
//  2. TABS: SERVICIOS (ORTHANC, RECETAS, EKG, VIDEOTOTEM)
// ══════════════════════════════════════════════════════
async function refreshOrthancTab() {
  const [inspect] = await Promise.all([
    api('api/services/inspect/orthanc').catch(() => null),
    loadCredentials('orthanc')
  ]);
  const status = inspect ? inspect.status : 'inactive';
  $('orthanc-badge-tab').innerHTML = serviceStatusBadge(status);
  renderInspectInfo(inspect, 'inspect-orthanc');
}

async function refreshRecetasTab() {
  const [inspect] = await Promise.all([
    api('api/services/inspect/recetas_app').catch(() => null),
    loadCredentials('recetas')
  ]);
  const status = inspect ? inspect.status : 'inactive';
  $('recetas-badge-tab').innerHTML = serviceStatusBadge(status);
  renderInspectInfo(inspect, 'inspect-recetas');
}

async function refreshEkgTab() {
  const [inspect] = await Promise.all([
    api('api/services/inspect/ekg_manager').catch(() => null),
    loadCredentials('ekg')
  ]);
  const status = inspect ? inspect.status : 'inactive';
  $('ekg-badge-tab').innerHTML = serviceStatusBadge(status);
  renderInspectInfo(inspect, 'inspect-ekg');
}

async function refreshVideoTotemTab() {
  const [status] = await Promise.all([
    api('api/dashboard'),
    loadCredentials('videototem')
  ]);

  const allServices = status.videoTotem.all_services || [];
  const runningServices = status.videoTotem.running_services || [];
  const totalContainers = allServices.length;
  const runningCount = runningServices.length;

  const badgeEl = $('videototem-badge-tab');
  const detailEl = $('videototem-detail-tab');

  if (totalContainers === 0) {
    badgeEl.innerHTML = makeBadge('No disponible', 'status-unknown');
    detailEl.textContent = status.videoTotem.error || 'No se pudo leer el estado de compose';
    $('videototem-compose-containers').innerHTML = '<tr><td colspan="3" class="text-center text-muted">Stack no desplegado o no encontrado.</td></tr>';
  } else if (runningCount === 0) {
    badgeEl.innerHTML = makeBadge('Detenido', 'status-offline');
    detailEl.textContent = `0 / ${totalContainers} contenedores activos`;
    renderVideoTotemComposeTable(allServices);
  } else if (runningCount === totalContainers) {
    badgeEl.innerHTML = makeBadge(`Activo (${runningCount})`, 'status-online');
    detailEl.textContent = `${runningCount} / ${totalContainers} contenedores corriendo`;
    renderVideoTotemComposeTable(allServices);
  } else {
    badgeEl.innerHTML = makeBadge(`Parcial (${runningCount}/${totalContainers})`, 'status-warning');
    detailEl.textContent = `${runningCount} / ${totalContainers} contenedores activos`;
    renderVideoTotemComposeTable(allServices);
  }
}

function renderVideoTotemComposeTable(services) {
  const bodyEl = $('videototem-compose-containers');
  bodyEl.innerHTML = services.map(s => {
    const isUp = /up/i.test(s.status);
    const badge = isUp ? makeBadge('running', 'status-online') : makeBadge('stopped', 'status-offline');
    const shortName = s.name.replace('multitotemvideo-', '').replace(/-1$/, '');
    const actionBtn = isUp
      ? `<button class="btn btn-danger btn-sm" onclick="runContainerActionDirect(${jsArg(s.name)}, 'stop')">⏹</button>`
      : `<button class="btn btn-success btn-sm" onclick="runContainerActionDirect(${jsArg(s.name)}, 'start')">▶</button>`;
    const logsBtn = `<button class="btn btn-secondary btn-sm" onclick="openLogsModal(${jsArg(s.name)}, ${jsArg(shortName)})">📋 Logs</button>`;
    return `<tr>
      <td class="mono" style="font-size:0.78rem; font-weight:600; color:#fff;">${shortName}</td>
      <td>${badge} <span style="font-size:0.72rem; color:var(--text-muted);">${s.status}</span></td>
      <td><div style="display:inline-flex; gap:5px;">${actionBtn}${logsBtn}</div></td>
    </tr>`;
  }).join('');
}

window.runContainerActionDirect = async function(containerName, action) {
  const verbs = { start: 'iniciar', stop: 'detener', restart: 'reiniciar' };
  showToast(`Ejecutando ${verbs[action]}...`, 'info');
  try {
    const res = await api(`api/docker/containers/${containerName}/${action}`, 'POST');
    if (res.exit_code === 0) {
      showToast(`Servicio ${verbs[action]} completado`, 'success');
      setTimeout(() => refreshActiveTab(), 1500);
    } else {
      showToast(`Error: ${res.stderr || res.stdout || 'Fallo'}`, 'error');
    }
  } catch (err) {
    showToast(`Error: ${err.message}`, 'error');
  }
};

window.handleServiceActionDirect = async function(service, action) {
  const verbs = { start: 'Iniciando', stop: 'Deteniendo', restart: 'Reiniciando' };
  showToast(`${verbs[action]} ${service}...`, 'info');
  try {
    const result = await api(`api/service/${service}/${action}`, 'POST');
    const isOk = result.exit_code === 0;
    showToast(
      isOk ? `${service}: ${action} completado` : `${service}: ${action} fallido`,
      isOk ? 'success' : 'error'
    );
    setTimeout(() => refreshActiveTab(), 2000);
  } catch (err) {
    showToast(`Error: ${err.message}`, 'error');
  }
};

function renderInspectInfo(inspect, elementId) {
  const container = $(elementId).querySelector('.inspect-container-info');
  if (!inspect) {
    container.innerHTML = `<p class="text-muted" style="text-align:center;padding:20px;">⚠️ Contenedor no encontrado o detenido.</p>`;
    return;
  }
  const portsHtml = inspect.ports.map(p => {
    let hostBindings = p.host_bindings.length > 0 ? p.host_bindings.join(', ') : 'Ninguno';
    hostBindings = hostBindings.replace(/0\.0\.0\.0/g, SERVER_HOST).replace(/::/g, SERVER_HOST);
    return `<tr><td>${p.container_port}</td><td>➜</td><td><strong>${hostBindings}</strong></td></tr>`;
  }).join('');
  const networksHtml = Object.entries(inspect.networks).map(([name, net]) => {
    return `<tr><td>Red: <strong>${name}</strong></td><td>IP: <strong>${net.ip_address || '—'}</strong></td><td>Gateway: ${net.gateway || '—'}</td></tr>`;
  }).join('');
  const mountsHtml = inspect.mounts.map(m => {
    const typeIcon = m.destination.includes('config') ? '⚙️' : '📁';
    const shortSource = m.source.substring(0, 45) + (m.source.length > 45 ? '…' : '');
    const rwBadge = m.rw ? '<span class="badge badge-ok" style="font-size:0.7rem;padding:1px 6px;">Lectura/Escritura</span>' : '<span class="badge badge-warn" style="font-size:0.7rem;padding:1px 6px;">Solo Lectura</span>';
    return `
      <div style="padding: 8px 12px; background: rgba(255,255,255,0.02); border: 1px solid var(--border); border-radius: 6px; margin-bottom: 8px; font-size: 0.8rem;">
        <div style="font-weight: 600; color: #fff;">${typeIcon} ${m.destination}</div>
        <div class="mono" style="color: var(--text-muted); font-size: 0.74rem; margin-top: 2px;" title="${m.source}">Host: ${shortSource}</div>
        <div style="margin-top: 4px;">${rwBadge}</div>
      </div>`;
  }).join('') || '<p class="text-muted">Sin volumenes montados.</p>';
  container.innerHTML = `
    <div style="display: grid; grid-template-columns: 1fr; gap: 14px;">
      <div>
        <div style="font-size: 0.74rem; color: var(--text-muted); margin-bottom: 2px;">Imagen Docker</div>
        <div class="mono" style="color: #fff; font-size: 0.8rem; background: rgba(0,0,0,0.2); padding: 4px 8px; border-radius: 4px; display: inline-block; word-break: break-all;">${inspect.image}</div>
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

// ══════════════════════════════════════════════════════
//  CREDENCIALES DE SERVICIOS (CRUD)
// ══════════════════════════════════════════════════════
async function loadCredentials(service) {
  const tbody = $(`creds-list-${service}`);
  if (!tbody) return;
  try {
    const creds = await api(`api/service-credentials/${service}`);
    if (creds.length === 0) {
      tbody.innerHTML = `<tr><td colspan="5" class="text-center text-muted">No hay credenciales guardadas para este servicio.</td></tr>`;
      return;
    }
    creds.forEach(c => { credentialCache[c.id] = c; });
    tbody.innerHTML = creds.map(c => {
      const notes = esc(c.notes ? c.notes : '—');
      return `
        <tr>
          <td style="font-weight:600; color:#fff;">${esc(c.label)}</td>
          <td class="mono">${esc(c.username)}</td>
          <td>
            <div style="display: flex; align-items: center; gap: 8px;">
              <input type="password" value="${esc(c.password)}" class="mono password-field" readonly style="background:transparent; border:none; color:var(--text-main); font-family:monospace; font-size:0.85rem; width:120px;" />
              <button class="btn btn-ghost btn-sm toggle-password-btn" onclick="togglePasswordVisibility(this)">👁️</button>
            </div>
          </td>
          <td style="font-size: 0.78rem; color:var(--text-muted); max-width: 200px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;" title="${notes}">${notes}</td>
          <td class="text-right">
            <div style="display:inline-flex; gap:5px;">
              <button class="btn btn-secondary btn-sm" onclick="editCredential(${Number(c.id)})">✏️</button>
              <button class="btn btn-danger btn-sm" onclick="deleteCredential(${Number(c.id)}, ${jsArg(c.service)})">🗑</button>
            </div>
          </td>
        </tr>`;
    }).join('');
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="5" class="text-center" style="color:var(--danger)">Error: ${err.message}</td></tr>`;
  }
}

window.togglePasswordVisibility = function(btn) {
  const container = btn.closest('div');
  const input = container.querySelector('.password-field');
  if (input.type === 'password') {
    input.type = 'text';
    btn.textContent = '🔒';
  } else {
    input.type = 'password';
    btn.textContent = '👁️';
  }
};

window.openCredModal = function(service, credId) {
  $('c-id').value = credId || '';
  $('c-service').value = service;
  $('c-label').value = '';
  $('c-username').value = '';
  $('c-password').value = '';
  $('c-notes').value = '';
  $('service-cred-modal-title').textContent = credId ? '✏️ Editar Credencial' : '➕ Agregar Credencial';
  $('service-cred-modal-msg').textContent = '';
  $('service-cred-modal').classList.remove('hidden');
};

const credentialCache = {};

window.editCredential = function(id) {
  const c = credentialCache[id];
  if (!c) return;
  $('c-id').value = c.id;
  $('c-service').value = c.service;
  $('c-label').value = c.label;
  $('c-username').value = c.username;
  $('c-password').value = c.password;
  $('c-notes').value = c.notes || '';
  $('service-cred-modal-title').textContent = '✏️ Editar Credencial';
  $('service-cred-modal-msg').textContent = '';
  $('service-cred-modal').classList.remove('hidden');
};

async function saveCredential() {
  const id = $('c-id').value;
  const service = $('c-service').value;
  const label = $('c-label').value.trim();
  const username = $('c-username').value.trim();
  const password = $('c-password').value.trim();
  const notes = $('c-notes').value.trim();
  if (!label || !username || !password) {
    $('service-cred-modal-msg').textContent = 'Por favor completa los campos obligatorios.';
    return;
  }
  try {
    if (id) {
      await api(`api/service-credentials/${id}`, 'PUT', { label, username, password, notes });
      showToast('Credencial actualizada', 'success');
    } else {
      await api('api/service-credentials', 'POST', { service, label, username, password, notes });
      showToast('Credencial agregada', 'success');
    }
    $('service-cred-modal').classList.add('hidden');
    await loadCredentials(service);
  } catch (err) {
    $('service-cred-modal-msg').textContent = err.message;
  }
}

window.deleteCredential = async function(id, service) {
  if (!await confirmModal('Eliminar credencial', '¿Estás seguro de eliminar esta credencial?')) return;
  try {
    await api(`api/service-credentials/${id}`, 'DELETE');
    showToast('Credencial eliminada', 'success');
    await loadCredentials(service);
  } catch (err) {
    showToast(`Error: ${err.message}`, 'error');
  }
};

// ══════════════════════════════════════════════════════
//  DOCKER: CONTAINER ACTIONS & LOGS
// ══════════════════════════════════════════════════════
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
      setTimeout(() => refreshActiveTab(), 1200);
    } else {
      showToast(`Error: ${res.stderr || res.stdout || 'Ver logs'}`, 'error');
    }
  } catch (err) {
    showToast(`Error: ${err.message}`, 'error');
  }
};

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

// ─── Ping Diagnostics ───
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
//  RESUMEN DESCARGABLE
// ══════════════════════════════════════════════════════
async function refreshSummaryTab() {
  const el = $('summary-content');
  el.innerHTML = '<p class="text-muted" style="text-align:center;padding:20px;">⏳ Cargando resumen completo del servidor...</p>';

  try {
    const [dashboard, storage, interfaces, svcUsers, orthancCreds, recetasCreds, ekgCreds, vtCreds, orthancInspect, recetasInspect, ekgInspect] = await Promise.all([
      api('api/dashboard').catch(() => null),
      api('api/storage').catch(() => ({})),
      api('api/network/interfaces').catch(() => []),
      api('api/services/users').catch(() => []),
      api('api/service-credentials/orthanc').catch(() => []),
      api('api/service-credentials/recetas').catch(() => []),
      api('api/service-credentials/ekg').catch(() => []),
      api('api/service-credentials/videototem').catch(() => []),
      api('api/services/inspect/orthanc').catch(() => null),
      api('api/services/inspect/recetas_app').catch(() => null),
      api('api/services/inspect/ekg_manager').catch(() => null),
    ]);

    const srv = dashboard ? dashboard.server : {};
    const hostname = srv.hostname ? srv.hostname.trim() : 'N/A';
    const cpu = srv.cpu || 'N/A';
    const memory = srv.memory || 'N/A';
    const uptime = (srv.uptime || '').replace(/^.*up\s+/, 'up ').trim() || 'N/A';

    let diskRoot = 'N/A';
    if (storage.disk_usage) {
      const lines = storage.disk_usage.trim().split('\n');
      for (let i = 1; i < lines.length; i++) {
        const parts = lines[i].trim().split(/\s+/);
        if (parts.length >= 7 && parts[6] === '/') {
          diskRoot = `${parts[4]} libre / ${parts[2]} total (${parts[5]} usado)`;
          break;
        }
      }
    }

    let eno1 = null, eno2 = null;
    if (Array.isArray(interfaces)) {
      interfaces.forEach(iface => {
        if (iface.ifname === 'eno1') eno1 = iface;
        if (iface.ifname === 'eno2') eno2 = iface;
      });
    }

    function getIps(iface) {
      if (!iface || !iface.addr_info) return 'Sin IP';
      return iface.addr_info.map(a => `${a.local}/${a.prefixlen}`).join(', ') || 'Sin IP';
    }

    function renderCreds(creds) {
      if (!creds || creds.length === 0) return '<span style="color:var(--text-muted);">—</span>';
      return creds.map(c => `<div style="margin-bottom:2px;"><strong>${esc(c.label)}:</strong> <code>${esc(c.username)}</code> / <code>${esc(c.password)}</code></div>`).join('');
    }

    function renderSvcUsers(users, service) {
      const filtered = users.filter(u => u.service === service);
      if (filtered.length === 0) return '<span style="color:var(--text-muted);">Sin usuarios registrados</span>';
      return filtered.map(u => `<code>${esc(u.username)}</code>`).join(', ');
    }

    function renderVolumes(inspect) {
      if (!inspect || !inspect.mounts || inspect.mounts.length === 0) return '<span style="color:var(--text-muted);">Sin volúmenes</span>';
      return inspect.mounts.map(m => {
        const short = m.source.length > 40 ? m.source.substring(0, 37) + '...' : m.source;
        const rw = m.rw ? 'RW' : 'RO';
        return `<div style="margin-bottom:2px; font-size:0.8rem;"><code title="${m.source}">${short}</code> → <code>${m.destination}</code> <span style="color:var(--text-muted);">[${rw}]</span></div>`;
      }).join('');
    }

    const now = new Date().toLocaleString('es-CR');

    el.innerHTML = `
      <style>
        .summary-section { margin-top:24px; }
        .summary-section-title { font-size:0.95rem; font-weight:700; color:#fff; margin-bottom:10px; padding-bottom:6px; border-bottom:2px solid var(--accent); display:inline-block; }
        .summary-grid { display:grid; grid-template-columns:1fr 1fr; gap:16px; }
        .summary-card { padding:14px; background:rgba(255,255,255,0.02); border:1px solid var(--border); border-radius:8px; }
        .summary-card-title { font-weight:700; font-size:0.85rem; margin-bottom:8px; color:#fff; }
        .summary-label { font-size:0.75rem; color:var(--text-muted); margin-bottom:2px; }
        .summary-value { font-size:0.85rem; color:var(--text-main); }
        @media (max-width:768px) { .summary-grid { grid-template-columns:1fr; } }
      </style>

      <div style="margin-bottom:20px; padding:16px; background:rgba(99,102,241,0.06); border:1px solid rgba(99,102,241,0.2); border-radius:10px;">
        <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px;">
          <div>
            <div style="font-size:1.1rem; font-weight:700; color:#fff;">🖥️ Servidor: ${hostname}</div>
            <div style="font-size:0.8rem; color:var(--text-muted); margin-top:4px;">Generado: ${now}</div>
          </div>
          <div style="font-size:0.78rem; color:var(--text-muted); text-align:right;">
            Uptime: <span style="color:var(--text-main);">${uptime}</span>
          </div>
        </div>
      </div>

      <div class="summary-section">
        <div class="summary-section-title">📊 Estado Actual del Servidor</div>
        <div class="summary-grid">
          <div class="summary-card">
            <div class="summary-card-title">💻 CPU</div>
            <div style="font-size:1.5rem; font-weight:700; color:var(--accent);">${cpu}</div>
          </div>
          <div class="summary-card">
            <div class="summary-card-title">🧠 Memoria RAM</div>
            <div style="font-size:1.5rem; font-weight:700; color:var(--accent);">${memory}</div>
          </div>
          <div class="summary-card" style="grid-column:1/-1;">
            <div class="summary-card-title">💾 Disco (RAÍZ /)</div>
            <div style="font-size:0.95rem; font-weight:600; color:var(--text-main);">${diskRoot}</div>
          </div>
        </div>
      </div>

      <div class="summary-section">
        <div class="summary-section-title">🌐 Interfaces de Red</div>
        <div class="summary-grid">
          <div class="summary-card">
            <div class="summary-card-title">🔌 ENO1 (Principal)</div>
            <div class="summary-label">Direcciones IP:</div>
            <div class="summary-value mono" style="font-size:0.85rem; font-weight:600; color:var(--accent);">${getIps(eno1)}</div>
            <div class="summary-label" style="margin-top:6px;">MTU: ${eno1 ? eno1.mtu : 'N/A'} | Estado: ${eno1 && eno1.flags && eno1.flags.includes('UP') ? '✅ UP' : '❌ DOWN'}</div>
          </div>
          <div class="summary-card">
            <div class="summary-card-title">🔌 ENO2 (Secundaria)</div>
            <div class="summary-label">Direcciones IP:</div>
            <div class="summary-value mono" style="font-size:0.85rem; font-weight:600; color:var(--accent);">${getIps(eno2)}</div>
            <div class="summary-label" style="margin-top:6px;">MTU: ${eno2 ? eno2.mtu : 'N/A'} | Estado: ${eno2 && eno2.flags && eno2.flags.includes('UP') ? '✅ UP' : '❌ DOWN'}</div>
          </div>
        </div>
      </div>

      <div class="summary-section">
        <div class="summary-section-title">🔗 Servicios — IPs y Puertos</div>
        <div class="table-responsive">
          <table class="table-premium">
            <thead>
              <tr><th>Servicio</th><th>Red Interna</th><th>Red Externa</th><th>Estado</th></tr>
            </thead>
            <tbody>
              <tr>
                <td style="font-weight:600;">🩺 Orthanc DICOM</td>
                <td class="mono" style="color:var(--accent); font-weight:600;">${esc(SERVER_HOST)}:8042</td>
                <td class="mono" style="color:#4ade80; font-weight:600;">${esc(SERVER_HOST)}:8042</td>
                <td>${serviceStatusBadge(orthancInspect ? orthancInspect.status : 'inactive')}</td>
              </tr>
              <tr>
                <td style="font-weight:600;">🍽️ Recetas App</td>
                <td class="mono" style="color:var(--accent); font-weight:600;">${esc(SERVER_HOST)}:4001</td>
                <td class="mono" style="color:#4ade80; font-weight:600;">${esc(SERVER_HOST)}:4001</td>
                <td>${serviceStatusBadge(recetasInspect ? recetasInspect.status : 'inactive')}</td>
              </tr>
              <tr>
                <td style="font-weight:600;">💓 Electrocardiogramas</td>
                <td class="mono" style="color:var(--accent); font-weight:600;">${esc(SERVER_HOST)}:4000</td>
                <td class="mono" style="color:#4ade80; font-weight:600;">${esc(SERVER_HOST)}:2525</td>
                <td>${serviceStatusBadge(ekgInspect ? ekgInspect.status : 'inactive')}</td>
              </tr>
              <tr>
                <td style="font-weight:600;">📺 VideoTotem</td>
                <td class="mono" style="color:var(--accent); font-weight:600;">${esc(SERVER_HOST)}:7070</td>
                <td class="mono" style="color:#4ade80; font-weight:600;">${esc(SERVER_HOST)}:7070</td>
                <td>${serviceStatusBadge(dashboard && dashboard.videoTotem && dashboard.videoTotem.running_services ? (dashboard.videoTotem.running_services.length > 0 ? 'active' : 'inactive') : 'unknown')}</td>
              </tr>
              <tr>
                <td style="font-weight:600;">🔐 Server Manager</td>
                <td class="mono" style="color:var(--accent); font-weight:600;">${esc(SERVER_HOST)}:8082</td>
                <td class="mono" style="color:#4ade80; font-weight:600;">${esc(SERVER_HOST)}:8082</td>
                <td>${makeBadge('Activo', 'status-online')}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <div class="summary-section">
        <div class="summary-section-title">💾 Volúmenes de Almacenamiento</div>
        <div class="summary-grid">
          <div class="summary-card">
            <div class="summary-card-title">🩺 Orthanc</div>
            ${renderVolumes(orthancInspect)}
          </div>
          <div class="summary-card">
            <div class="summary-card-title">🍽️ Recetas</div>
            ${renderVolumes(recetasInspect)}
          </div>
          <div class="summary-card">
            <div class="summary-card-title">💓 Electrocardiogramas</div>
            ${renderVolumes(ekgInspect)}
          </div>
          <div class="summary-card">
            <div class="summary-card-title">📺 VideoTotem</div>
            <div style="font-size:0.8rem; margin-bottom:2px;"><code>${esc((SERVICES_CONFIG && SERVICES_CONFIG.videototem && SERVICES_CONFIG.videototem.compose_path) || '—')}</code></div>
            <div style="font-size:0.8rem; margin-bottom:2px;">Volumen DB: <code>db_data</code> (PostgreSQL)</div>
            <div style="font-size:0.8rem;">Volumen Storage: <code>storage_data</code> (Supabase)</div>
          </div>
        </div>
      </div>

      <div class="summary-section">
        <div class="summary-section-title">👤 Usuarios y Credenciales de Servicios</div>
        <div class="summary-grid">
          <div class="summary-card">
            <div class="summary-card-title">🩺 Orthanc</div>
            <div class="summary-label">Credenciales de acceso:</div>
            <div class="summary-value" style="font-size:0.82rem;">${renderCreds(orthancCreds)}</div>
          </div>
          <div class="summary-card">
            <div class="summary-card-title">🍽️ Recetas</div>
            <div class="summary-label">Usuarios de aplicación:</div>
            <div class="summary-value" style="font-size:0.82rem;">${renderSvcUsers(svcUsers, 'recetas')}</div>
            <div class="summary-label" style="margin-top:6px;">Credenciales:</div>
            <div class="summary-value" style="font-size:0.82rem;">${renderCreds(recetasCreds)}</div>
          </div>
          <div class="summary-card">
            <div class="summary-card-title">💓 Electrocardiogramas</div>
            <div class="summary-label">Usuarios de aplicación:</div>
            <div class="summary-value" style="font-size:0.82rem;">${renderSvcUsers(svcUsers, 'ekg')}</div>
            <div class="summary-label" style="margin-top:6px;">Credenciales:</div>
            <div class="summary-value" style="font-size:0.82rem;">${renderCreds(ekgCreds)}</div>
          </div>
          <div class="summary-card">
            <div class="summary-card-title">📺 VideoTotem</div>
            <div class="summary-label">Credenciales internas:</div>
            <div class="summary-value" style="font-size:0.82rem;">${renderCreds(vtCreds)}</div>
          </div>
        </div>
      </div>

      <div style="margin-top:24px; padding:14px; background:rgba(255,255,255,0.02); border:1px solid var(--border); border-radius:8px;">
        <div style="font-weight:600; margin-bottom:8px; color:#fff;">📌 Notas de acceso</div>
        <ul style="font-size:0.82rem; color:var(--text-muted); padding-left:20px; line-height:1.8;">
          <li><strong>Red interna:</strong> Accesible desde la red local del servidor</li>
          <li><strong>Red externa:</strong> Accesible desde fuera de la red local</li>
          <li><strong>ECG:</strong> Puerto interno <code>4000</code>, acceso externo por <code>2525</code></li>
          <li><strong>Server Manager:</strong> <code>${esc(window.location.origin)}</code></li>
          <li><strong>Panel de administración:</strong> usuario del sistema Linux, misma contraseña</li>
        </ul>
      </div>
    `;
  } catch (err) {
    el.innerHTML = `<p class="text-muted" style="color:var(--danger);">Error al cargar resumen: ${err.message}</p>`;
  }
}

window.printSummary = function() {
  const content = $('summary-content').innerHTML;
  const win = window.open('', '_blank', 'width=900,height=700');
  win.document.write(`
    <!DOCTYPE html>
    <html lang="es">
    <head>
      <meta charset="UTF-8"/>
      <title>Resumen de Servicios — Server Manager</title>
      <style>
        * { margin:0; padding:0; box-sizing:border-box; }
        body { font-family: 'Segoe UI', system-ui, -apple-system, sans-serif; padding:30px; color:#1a1a2e; background:#fff; font-size:0.85rem; }
        h1 { font-size:1.3rem; margin-bottom:4px; color:#1a1a2e; }
        .subtitle { font-size:0.8rem; color:#666; margin-bottom:20px; }
        table { width:100%; border-collapse:collapse; margin-top:8px; }
        th { background:#f1f5f9; padding:8px 10px; text-align:left; font-size:0.75rem; text-transform:uppercase; letter-spacing:0.5px; color:#475569; border-bottom:2px solid #e2e8f0; }
        td { padding:8px 10px; border-bottom:1px solid #e2e8f0; font-size:0.82rem; }
        code { background:#f1f5f9; padding:1px 4px; border-radius:3px; font-size:0.78rem; color:#334155; }
        .summary-section { margin-top:18px; page-break-inside:avoid; }
        .summary-section-title { font-size:0.9rem; font-weight:700; color:#1a1a2e; margin-bottom:8px; padding-bottom:4px; border-bottom:2px solid #6366f1; display:inline-block; }
        .summary-grid { display:grid; grid-template-columns:1fr 1fr; gap:12px; }
        .summary-card { padding:10px 12px; background:#f8fafc; border:1px solid #e2e8f0; border-radius:6px; }
        .summary-card-title { font-weight:700; font-size:0.82rem; margin-bottom:6px; color:#1e293b; }
        .summary-label { font-size:0.72rem; color:#64748b; margin-bottom:1px; }
        .summary-value { font-size:0.82rem; color:#1e293b; }
        .badge-online { color:#16a34a; font-weight:700; }
        .badge-offline { color:#dc2626; font-weight:700; }
        .notes { margin-top:16px; padding:10px 12px; background:#f8fafc; border:1px solid #e2e8f0; border-radius:6px; font-size:0.78rem; color:#475569; }
        .notes ul { padding-left:18px; line-height:1.7; }
        .footer { margin-top:20px; text-align:center; font-size:0.7rem; color:#94a3b8; border-top:1px solid #e2e8f0; padding-top:10px; }
        @media print { body { padding:15px; font-size:0.8rem; } .summary-grid { gap:8px; } }
      </style>
    </head>
    <body>
      <h1>🖥️ Resumen de Servicios del Servidor</h1>
      <div class="subtitle">Server Manager — Referencia completa de acceso y configuración</div>
      ${content.replace(/class="status-badge status-online"/g, 'class="badge-online"')
               .replace(/class="status-badge status-offline"/g, 'class="badge-offline"')
               .replace(/class="status-badge status-warning"/g, 'style="color:#d97706;font-weight:700"')
               .replace(/class="status-badge status-unknown"/g, 'style="color:#94a3b8"')
               .replace(/<span class="dot"><\/span>/g, '')}
      <div class="footer">Generado desde Server Manager — ${new Date().toLocaleString('es-CR')}</div>
    </body>
    </html>
  `);
  win.document.close();
  setTimeout(() => win.print(), 500);
};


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
      const editBtn = `<button class="btn btn-secondary btn-sm" onclick="editUser(${Number(u.id)}, ${jsArg(u.username)}, ${jsArg(u.role)}, ${u.active ? 1 : 0})">✏️ Editar</button>`;
      const deleteBtn = !isMe ? `<button class="btn btn-danger btn-sm" onclick="deleteUser(${Number(u.id)}, ${jsArg(u.username)})">🗑</button>` : '';
      const toggleBtn = `<button class="btn btn-warning btn-sm" onclick="toggleUserActive(${Number(u.id)}, ${u.active ? 1 : 0})">${u.active ? '🔒' : '🔓'}</button>`;
      return `<tr ${isMe ? 'style="background:rgba(99,102,241,0.08);"' : ''}>
        <td class="mono">${u.id}</td>
        <td>
          <span style="font-weight:600;">${esc(u.username)}</span>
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
  await loadServiceUsers();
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
//  5b. SERVICE USERS (EKG / Recetas)
// ══════════════════════════════════════════════════════
async function loadServiceUsers() {
  const tbody = $('service-users-list');
  try {
    const users = await api('api/services/users');
    if (!users || users.length === 0) {
      tbody.innerHTML = '<tr><td colspan="4" class="text-center text-muted">No hay usuarios de servicios registrados.</td></tr>';
      return;
    }
    const serviceLabels = { recetas: '💊 Recetas', ekg: '💓 ECG' };
    tbody.innerHTML = users.map(u => {
      const svcLabel = serviceLabels[u.service] || u.service;
      const created = u.created_at ? new Date(u.created_at + 'Z').toLocaleDateString('es-CR') : '—';
      return `<tr>
        <td>${esc(svcLabel)}</td>
        <td class="mono" style="font-weight:600;">${esc(u.username)}</td>
        <td style="font-size:0.78rem; color:var(--text-muted);">${created}</td>
        <td class="text-right">
          <div style="display:inline-flex; gap:5px;">
            <button class="btn btn-secondary btn-sm" onclick="openServiceUserModal(${jsArg(u.service)}, ${jsArg(u.username)})">✏️ Editar</button>
            <button class="btn btn-danger btn-sm" onclick="deleteServiceUser(${jsArg(u.service)}, ${jsArg(u.username)})">🗑</button>
          </div>
        </td>
      </tr>`;
    }).join('');
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="4" class="text-center" style="color:var(--danger)">Error: ${err.message}</td></tr>`;
  }
}

window.openServiceUserModal = function(service, username) {
  $('su-action').value = 'edit';
  $('su-orig-service').value = service || '';
  $('su-orig-username').value = username || '';
  $('su-service').value = service || 'recetas';
  $('su-username').value = username || '';
  $('su-password').value = '';
  $('su-password-label').textContent = 'Nueva contraseña (dejar vacío para no cambiar)';
  $('su-username').disabled = !!username;
  $('su-service').disabled = !!username;
  $('su-service-field').style.display = username ? 'none' : '';
  $('service-user-modal-title').textContent = username ? '✏️ Editar Contraseña de Servicio' : '➕ Nuevo Usuario de Servicio';
  $('service-user-modal-msg').textContent = '';
  $('service-user-modal').classList.remove('hidden');
};

function openNewServiceUserModal() {
  $('su-action').value = 'create';
  $('su-orig-service').value = '';
  $('su-orig-username').value = '';
  $('su-service').value = 'recetas';
  $('su-username').value = '';
  $('su-password').value = '';
  $('su-password-label').textContent = 'Contraseña';
  $('su-username').disabled = false;
  $('su-service').disabled = false;
  $('su-service-field').style.display = '';
  $('service-user-modal-title').textContent = '➕ Nuevo Usuario de Servicio';
  $('service-user-modal-msg').textContent = '';
  $('service-user-modal').classList.remove('hidden');
}

async function saveServiceUser() {
  const action = $('su-action').value;
  const service = $('su-service').value;
  const username = $('su-username').value.trim();
  const password = $('su-password').value;
  const msgEl = $('service-user-modal-msg');
  msgEl.textContent = '';

  if (!username) { msgEl.textContent = 'El nombre de usuario es obligatorio.'; return; }
  if (action === 'create' && !password) { msgEl.textContent = 'La contraseña es obligatoria para nuevos usuarios.'; return; }

  try {
    if (action === 'edit') {
      const origService = $('su-orig-service').value;
      const origUsername = $('su-orig-username').value;
      if (password) {
        await api(`api/services/users/${origService}/${origUsername}`, 'PUT', { password });
        showToast('Contraseña actualizada', 'success');
      } else {
        showToast('Sin cambios', 'info');
      }
    } else {
      await api('api/services/users', 'POST', { service, username, password });
      showToast('Usuario creado', 'success');
    }
    $('service-user-modal').classList.add('hidden');
    await loadServiceUsers();
  } catch (err) {
    msgEl.textContent = err.message || 'Error al guardar';
  }
}

window.deleteServiceUser = async function(service, username) {
  if (!confirm(`¿Eliminar usuario "${username}" de ${service}?`)) return;
  try {
    await api(`api/services/users/${service}/${username}`, 'DELETE');
    showToast('Usuario eliminado', 'success');
    await loadServiceUsers();
  } catch (err) {
    showToast(`Error: ${err.message}`, 'error');
  }
};

function initServiceUserListeners() {
  const btnNew = $('btn-new-service-user');
  if (btnNew) btnNew.addEventListener('click', openNewServiceUserModal);
  const btnSave = $('service-user-modal-save');
  if (btnSave) btnSave.addEventListener('click', saveServiceUser);
  const btnCancel = $('service-user-modal-cancel');
  if (btnCancel) btnCancel.addEventListener('click', () => $('service-user-modal').classList.add('hidden'));
}
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initServiceUserListeners);
} else {
  initServiceUserListeners();
}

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
        <td style="font-weight:600;">${esc(log.username)}</td>
        <td><span style="color:${color}; font-weight:700; font-size:0.8rem;">${esc(log.action)}</span></td>
        <td style="font-size:0.78rem; color:var(--text-secondary);">${esc(log.details || '—')}</td>
        <td class="mono" style="font-size:0.75rem; color:var(--text-muted);">${esc(log.ip_address || '—')}</td>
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
