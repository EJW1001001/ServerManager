/* Login / logout and session persistence. */
import { login, onUnauthorized } from './api.js';
import { state } from './state.js';
import { $, setButtonLoading, showToast } from './utils.js';

const STORAGE_KEYS = ['access_token', 'user_username', 'user_role'];
let hooks = { onLogin: async () => {}, onLogout: () => {} };

function showSession(username, role) {
  $('login-panel').classList.add('hidden');
  $('app-sidebar').classList.remove('hidden', 'collapsed');
  document.querySelectorAll('.hidden-auth').forEach((el) => el.classList.remove('hidden-auth'));
  $('user-username').textContent = username;
  $('user-avatar').textContent = username.charAt(0).toUpperCase();
  $('user-role-label').textContent = role || 'admin';
}

export const currentUsername = () => localStorage.getItem('user_username');

async function handleLogin() {
  const message = $('login-message');
  message.classList.remove('visible');
  const username = $('username').value.trim();
  const password = $('password').value;
  if (!username || !password) {
    message.textContent = 'Completa usuario y contraseña.';
    message.classList.add('visible');
    return;
  }
  setButtonLoading($('login-button'), true);
  try {
    const data = await login(username, password);
    state.accessToken = data.access_token;
    localStorage.setItem('access_token', data.access_token);
    localStorage.setItem('user_username', data.user.username);
    localStorage.setItem('user_role', data.user.role);
    showSession(data.user.username, data.user.role);
    showToast(`Sesión iniciada como ${data.user.username}`, 'success');
    await hooks.onLogin();
  } catch (err) {
    message.textContent = err.message;
    message.classList.add('visible');
  } finally {
    setButtonLoading($('login-button'), false);
  }
}

export function handleLogout() {
  state.accessToken = null;
  STORAGE_KEYS.forEach((k) => localStorage.removeItem(k));
  hooks.onLogout();
  $('app-sidebar').classList.add('hidden');
  document.querySelectorAll('.tab-pane').forEach((p) => p.classList.add('hidden'));
  $('login-panel').classList.remove('hidden');
  $('username').value = '';
  $('password').value = '';
  $('login-message').classList.remove('visible');
}

/** Wire the login form; restore a stored session if there is one. */
export async function initAuth({ onLogin, onLogout }) {
  hooks = { onLogin, onLogout };
  onUnauthorized(handleLogout);
  $('login-button').addEventListener('click', handleLogin);
  $('password').addEventListener('keydown', (e) => { if (e.key === 'Enter') handleLogin(); });
  $('logout-button').addEventListener('click', handleLogout);
  $('logout-button-header').addEventListener('click', handleLogout);

  const token = localStorage.getItem('access_token');
  const username = localStorage.getItem('user_username');
  if (token && username) {
    state.accessToken = token;
    showSession(username, localStorage.getItem('user_role'));
    await hooks.onLogin();
  } else {
    $('app-sidebar').classList.add('hidden');
  }
}
