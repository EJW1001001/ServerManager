/* HTTP client for the backend. Every request carries the session JWT. */
import { state } from './state.js';
import { showToast } from './utils.js';

let unauthorizedHandler = () => {};

/** Register what to do when the backend answers 401 (set by auth.js). */
export function onUnauthorized(handler) {
  unauthorizedHandler = handler;
}

export async function api(path, method = 'GET', body = null) {
  const options = {
    method,
    headers: {
      Authorization: `Bearer ${state.accessToken}`,
      'Content-Type': 'application/json',
    },
  };
  if (body) options.body = JSON.stringify(body);
  const res = await fetch(path, options);
  if (res.status === 401) {
    showToast('Sesión expirada. Redirigiendo...', 'error');
    setTimeout(() => unauthorizedHandler(), 1200);
    throw new Error('Sesión no autorizada');
  }
  if (!res.ok) {
    const errorData = await res.json().catch(() => ({}));
    throw new Error(errorData.detail || `Error ${res.status}`);
  }
  return res.json();
}

/** POST /api/auth/login without a token. Returns the parsed body or throws. */
export async function login(username, password) {
  const res = await fetch('api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.detail || 'Error de autenticación');
  return data;
}

/** Load the managed services list into state.config. */
export async function loadServicesConfig() {
  try {
    state.config = await api('api/services/config');
  } catch {
    state.config = { public_host: window.location.hostname, services: [] };
  }
  return state.config;
}
