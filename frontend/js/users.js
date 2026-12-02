/* Panel users (Linux accounts with a role) and users of managed apps. */
import { api } from './api.js';
import { currentUsername } from './auth.js';
import { findService, services } from './state.js';
import { $, confirmModal, emptyRow, errorRow, esc, formatDate, formatDateTime, makeBadge, showToast } from './utils.js';

let editingUserId = null;

// ─── Panel users ───
const ROLE_BADGES = {
  superadmin: '<span style="color:#f59e0b; font-weight:700;">👑 superadmin</span>',
  viewer: '<span style="color:var(--text-muted);">👁 viewer</span>',
  admin: '<span style="color:var(--accent);">🔧 admin</span>',
};

export async function loadUsers() {
  const list = $('users-list');
  try {
    const data = await api('api/users');
    const me = currentUsername();
    list.innerHTML = data.length === 0 ? emptyRow(7, 'No hay usuarios registrados.') : data.map((u) => {
      const isMe = u.username === me;
      const attrs = `data-id="${Number(u.id)}" data-username="${esc(u.username)}" data-role="${esc(u.role)}" data-active="${u.active ? 1 : 0}"`;
      return `<tr ${isMe ? 'style="background:rgba(99,102,241,0.08);"' : ''}>
        <td class="mono">${Number(u.id)}</td>
        <td><span style="font-weight:600;">${esc(u.username)}</span>${isMe ? '<span style="color:var(--accent); font-size:0.7rem;"> (tú)</span>' : ''}</td>
        <td>${ROLE_BADGES[u.role] || esc(u.role)}</td>
        <td>${u.active ? makeBadge('Activo', 'status-online') : makeBadge('Inactivo', 'status-offline')}</td>
        <td style="font-size:0.78rem; color:var(--text-muted);">${formatDate(u.created_at)}</td>
        <td style="font-size:0.78rem; color:var(--text-muted);">${formatDateTime(u.last_login)}</td>
        <td class="text-right"><div style="display:inline-flex; gap:5px;">
          <button class="btn btn-secondary btn-sm" data-action="edit-user" ${attrs}>✏️ Editar</button>
          <button class="btn btn-warning btn-sm" data-action="toggle-user" ${attrs}>${u.active ? '🔒' : '🔓'}</button>
          ${isMe ? '' : `<button class="btn btn-danger btn-sm" data-action="delete-user" ${attrs}>🗑</button>`}
        </div></td>
      </tr>`;
    }).join('');
  } catch (err) {
    list.innerHTML = errorRow(7, err);
  }
  await loadServiceUsers();
}

async function loadSystemUsersForModal() {
  const select = $('u-sysuser');
  try {
    const available = (await api('api/system-users')).filter((u) => !u.registered);
    select.innerHTML = available.length === 0
      ? '<option value="">Todos los usuarios del sistema ya están registrados</option>'
      : available.map((u) => `<option value="${esc(u.username)}">${esc(u.username)} (UID ${Number(u.uid)}) — ${esc(u.home)}</option>`).join('');
  } catch (err) {
    select.innerHTML = `<option value="">Error al cargar: ${esc(err.message)}</option>`;
  }
}

function openUserModal(user = null) {
  editingUserId = user ? user.id : null;
  $('user-modal-title').textContent = user ? '✏️ Editar Rol de Usuario' : '➕ Registrar Usuario del Sistema';
  $('user-modal-msg').textContent = '';
  $('u-role').value = user ? user.role : 'admin';
  $('u-sysuser').parentNode.style.display = user ? 'none' : '';
  if (!user) loadSystemUsersForModal();
  $('user-modal').classList.remove('hidden');
}

function closeUserModal() {
  $('user-modal').classList.add('hidden');
  editingUserId = null;
  $('u-sysuser').parentNode.style.display = '';
}

async function saveUser() {
  const role = $('u-role').value;
  $('user-modal-msg').textContent = '';
  try {
    if (editingUserId) {
      await api(`api/users/${Number(editingUserId)}`, 'PUT', { role });
      showToast('Usuario actualizado', 'success');
    } else {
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

export function editUser(el) {
  openUserModal({ id: Number(el.dataset.id), role: el.dataset.role });
}

export async function deleteUser(el) {
  const { id, username } = el.dataset;
  if (!await confirmModal('Eliminar usuario', `¿Eliminar definitivamente la cuenta de ${username}?`)) return;
  try {
    await api(`api/users/${Number(id)}`, 'DELETE');
    showToast(`Usuario ${username} eliminado`, 'success');
    await loadUsers();
  } catch (err) {
    showToast(`Error: ${err.message}`, 'error');
  }
}

export async function toggleUserActive(el) {
  const active = el.dataset.active === '1';
  try {
    await api(`api/users/${Number(el.dataset.id)}`, 'PUT', { active: !active });
    showToast(active ? 'Usuario desactivado' : 'Usuario activado', 'success');
    await loadUsers();
  } catch (err) {
    showToast(`Error: ${err.message}`, 'error');
  }
}

// ─── Users of managed apps (services with `user_db`) ───
const servicesWithUsers = () => services().filter((s) => s.manages_users);

async function loadServiceUsers() {
  const card = $('service-users-card');
  const tbody = $('service-users-list');
  card.classList.toggle('hidden', servicesWithUsers().length === 0);
  if (servicesWithUsers().length === 0) return;
  try {
    const users = await api('api/services/users');
    tbody.innerHTML = users.length === 0 ? emptyRow(4, 'No hay usuarios de servicios registrados.') : users.map((u) => {
      const svc = findService(u.service);
      const attrs = `data-service="${esc(u.service)}" data-username="${esc(u.username)}"`;
      return `<tr>
        <td>${esc(svc ? `${svc.icon} ${svc.name}` : u.service)}</td>
        <td class="mono" style="font-weight:600;">${esc(u.username)}</td>
        <td style="font-size:0.78rem; color:var(--text-muted);">${formatDate(u.created_at)}</td>
        <td class="text-right"><div style="display:inline-flex; gap:5px;">
          <button class="btn btn-secondary btn-sm" data-action="edit-service-user" ${attrs}>✏️ Editar</button>
          <button class="btn btn-danger btn-sm" data-action="delete-service-user" ${attrs}>🗑</button>
        </div></td>
      </tr>`;
    }).join('');
  } catch (err) {
    tbody.innerHTML = errorRow(4, err);
  }
}

function openServiceUserModal(service = null, username = null) {
  const editing = Boolean(username);
  $('su-service').innerHTML = servicesWithUsers().map((s) => `<option value="${esc(s.id)}">${esc(`${s.icon} ${s.name}`)}</option>`).join('');
  $('su-action').value = editing ? 'edit' : 'create';
  $('su-orig-service').value = service || '';
  $('su-orig-username').value = username || '';
  if (service) $('su-service').value = service;
  $('su-username').value = username || '';
  $('su-password').value = '';
  $('su-password-label').textContent = editing ? 'Nueva contraseña (dejar vacío para no cambiar)' : 'Contraseña';
  $('su-username').disabled = editing;
  $('su-service').disabled = editing;
  $('su-service-field').style.display = editing ? 'none' : '';
  $('service-user-modal-title').textContent = editing ? '✏️ Editar Contraseña de Servicio' : '➕ Nuevo Usuario de Servicio';
  $('service-user-modal-msg').textContent = '';
  $('service-user-modal').classList.remove('hidden');
}

export function editServiceUser(el) {
  openServiceUserModal(el.dataset.service, el.dataset.username);
}

async function saveServiceUser() {
  const msg = $('service-user-modal-msg');
  const username = $('su-username').value.trim();
  const password = $('su-password').value;
  msg.textContent = '';
  if (!username) { msg.textContent = 'El nombre de usuario es obligatorio.'; return; }
  try {
    if ($('su-action').value === 'edit') {
      if (!password) { showToast('Sin cambios', 'info'); $('service-user-modal').classList.add('hidden'); return; }
      const svc = encodeURIComponent($('su-orig-service').value);
      const user = encodeURIComponent($('su-orig-username').value);
      await api(`api/services/users/${svc}/${user}`, 'PUT', { password });
      showToast('Contraseña actualizada', 'success');
    } else {
      if (!password) { msg.textContent = 'La contraseña es obligatoria para nuevos usuarios.'; return; }
      await api('api/services/users', 'POST', { service: $('su-service').value, username, password });
      showToast('Usuario creado', 'success');
    }
    $('service-user-modal').classList.add('hidden');
    await loadServiceUsers();
  } catch (err) {
    msg.textContent = err.message || 'Error al guardar';
  }
}

export async function deleteServiceUser(el) {
  const { service, username } = el.dataset;
  if (!await confirmModal('Eliminar usuario', `¿Eliminar usuario "${username}" de ${service}?`)) return;
  try {
    await api(`api/services/users/${encodeURIComponent(service)}/${encodeURIComponent(username)}`, 'DELETE');
    showToast('Usuario eliminado', 'success');
    await loadServiceUsers();
  } catch (err) {
    showToast(`Error: ${err.message}`, 'error');
  }
}

export function initUsers() {
  $('btn-new-user').addEventListener('click', () => openUserModal());
  $('user-modal-cancel').addEventListener('click', closeUserModal);
  $('user-modal-save').addEventListener('click', saveUser);
  $('user-modal').addEventListener('click', (e) => { if (e.target === $('user-modal')) closeUserModal(); });

  $('btn-new-service-user').addEventListener('click', () => openServiceUserModal());
  $('service-user-modal-save').addEventListener('click', saveServiceUser);
  $('service-user-modal-cancel').addEventListener('click', () => $('service-user-modal').classList.add('hidden'));
}
