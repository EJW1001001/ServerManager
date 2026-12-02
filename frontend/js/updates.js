/* "Actualizaciones" tab: APT, Docker image pulls and git repositories. */
import { api } from './api.js';
import { $, emptyRow, errorRow, esc, setButtonLoading, showToast } from './utils.js';

// ─── Git ───
export async function gitAction(repo, action, btn) {
  if (!['pull', 'push'].includes(action)) return;
  setButtonLoading(btn, true);
  try {
    const res = await api(`api/git/${encodeURIComponent(repo)}/${action}`, 'POST');
    if (res.exit_code === 0) showToast(`${action.toUpperCase()} exitoso en ${repo}`, 'success');
    else showToast(`Error en ${action}: ${res.stderr || res.stdout}`, 'error');
  } catch (e) {
    showToast(`Error al ejecutar ${action}: ${e.message}`, 'error');
  } finally {
    setButtonLoading(btn, false);
  }
}

export const gitButtons = (repo, sm = true) => `
  <button class="btn btn-secondary ${sm ? 'btn-sm' : ''}" data-action="git" data-op="pull" data-repo="${esc(repo)}">⬇️ Pull</button>
  <button class="btn btn-primary ${sm ? 'btn-sm' : ''}" data-action="git" data-op="push" data-repo="${esc(repo)}">⬆️ Push</button>`;

function renderRepos(tbody, repos) {
  tbody.innerHTML = repos.length === 0
    ? emptyRow(3, 'No se encontraron repositorios Git.')
    : repos.map((r) => `
      <tr>
        <td style="font-weight:bold; color:#fff;">${esc(r.name)}</td>
        <td class="mono" style="font-size:0.8rem;">${esc(r.path)}</td>
        <td class="text-right">${gitButtons(r.name)}</td>
      </tr>`).join('');
}

/** Git card on the dashboard tab. */
export async function loadGitRepos() {
  const tbody = $('git-repos-list');
  try {
    renderRepos(tbody, await api('api/git/repos'));
  } catch (e) {
    tbody.innerHTML = errorRow(3, e);
  }
}

// ─── Updates tab ───
export async function loadUpdates() {
  const images = $('docker-images-list');
  const repos = $('updates-git-repos-list');
  try {
    const data = await api('api/updates/status');
    const list = data.docker_images || [];
    images.innerHTML = list.length === 0
      ? emptyRow(3, 'No hay imágenes Docker.')
      : list.map((im) => `<tr><td class="mono">${esc(im.Repository || '-')}</td><td class="mono">${esc(im.Tag || '-')}</td><td>${esc(im.Size || '-')}</td></tr>`).join('');
    renderRepos(repos, data.git_repos || []);
  } catch (e) {
    images.innerHTML = errorRow(3, e);
    repos.innerHTML = errorRow(3, e);
  }
}

async function runOsUpdate(action) {
  const btn = $({ check: 'btn-os-check', upgrade: 'btn-os-upgrade', clean: 'btn-os-clean' }[action]);
  const badge = $('os-badge');
  const out = $('os-output');
  setButtonLoading(btn, true);
  badge.textContent = '';
  out.textContent = 'Ejecutando, por favor espera...';
  try {
    const res = await api(`api/updates/os/${action}`, 'POST');
    out.textContent = (res.stdout || '') + (res.stderr ? `\n${res.stderr}` : '');
    showToast(res.exit_code === 0 ? `${action} completado` : `Error en ${action}: código ${res.exit_code}`, res.exit_code === 0 ? 'success' : 'error');
    if (action === 'check') {
      const pkgs = res.packages || [];
      badge.textContent = pkgs.length > 0 ? `${pkgs.length} pendientes` : 'Al día';
      badge.className = `badge ${pkgs.length > 0 ? 'badge-warning' : 'badge-success'}`;
      $('os-packages-list').innerHTML = pkgs.length === 0
        ? '<tr><td class="text-center text-muted">El sistema está al día.</td></tr>'
        : pkgs.map((p) => `<tr><td class="mono" style="font-size:0.82rem;">${esc(p)}</td></tr>`).join('');
    }
  } catch (e) {
    out.textContent = `Error: ${e.message}`;
    showToast(`Error en ${action}: ${e.message}`, 'error');
  } finally {
    setButtonLoading(btn, false);
  }
}

async function runDockerUpdate() {
  const btn = $('btn-docker-pull');
  const out = $('docker-output');
  setButtonLoading(btn, true);
  out.textContent = 'Descargando imágenes y recreando contenedores, por favor espera...';
  try {
    const res = await api('api/updates/docker/pull', 'POST');
    const lines = [];
    (res.results || []).forEach((r) => {
      lines.push(`=== ${r.service} (${r.type}) ===`);
      if (r.error) { lines.push(`ERROR: ${r.error}`); return; }
      ['pull_stdout', 'pull_stderr', 'up_stdout', 'up_stderr', 'restart_stdout', 'restart_stderr']
        .forEach((k) => { if (r[k]) lines.push(r[k]); });
    });
    out.textContent = lines.join('\n') || 'Sin servicios configurados.';
    showToast('Actualización Docker completada', 'success');
    await loadUpdates();
  } catch (e) {
    out.textContent = `Error: ${e.message}`;
    showToast(`Error en Docker update: ${e.message}`, 'error');
  } finally {
    setButtonLoading(btn, false);
  }
}

export function initUpdates() {
  $('btn-os-check').addEventListener('click', () => runOsUpdate('check'));
  $('btn-os-upgrade').addEventListener('click', () => {
    if (confirm('¿Estás seguro de actualizar el sistema (apt upgrade)? Esta acción puede tardar varios minutos.')) runOsUpdate('upgrade');
  });
  $('btn-os-clean').addEventListener('click', () => {
    if (confirm('¿Ejecutar limpieza de paquetes (apt autoremove/autoclean)?')) runOsUpdate('clean');
  });
  $('btn-docker-pull').addEventListener('click', () => {
    if (confirm('¿Descargar imágenes nuevas y recrear contenedores de Docker?')) runDockerUpdate();
  });
  $('btn-docker-refresh').addEventListener('click', loadUpdates);
}
