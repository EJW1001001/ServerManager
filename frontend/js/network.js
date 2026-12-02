/* Network diagnostics (ping) and interface helpers. */
import { api } from './api.js';
import { $, setButtonLoading, showToast } from './utils.js';

async function handlePing() {
  const host = $('ping-host').value.trim();
  const term = $('ping-output');
  const btn = $('ping-submit');
  if (!host) { showToast('Ingresa un host o IP', 'error'); return; }
  setButtonLoading(btn, true);
  term.textContent = `$ ping -c 3 ${host}\nEnviando...`;
  try {
    const res = await api('api/network/ping', 'POST', { host });
    term.textContent = `$ ping -c 3 ${host}\n\n${res.stdout || ''}\n${res.stderr || ''}`;
    showToast(res.exit_code === 0 ? 'Ping exitoso' : 'Ping fallido', res.exit_code === 0 ? 'success' : 'error');
  } catch (err) {
    term.textContent += `\nError: ${err.message}`;
    showToast(`Error: ${err.message}`, 'error');
  } finally {
    setButtonLoading(btn, false);
  }
}

export function initNetwork() {
  $('ping-submit').addEventListener('click', handlePing);
  $('ping-host').addEventListener('keydown', (e) => { if (e.key === 'Enter') handlePing(); });
}

/** Network interfaces of the host except loopback (`ip -j addr`). */
export async function loadInterfaces() {
  const data = await api('api/network/interfaces').catch(() => []);
  return Array.isArray(data) ? data.filter((i) => i.ifname !== 'lo') : [];
}

export function interfaceAddresses(iface) {
  const addrs = (iface && iface.addr_info) || [];
  return addrs.map((a) => `${a.local}/${a.prefixlen}`).join(', ') || 'Sin IP';
}
