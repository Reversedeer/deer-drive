import { $, esc, icon } from '../shared/presentation.js';
import { beijingDay } from '../shared/request-log-time.js';

const dayKey = date => date.toISOString().slice(0, 10);
const utcDate = value => new Date(`${value}T00:00:00Z`);
const monthLabel = new Intl.DateTimeFormat('zh-CN', { timeZone: 'UTC', year: 'numeric', month: 'long' });
const dayLabel = new Intl.DateTimeFormat('zh-CN', { timeZone: 'UTC', dateStyle: 'full' });
const dateHeadline = new Intl.DateTimeFormat('zh-CN', { timeZone: 'UTC', month: 'long', day: 'numeric', weekday: 'short' });

export function mountRequestLogCalendar(container, onDate) {
  container.innerHTML = `
    <button type="button" class="request-log-date" data-log-date="requests" aria-haspopup="dialog" aria-controls="requestLogCalendar">
      <span data-calendar-value></span>${icon('calendar')}
    </button>
    <dialog id="requestLogCalendar" class="request-log-calendar" aria-labelledby="requestLogCalendarTitle">
      <header class="request-log-calendar-head">
        <h2 id="requestLogCalendarTitle">选择日期</h2>
        <p data-calendar-summary></p>
      </header>
      <div class="request-log-calendar-body">
        <div class="request-log-calendar-nav">
          <span data-calendar-month aria-live="polite"></span>
          <button type="button" class="icon-button" data-month-step="-1" aria-label="上个月">${icon('arrow-left')}</button>
          <button type="button" class="icon-button" data-month-step="1" aria-label="下个月">${icon('arrow-right')}</button>
        </div>
        <div class="request-log-calendar-grid" aria-hidden="true">${[...'一二三四五六日'].map(day => `<span>${day}</span>`).join('')}</div>
        <div class="request-log-calendar-grid" data-calendar-days role="group" aria-label="月份日期"></div>
        <input class="request-log-calendar-input" type="date" min="0001-01-01" max="9999-12-31" aria-label="直接输入日期（北京时间）" data-calendar-input required>
      </div>
      <footer class="request-log-calendar-actions">
        <button type="button" data-calendar-latest>最新日志</button>
        <button type="button" data-calendar-cancel>取消</button>
        <button type="button" data-calendar-apply>确定</button>
      </footer>
    </dialog>`;

  const trigger = $('[data-log-date]', container);
  const dialog = $('dialog', container);
  const input = $('[data-calendar-input]', dialog);
  const days = $('[data-calendar-days]', dialog);
  let selected;
  let pending;
  let month;

  function renderMonth(focus = '') {
    const today = beijingDay(new Date());
    const monthStart = utcDate(month);
    const firstColumn = (monthStart.getUTCDay() + 6) % 7;
    const nextMonth = utcDate(month);
    nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1, 0);
    const dayCount = nextMonth.getUTCDate();
    const focusDate = focus || (pending.startsWith(month.slice(0, 7)) ? pending : month);
    const cells = Array.from({ length: firstColumn }, () => '<span aria-hidden="true"></span>');
    for (let day = 1; day <= dayCount; day++) {
      const key = `${month.slice(0, 8)}${String(day).padStart(2, '0')}`;
      cells.push(`<button type="button" data-calendar-day="${key}" aria-label="${esc(dayLabel.format(utcDate(key)))}" aria-pressed="${key === pending}"${key === today ? ' aria-current="date"' : ''} tabindex="${key === focusDate ? 0 : -1}">${day}</button>`);
    }
    $('[data-calendar-month]', dialog).textContent = monthLabel.format(monthStart);
    $('[data-calendar-summary]', dialog).textContent = dateHeadline.format(utcDate(pending));
    days.innerHTML = cells.join('');
    if (focus) $(`[data-calendar-day="${focus}"]`, days)?.focus();
  }

  function setPending(value, focus = false) {
    pending = value;
    month = `${value.slice(0, 7)}-01`;
    input.value = value;
    renderMonth(focus ? value : '');
  }

  function commit(value) {
    dialog.close();
    onDate(value);
  }

  trigger.addEventListener('click', () => {
    setPending(selected);
    dialog.showModal();
    $('[tabindex="0"]', days)?.focus();
  });
  dialog.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button) return;
    if (button.dataset.monthStep) {
      const first = utcDate(month);
      first.setUTCMonth(first.getUTCMonth() + Number(button.dataset.monthStep));
      if (first.getUTCFullYear() < 1 || first.getUTCFullYear() > 9999) return;
      month = dayKey(first);
      renderMonth();
    } else if (button.dataset.calendarDay) setPending(button.dataset.calendarDay, true);
    else if (button.hasAttribute('data-calendar-apply') && input.reportValidity()) commit(pending);
    else if (button.hasAttribute('data-calendar-latest')) commit('');
    else if (button.hasAttribute('data-calendar-cancel')) dialog.close();
  });
  input.addEventListener('change', () => {
    if (input.value && input.validity.valid) setPending(input.value);
  });
  days.addEventListener('keydown', event => {
    const key = event.target.dataset.calendarDay;
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[event.key];
    if (!key || !Number.isInteger(step)) return;
    event.preventDefault();
    const target = utcDate(key);
    target.setUTCDate(target.getUTCDate() + step);
    if (target.getUTCFullYear() < 1 || target.getUTCFullYear() > 9999) return;
    const value = dayKey(target);
    month = `${value.slice(0, 7)}-01`;
    renderMonth(value);
  });

  return {
    setDate(value) {
      selected = value;
      $('[data-calendar-value]', trigger).textContent = value;
      trigger.setAttribute('aria-label', `请求日志日期，${dayLabel.format(utcDate(value))}，北京时间`);
    },
  };
}
