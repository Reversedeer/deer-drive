import { $, esc, icon } from '../shared/presentation.js';
import { beijingDay } from '../shared/request-log-time.js';

const dayKey = date => date.toISOString().slice(0, 10);
const utcDate = value => new Date(`${value}T00:00:00Z`);
const dayLabel = new Intl.DateTimeFormat('zh-CN', { timeZone: 'UTC', dateStyle: 'full' });
const YEARS_PER_PAGE = 12;
const firstYearOnPage = year => Math.floor((year - 1) / YEARS_PER_PAGE) * YEARS_PER_PAGE + 1;

function daysInMonth(firstDay) {
  const lastDay = new Date(firstDay);
  lastDay.setUTCMonth(lastDay.getUTCMonth() + 1, 0);
  return lastDay.getUTCDate();
}

export function mountRequestLogCalendar(container, onDate) {
  container.innerHTML = `
    <button type="button" class="request-log-date" data-log-date="requests" popovertarget="requestLogCalendar" aria-haspopup="dialog" aria-controls="requestLogCalendar" aria-expanded="false">
      <span data-calendar-value></span>${icon('calendar')}
    </button>
    <div id="requestLogCalendar" class="request-log-calendar" popover="auto" role="dialog" aria-label="选择日期">
      <header class="request-log-calendar-head">
        <button type="button" class="request-log-calendar-picker" data-calendar-view="years" aria-expanded="false" aria-controls="requestLogCalendarChoices"></button>
      </header>
      <div class="request-log-calendar-body">
        <div class="request-log-calendar-nav">
          <button type="button" class="request-log-calendar-picker" data-calendar-view="months" aria-expanded="false" aria-controls="requestLogCalendarChoices"></button>
          <button type="button" class="icon-button" data-calendar-step="-1" aria-label="上个月">${icon('arrow-left')}</button>
          <button type="button" class="icon-button" data-calendar-step="1" aria-label="下个月">${icon('arrow-right')}</button>
        </div>
        <div class="request-log-calendar-grid" data-calendar-weekdays aria-hidden="true">${[...'一二三四五六日'].map(day => `<span>${day}</span>`).join('')}</div>
        <div data-calendar-days role="group" aria-label="月份日期"></div>
        <div id="requestLogCalendarChoices" role="group" hidden></div>
      </div>
      <footer class="request-log-calendar-actions">
        <button type="button" data-calendar-cancel>取消</button>
        <button type="button" data-calendar-apply>确定</button>
      </footer>
    </div>`;

  const trigger = $('[data-log-date]', container);
  const panel = $('#requestLogCalendar', container);
  const days = $('[data-calendar-days]', panel);
  const weekdays = $('[data-calendar-weekdays]', panel);
  const choices = $('#requestLogCalendarChoices', panel);
  const yearButton = $('[data-calendar-view="years"]', panel);
  const monthButton = $('[data-calendar-view="months"]', panel);
  const [previous, next] = panel.querySelectorAll('[data-calendar-step]');
  const workspace = container.closest('.admin-workspace');
  let selected;
  let pending;
  let month;
  let view = 'days';

  function renderMonth(focus = '') {
    const today = beijingDay(new Date());
    const monthStart = utcDate(month);
    const firstColumn = (monthStart.getUTCDay() + 6) % 7;
    const dayCount = daysInMonth(monthStart);
    const focusDate = focus || (pending.startsWith(month.slice(0, 7)) ? pending : month);
    const cells = Array.from({ length: firstColumn }, () => '<span aria-hidden="true"></span>');
    for (let day = 1; day <= dayCount; day++) {
      const key = `${month.slice(0, 8)}${String(day).padStart(2, '0')}`;
      cells.push(`<button type="button" data-calendar-day="${key}" aria-label="${esc(dayLabel.format(utcDate(key)))}" aria-pressed="${key === pending}"${key === today ? ' aria-current="date"' : ''} tabindex="${key === focusDate ? 0 : -1}">${day}</button>`);
    }
    days.innerHTML = `<div class="request-log-calendar-grid request-log-calendar-transition">${cells.join('')}</div>`;
    if (focus) $(`[data-calendar-day="${focus}"]`, days)?.focus();
  }

  function render(focus = '') {
    const date = utcDate(month);
    const year = date.getUTCFullYear();
    const monthNumber = date.getUTCMonth() + 1;
    yearButton.textContent = String(year);
    yearButton.setAttribute('aria-label', `${year}年，选择年份`);
    monthButton.textContent = `${monthNumber}月`;
    yearButton.setAttribute('aria-expanded', String(view === 'years'));
    monthButton.setAttribute('aria-expanded', String(view === 'months'));
    const unit = { days: '个月', months: '年', years: '组年份' }[view];
    previous.setAttribute('aria-label', `上${unit}`);
    next.setAttribute('aria-label', `下${unit}`);
    days.hidden = weekdays.hidden = view !== 'days';
    choices.hidden = view === 'days';
    if (view === 'days') {
      renderMonth(focus);
    } else {
      const years = view === 'years';
      const first = years ? firstYearOnPage(year) : 1;
      const count = years ? Math.min(YEARS_PER_PAGE, 10000 - first) : 12;
      const selection = utcDate(pending);
      const selectedYear = selection.getUTCFullYear();
      choices.setAttribute('aria-label', years ? '年份' : '月份');
      const options = Array.from({ length: count }, (_, index) => {
        const value = first + index;
        const pressed = years ? value === selectedYear : year === selectedYear && value === selection.getUTCMonth() + 1;
        return `<button type="button" data-calendar-choice="${value}" aria-label="${value}${years ? '年' : '月'}" aria-pressed="${pressed}">${value}${years ? '' : '月'}</button>`;
      }).join('');
      choices.innerHTML = `<div class="request-log-calendar-choices request-log-calendar-transition">${options}</div>`;
    }
  }

  function setPending(value, focus = false) {
    pending = value;
    month = `${value.slice(0, 7)}-01`;
    view = 'days';
    render(focus ? value : '');
  }

  function selectPeriod(value) {
    const firstDay = utcDate(month);
    if (view === 'years') firstDay.setUTCFullYear(value);
    else firstDay.setUTCMonth(value - 1);
    firstDay.setUTCDate(Math.min(utcDate(pending).getUTCDate(), daysInMonth(firstDay)));
    setPending(dayKey(firstDay), true);
  }

  function positionPanel() {
    const anchor = trigger.getBoundingClientRect();
    const viewport = document.documentElement;
    const gap = 8;
    const top = anchor.bottom + gap;
    const right = Math.max(gap, viewport.clientWidth - anchor.right);
    panel.style.top = `${top}px`;
    panel.style.right = `${right}px`;
    panel.style.maxWidth = `${Math.max(0, viewport.clientWidth - right - gap)}px`;
    panel.style.maxHeight = `${Math.max(0, viewport.clientHeight - top - gap)}px`;
  }

  function closePanel() {
    panel.hidePopover();
    trigger.focus({ preventScroll: true });
  }

  function commit(value) {
    closePanel();
    onDate(value);
  }

  panel.addEventListener('beforetoggle', event => {
    const opening = event.newState === 'open';
    trigger.setAttribute('aria-expanded', String(opening));
    if (opening) {
      setPending(selected);
      positionPanel();
      window.addEventListener('resize', positionPanel);
      workspace?.addEventListener('scroll', positionPanel);
    } else {
      window.removeEventListener('resize', positionPanel);
      workspace?.removeEventListener('scroll', positionPanel);
    }
  });
  panel.addEventListener('toggle', event => {
    if (event.newState !== 'open') return;
    panel.scrollTop = 0;
    $('[tabindex="0"]', days)?.focus({ preventScroll: true });
  });
  panel.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button) return;
    if (button.dataset.calendarView) {
      view = view === button.dataset.calendarView ? 'days' : button.dataset.calendarView;
      render();
    } else if (button.dataset.calendarStep) {
      const first = utcDate(month);
      const step = Number(button.dataset.calendarStep);
      if (view === 'days') first.setUTCMonth(first.getUTCMonth() + step);
      else if (view === 'months') first.setUTCFullYear(first.getUTCFullYear() + step);
      else first.setUTCFullYear(firstYearOnPage(first.getUTCFullYear()) + step * YEARS_PER_PAGE);
      const year = first.getUTCFullYear();
      if (year < 1 || year > 9999) return;
      month = dayKey(first);
      render();
    } else if (button.dataset.calendarChoice) selectPeriod(Number(button.dataset.calendarChoice));
    else if (button.dataset.calendarDay) setPending(button.dataset.calendarDay, true);
    else if (button.hasAttribute('data-calendar-apply')) commit(pending);
    else if (button.hasAttribute('data-calendar-cancel')) closePanel();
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
    render(value);
  });

  return {
    setDate(value) {
      selected = value;
      $('[data-calendar-value]', trigger).textContent = value;
      trigger.setAttribute('aria-label', `请求日志日期，${dayLabel.format(utcDate(value))}，北京时间`);
    },
  };
}
