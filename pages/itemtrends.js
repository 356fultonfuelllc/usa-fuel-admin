// Trends: item sales by register department. On a wide screen, one chart with a line per
// department that can be turned on and off; on a phone, a list where each department has its
// own small line and opens to a full chart. Figures come from the register's closed days.

import { fmt, esc, mediumDate } from '../ui.js';
import { drawColumns, drawLines, sparkline } from './charts.js';

const NOT_ITEMS = new Set(['fuel', 'manual_fuel', 'bottle']);
const MAX_LINES = 6;
const phone = () => window.matchMedia('(max-width: 699.98px)').matches;

// Which departments are on, as department number -> color slot. A department keeps its color
// until it's turned off, whatever else is turned on. Null until the first visit picks the top 4.
let lines = null;
let totalOn = true; // the Total line has its own color and doesn't use up one of the six
const TOTAL = 'total';
const opened = new Set(); // departments opened on the phone list

// One entry per department that sold in `dates`, best seller first. `sales` has a number for
// each date the register closed (0 when that department sold nothing), null when there's no day.
export function departmentTrends(cmdrDays, dates) {
  const byDate = dates.map((d) => {
    const list = cmdrDays[d]?.data?.departments;
    return list?.length ? list.filter((x) => !NOT_ITEMS.has(x.category)) : null;
  });
  const days = byDate.filter(Boolean).length;
  const depts = new Map();
  byDate.forEach((list, i) => (list || []).forEach((x) => {
    const key = String(x.number);
    if (!depts.has(key)) depts.set(key, { key, sales: byDate.map((l) => (l ? 0 : null)) });
    const d = depts.get(key);
    d.name = x.name; // the latest name wins
    d.sales[i] += Number(x.sales || 0);
  }));
  const finish = (d) => {
    const total = d.sales.reduce((a, v) => a + (v || 0), 0);
    // The same 7-day average as the other charts: the trailing week, with 3 days or more.
    const avg = d.sales.map((_, i) => {
      const week = d.sales.slice(Math.max(0, i - 6), i + 1).filter((v) => v != null);
      return week.length >= 3 ? week.reduce((a, v) => a + v, 0) / week.length : null;
    });
    return { ...d, total, avg, perDay: days ? total / days : null };
  };
  const all = [...depts.values()].map(finish).filter((d) => Math.abs(d.total) > 0.004 || d.sales.some((v) => v)).sort((a, b) => b.total - a.total);
  const sum = finish({ key: TOTAL, name: 'Total', sales: byDate.map((l) => (l ? l.reduce((a, x) => a + Number(x.sales || 0), 0) : null)) });
  return { days, departments: all, sum, total: sum.total };
}

function changeText(d, before) {
  if (!before?.days) return '';
  const old = (d.key === TOTAL ? before.sum : before.departments.find((x) => x.key === d.key))?.perDay;
  if (!old || old <= 0) return 'new';
  const pct = ((d.perDay - old) / old) * 100;
  return `${pct >= 0 ? '▲' : '▼'} ${fmt.number(Math.abs(pct), 0)}%`;
}

export function departmentSection(now, before) {
  if (!now.departments.length) return '';
  return `<section class="card" data-dept-trends>
      <div class="card__head">
        <h2 class="card__title">Item sales by department</h2>
        <span class="muted">${now.days} day${now.days === 1 ? '' : 's'} from the register${before?.days ? ' · change vs the period before' : ''}</span>
      </div>
      <div data-dept-view></div>
      <details class="details chart__table"><summary>Show as table</summary>
        <div class="table-wrap"><table class="table">
          <thead><tr><th>Department</th><th class="num">Sales</th><th class="num">A day</th><th class="num">Share</th>${before?.days ? '<th class="num">Change</th>' : ''}</tr></thead>
          <tbody>${now.departments.map((d) => `<tr><td>${esc(d.name)}</td><td class="num">${fmt.money(d.total)}</td><td class="num">${fmt.money(d.perDay)}</td><td class="num">${now.total ? `${fmt.number((d.total / now.total) * 100, 1)}%` : '—'}</td>${before?.days ? `<td class="num muted">${changeText(d, before)}</td>` : ''}</tr>`).join('')}</tbody>
          <tfoot><tr><th>Total</th><th class="num">${fmt.money(now.total)}</th><th class="num">${fmt.money(now.days ? now.total / now.days : null)}</th><th></th>${before?.days ? `<th class="num muted">${changeText(now.sum, before)}</th>` : ''}</tr></tfoot>
        </table></div>
      </details>
    </section>`;
}

function turnOn(key) {
  const used = new Set(lines.values());
  for (let slot = 1; slot <= MAX_LINES; slot += 1) if (!used.has(slot)) { lines.set(key, slot); return; }
}

function drawWide(box, now, points) {
  if (!lines) {
    lines = new Map();
    now.departments.slice(0, 4).forEach((d) => turnOn(d.key));
  }
  // One with no sales in these dates gives up its line, so it can't use up a place unseen.
  for (const key of [...lines.keys()]) if (!now.departments.some((d) => d.key === key)) lines.delete(key);
  const shown = [...(totalOn ? [now.sum] : []), ...now.departments.filter((d) => lines.has(d.key))];
  const full = lines.size >= MAX_LINES;
  const color = (key) => (key === TOTAL ? 'var(--ink)' : `var(--series-${lines.get(key)})`);
  box.innerHTML = `
    <div class="dept-toggles" role="group" aria-label="Departments on the chart">
      ${[now.sum, ...now.departments].map((d) => {
        const on = d.key === TOTAL ? totalOn : lines.has(d.key);
        const locked = !on && full && d.key !== TOTAL;
        return `<button class="dept-toggle${on ? ' is-on' : ''}" type="button" data-dept="${esc(d.key)}" aria-pressed="${on}"${locked ? ' disabled' : ''}><span class="dept-toggle__key"${on ? ` style="background:${color(d.key)}"` : ''}></span>${esc(d.name)}</button>`;
      }).join('')}
    </div>
    <p class="card__hint">Lines are 7-day averages. Point at a day for what sold that day. ${full ? `That's the most departments at once (${MAX_LINES}); turn one off to add another.` : `Turn on up to ${MAX_LINES} departments.`}</p>
    <div data-lines></div>`;
  const chart = box.querySelector('[data-lines]');
  if (shown.length) {
    drawLines(chart, points, shown.map((d) => ({ name: d.name, color: color(d.key), line: d.avg, tip: d.sales.map((v) => (v == null ? null : fmt.money(v))) })), { unitPrefix: '$' });
  } else chart.innerHTML = '<p class="empty">Turn on a department to see its line.</p>';
  box.querySelectorAll('[data-dept]').forEach((button) => button.addEventListener('click', () => {
    const { dept } = button.dataset;
    if (dept === TOTAL) totalOn = !totalOn;
    else if (lines.has(dept)) lines.delete(dept);
    else turnOn(dept);
    drawWide(box, now, points);
    box.querySelector(`[data-dept="${CSS.escape(dept)}"]`)?.focus({ preventScroll: true });
  }));
}

function drawPhone(box, now, before, points) {
  box.innerHTML = `<p class="card__hint">Tap a department for its chart. Each small line is a 7-day average on its own scale.</p>
    <div class="dept-list">${[now.sum, ...now.departments].map((d) => `
      <details class="dept-row${d.key === TOTAL ? ' dept-row--total' : ''}" data-dept="${esc(d.key)}"${opened.has(d.key) ? ' open' : ''}>
        <summary><span class="dept-row__name">${esc(d.name)}</span>${sparkline(d.avg, { width: 80 })}<span class="dept-row__sum"><strong>${fmt.money(d.perDay)}</strong><span class="muted">a day${before?.days ? ` ${changeText(d, before)}` : ''}</span></span></summary>
        <div class="chart-legend"><span class="key key--col"></span>That day <span class="key key--line"></span>7-day average</div>
        <div data-dept-chart></div>
      </details>`).join('')}</div>`;
  box.querySelectorAll('.dept-row').forEach((row) => {
    const d = row.dataset.dept === TOTAL ? now.sum : now.departments.find((x) => x.key === row.dataset.dept);
    const draw = () => drawColumns(row.querySelector('[data-dept-chart]'), points.map((p, i) => ({
      ...p,
      value: d.sales[i],
      line: d.avg[i],
      tip: d.sales[i] == null ? [['', 'No register data']] : [['that day', fmt.money(d.sales[i])], ...(d.avg[i] != null ? [['7-day average', fmt.money(d.avg[i])]] : [])],
    })), { height: 190, money: true });
    if (row.open) draw();
    row.addEventListener('toggle', () => {
      opened[row.open ? 'add' : 'delete'](d.key);
      if (row.open) draw();
    });
  });
}

// Draws the section for the current screen width; call again when the width changes.
export function drawDepartments(view, now, before, dates, axisLabel) {
  const box = view.querySelector('[data-dept-view]');
  if (!box) return;
  const points = dates.map((date, i) => ({ label: mediumDate(date), axisLabel: axisLabel({ date }, i) }));
  if (phone()) drawPhone(box, now, before, points);
  else drawWide(box, now, points);
}
