/* Cron schedules that start/stop a container or compose stack. */
import { api } from './api.js';
import { services } from './state.js';
import { $, confirmModal, emptyRow, errorRow, esc, setButtonLoading, showToast } from './utils.js';

export function humanizeCron(cron, html = true) {
  const parts = String(cron).split(' ');
  if (parts.length !== 5) return esc(cron);
  const time = `${parts[1].padStart(2, '0')}:${parts[0].padStart(2, '0')}`;
  const days = { '*': 'Todos los días', '1-5': 'Días laborables (Lun-Vie)', '6,0': 'Fines de semana (Sab-Dom)', '6,7': 'Fines de semana (Sab-Dom)' }[parts[4]] || `Días: ${parts[4]}`;
  return html
    ? `A las ${esc(time)} <br><small style="color:var(--text-muted)">${esc(days)}</small>`
    : `A las ${esc(time)} · ${esc(days)}`;
}

const inlineLabel = (action) => (action === 'start'
  ? '<span style="color:#66bb6a">▶ Iniciar</span>'
  : '<span style="color:#ef5350">⏹ Detener</span>');
const badgeLabel = (action) => (action === 'start'
  ? '<span class="badge badge-ok">▶ Iniciar</span>'
  : '<span class="badge badge-critical">⏹ Detener</span>');

const fetchSchedules = (target) => api(`api/schedules/${encodeURIComponent(target)}`);

export async function loadInlineSchedules(target) {
  const el = document.querySelector(`[data-inline-schedules="${CSS.escape(target)}"]`);
  if (!el) return;
  try {
    const list = await fetchSchedules(target);
    el.innerHTML = list.length === 0
      ? '<span style="color:var(--text-muted)">Sin horarios programados.</span>'
      : '<ul style="margin: 0; padding-left: 20px; color: var(--text-main);">' + list.map((s) =>
          `<li style="margin-bottom:4px;">${inlineLabel(s.action)} - ${humanizeCron(s.cron_expression, false)}</li>`
        ).join('') + '</ul>';
  } catch (e) {
    el.innerHTML = `<span style="color:var(--danger)">Error: ${esc(e.message)}</span>`;
  }
}

export function loadAllInlineSchedules() {
  services().forEach((s) => loadInlineSchedules(s.schedule_target));
}

async function loadModalSchedules() {
  const target = $('sched-container').value;
  const tbody = $('schedules-list');
  tbody.innerHTML = emptyRow(3, 'Cargando...');
  try {
    const list = await fetchSchedules(target);
    tbody.innerHTML = list.length === 0
      ? emptyRow(3, 'No hay horarios programados.')
      : list.map((s) => `
        <tr>
          <td>${badgeLabel(s.action)}</td>
          <td>${humanizeCron(s.cron_expression)}</td>
          <td class="text-right"><button class="btn btn-danger btn-sm" data-action="delete-schedule" data-id="${Number(s.id)}">🗑️</button></td>
        </tr>`).join('');
  } catch (e) {
    tbody.innerHTML = errorRow(3, e);
  }
}

export async function openScheduleModal(target) {
  $('sched-container').value = target;
  $('schedule-modal-msg').textContent = '';
  $('schedule-modal').classList.remove('hidden');
  await loadModalSchedules();
}

async function saveSchedule() {
  const target = $('sched-container').value;
  const time = $('sched-time').value;
  const msg = $('schedule-modal-msg');
  if (!time) { msg.textContent = 'Por favor selecciona la hora de ejecución.'; return; }

  const [hour, minute] = time.split(':');
  const cron = `${parseInt(minute, 10)} ${parseInt(hour, 10)} * * ${$('sched-days').value}`;
  setButtonLoading($('schedule-modal-save'), true);
  msg.textContent = '';
  try {
    await api('api/schedules', 'POST', { container_name: target, action: $('sched-action').value, cron_expression: cron });
    showToast('Horario programado con éxito', 'success');
    $('sched-time').value = '';
    await loadModalSchedules();
    loadInlineSchedules(target);
  } catch (e) {
    msg.textContent = `Error: ${e.message}`;
  } finally {
    setButtonLoading($('schedule-modal-save'), false);
  }
}

export async function deleteSchedule(id) {
  if (!await confirmModal('Eliminar Horario', '¿Estás seguro de que deseas eliminar este horario programado?')) return;
  try {
    await api(`api/schedules/${Number(id)}`, 'DELETE');
    showToast('Horario eliminado', 'success');
    await loadModalSchedules();
    loadInlineSchedules($('sched-container').value);
  } catch (e) {
    showToast(`Error al eliminar: ${e.message}`, 'error');
  }
}

export function initSchedules() {
  const modal = $('schedule-modal');
  $('schedule-modal-close').addEventListener('click', () => modal.classList.add('hidden'));
  $('schedule-modal-save').addEventListener('click', saveSchedule);
  modal.addEventListener('click', (e) => { if (e.target === modal) modal.classList.add('hidden'); });
}
