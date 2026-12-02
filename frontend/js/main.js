/* Entry point: tab navigation, auto-refresh and event delegation.
   Dynamic HTML never uses inline handlers; buttons carry data-action
   attributes that are dispatched from a single listener below. */
import { loadServicesConfig } from './api.js';
import { initAuth } from './auth.js';
import { handleReboot, refreshDashboardTab } from './dashboard.js';
import { closeLogsModal, initDockerModals, openLogsModal, runContainerAction } from './docker.js';
import { initLogs, loadActivityLogs } from './logs.js';
import { initCharts, showDiskHealth, stopCharts } from './monitoring.js';
import { initNetwork } from './network.js';
import { deleteSchedule, initSchedules, loadAllInlineSchedules, openScheduleModal } from './schedules.js';
import {
  deleteCredential, editCredential, initCredentialModal, openCredentialModal,
  refreshServiceTab, renderServiceTabs, runServiceAction, togglePassword,
} from './services.js';
import { services, serviceTabId, state } from './state.js';
import { printSummary, refreshSummaryTab } from './summary.js';
import { gitAction, initUpdates, loadGitRepos, loadUpdates } from './updates.js';
import {
  deleteServiceUser, deleteUser, editServiceUser, editUser, initUsers, loadUsers, toggleUserActive,
} from './users.js';
import { $, setButtonLoading, showToast } from './utils.js';

const STATIC_TABS = {
  'tab-resumen': { subtitle: 'Información general de salud, rendimiento de hardware y diagnósticos del servidor', refresh: refreshDashboardTab },
  'tab-usuarios': { subtitle: 'Gestión de cuentas de acceso al panel de control', refresh: loadUsers },
  'tab-logs': { subtitle: 'Historial de cambios y acciones realizadas en el sistema', refresh: loadActivityLogs },
  'tab-resumen-descargable': { subtitle: 'Resumen imprimible de servicios, IPs y puertos de acceso', refresh: refreshSummaryTab },
  'tab-actualizaciones': { subtitle: 'Gestión de actualizaciones del sistema (APT), Docker y aplicaciones (Git)', refresh: loadUpdates },
};

let refreshInterval = null;

function tabInfo(tabId) {
  if (STATIC_TABS[tabId]) return STATIC_TABS[tabId];
  const svc = services().find((s) => serviceTabId(s.id) === tabId);
  if (!svc) return null;
  return {
    subtitle: svc.type === 'compose'
      ? `Stack Docker Compose, enlaces y credenciales de ${svc.name}`
      : `Detalles de Docker, redes, volúmenes y credenciales de ${svc.name}`,
    refresh: () => refreshServiceTab(svc.id),
  };
}

async function refreshActiveTab(silent = false) {
  const btn = $('refresh-button');
  if (!silent) setButtonLoading(btn, true);
  try {
    const info = tabInfo(state.activeTab);
    if (info) await info.refresh();
    $('last-update').textContent = `Actualizado: ${new Date().toLocaleTimeString()}`;
  } catch (err) {
    if (err.message !== 'Sesión no autorizada') showToast(`Error al actualizar: ${err.message}`, 'error');
  } finally {
    if (!silent) setButtonLoading(btn, false);
  }
}

async function switchTab(tabId) {
  if (!$(tabId)) tabId = 'tab-resumen';
  state.activeTab = tabId;
  document.querySelectorAll('.nav-item').forEach((btn) => {
    const active = btn.dataset.target === tabId;
    btn.classList.toggle('active', active);
    if (active) {
      $('page-title').textContent = btn.querySelector('.nav-label').textContent;
      $('page-subtitle').textContent = (tabInfo(tabId) || {}).subtitle || 'Supervisión y gestión del servidor';
    }
  });
  document.querySelectorAll('.tab-pane').forEach((pane) => pane.classList.add('hidden'));
  $(tabId).classList.remove('hidden');
  await refreshActiveTab();
}

async function onLogin() {
  await loadServicesConfig();
  renderServiceTabs();
  await switchTab('tab-resumen');
  if (refreshInterval) clearInterval(refreshInterval);
  refreshInterval = setInterval(() => refreshActiveTab(true), 30000);
  initCharts();
  loadGitRepos();
  loadAllInlineSchedules();
}

function onLogout() {
  if (refreshInterval) clearInterval(refreshInterval);
  refreshInterval = null;
  stopCharts();
  closeLogsModal();
}

// ─── Event delegation for data-action buttons ───
const ACTIONS = {
  'service-action': (el) => runServiceAction(el.dataset.service, el.dataset.op, el),
  'container-action': (el) => runContainerAction(el.dataset.container, el.dataset.op),
  'open-logs': (el) => openLogsModal(el.dataset.container, el.dataset.label),
  git: (el) => gitAction(el.dataset.repo, el.dataset.op, el),
  'open-schedules': (el) => openScheduleModal(el.dataset.target),
  'delete-schedule': (el) => deleteSchedule(el.dataset.id),
  'new-credential': (el) => openCredentialModal(el.dataset.service),
  'edit-credential': (el) => editCredential(el.dataset.id),
  'delete-credential': (el) => deleteCredential(el.dataset.id, el.dataset.service),
  'toggle-password': (el) => togglePassword(el),
  'edit-user': editUser,
  'delete-user': deleteUser,
  'toggle-user': toggleUserActive,
  'edit-service-user': editServiceUser,
  'delete-service-user': deleteServiceUser,
  'disk-health': (el) => showDiskHealth(el.dataset.device),
};

function initShell() {
  // Sidebar: static and service tabs share the same handler (delegated)
  $('app-sidebar').addEventListener('click', (e) => {
    const btn = e.target.closest('.nav-item');
    if (btn) switchTab(btn.dataset.target);
  });
  $('toggle-sidebar').addEventListener('click', () => {
    const sidebar = $('app-sidebar');
    sidebar.classList.toggle('collapsed');
    $('toggle-sidebar').title = sidebar.classList.contains('collapsed') ? 'Expandir menú' : 'Colapsar menú';
  });
  $('refresh-button').addEventListener('click', () => refreshActiveTab());
  $('reboot-button').addEventListener('click', handleReboot);
  $('health-card-close').addEventListener('click', () => $('card-disk-health').classList.add('hidden'));
  $('btn-print-summary').addEventListener('click', printSummary);

  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-action]');
    if (el && ACTIONS[el.dataset.action]) ACTIONS[el.dataset.action](el);
  });
  document.addEventListener('app:refresh', () => refreshActiveTab(true));
}

async function main() {
  try {
    initShell();
    initNetwork();
    initDockerModals();
    initSchedules();
    initCredentialModal();
    initUsers();
    initLogs();
    initUpdates();
    await initAuth({ onLogin, onLogout });
  } catch (err) {
    showToast(`Error al inicializar: ${err.message}`, 'error');
  }
}

main();
