/* Shared DOM and formatting helpers. */

export const $ = (id) => document.getElementById(id);

/** Escape a value for safe interpolation into innerHTML (text and attributes). */
export function esc(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Ask the shell to refresh the active tab (avoids circular imports). */
export function requestRefresh(delayMs = 0) {
  setTimeout(() => document.dispatchEvent(new CustomEvent('app:refresh')), delayMs);
}

export function formatDateTime(value) {
  return value ? new Date(value + 'Z').toLocaleString() : '—';
}

export function formatDate(value) {
  return value ? new Date(value + 'Z').toLocaleDateString() : '—';
}

// ─── Toast notifications ───
export function showToast(message, type = 'info', duration = 4000) {
  const container = $('toast-container');
  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  const icons = { info: 'ℹ️', success: '✅', error: '❌' };
  toast.innerHTML = `<span>${icons[type] || ''}</span><span>${esc(message)}</span>`;
  container.appendChild(toast);
  setTimeout(() => {
    toast.classList.add('leaving');
    setTimeout(() => toast.remove(), 300);
  }, duration);
}

// ─── Status badges ───
export function makeBadge(text, statusClass) {
  return `<span class="status-badge ${statusClass}"><span class="dot"></span>${esc(text)}</span>`;
}

export function serviceStatusBadge(statusText) {
  const s = (statusText || '').toLowerCase().trim();
  if (['active', 'running', 'online', 'up'].includes(s)) return makeBadge('Activo', 'status-online');
  if (['inactive', 'stopped', 'dead', 'exited', 'offline'].includes(s)) return makeBadge('Detenido', 'status-offline');
  if (['activating', 'reloading', 'restarting'].includes(s)) return makeBadge('Iniciando', 'status-warning');
  if (s === 'partial') return makeBadge('Parcial', 'status-warning');
  if (s === 'failed') return makeBadge('Error', 'status-offline');
  return makeBadge(statusText || 'Desconocido', 'status-unknown');
}

// ─── Confirmation modal (resolves true/false) ───
export function confirmModal(title, message) {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.innerHTML = `
      <div class="modal-box">
        <h3>⚠️ ${esc(title)}</h3>
        <p>${esc(message)}</p>
        <div class="modal-actions">
          <button class="btn btn-secondary" data-role="cancel">Cancelar</button>
          <button class="btn btn-danger" data-role="confirm">Confirmar</button>
        </div>
      </div>`;
    document.body.appendChild(overlay);
    const close = (value) => { overlay.remove(); resolve(value); };
    overlay.querySelector('[data-role="confirm"]').addEventListener('click', () => close(true));
    overlay.querySelector('[data-role="cancel"]').addEventListener('click', () => close(false));
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(false); });
  });
}

// ─── Button loading state ───
export function setButtonLoading(btn, loading) {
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

// ─── Client-side table filter ───
export function filterTableRows(tableBodyId, query) {
  const tbody = $(tableBodyId);
  if (!tbody) return;
  for (const row of tbody.getElementsByTagName('tr')) {
    if (row.cells.length <= 1) continue;
    let text = '';
    for (const cell of row.cells) text += cell.textContent.toLowerCase() + ' ';
    row.classList.toggle('hidden', !text.includes(query));
  }
}

export function errorRow(colspan, err) {
  return `<tr><td colspan="${colspan}" class="text-center" style="color:var(--danger)">Error: ${esc(err.message || err)}</td></tr>`;
}

export function emptyRow(colspan, text) {
  return `<tr><td colspan="${colspan}" class="text-center text-muted">${esc(text)}</td></tr>`;
}
