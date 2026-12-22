// Trends: daily gallons and sales with a 7-day average, fuel by grade, averages by day of
// the week, and month over month.

import * as calc from '../calc.js';
import { fmt, esc, shortDate, mediumDate, monthLabel, statTile, deltaLine } from '../ui.js';
import { drawColumns, keepSized } from './charts.js';
import { departmentTrends, departmentSection, drawDepartments } from './itemtrends.js';

const RANGES = [['30', '30 days'], ['90', '90 days'], ['365', '12 months'], ['all', 'All']];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
let range = '90';
let gradeKey = 'regular';
let stopResize = null;

// The grades as the owner says them: mid-grade is "Plus" at the pump.
const GRADE_NAMES = { regular: 'Regular', mid: 'Plus', premium: 'Premium', diesel: 'Diesel' };
const gradeName = (key) => GRADE_NAMES[key] || key;
const SHORT = { regular: 'Reg', mid: 'Plus', premium: 'Prem', diesel: 'Dsl' };

const weekday = (date) => new Date(`${date}T12:00:00Z`).getUTCDay();

function dailyRows(days, settings, from, to) {
  const costsByDate = calc.tankCosts(days, settings);
  const rows = [];
  for (let d = from; d <= to; d = calc.addDays(d, 1)) {
    const day = days[d];
    if (!day) { rows.push({ date: d, entered: false }); continue; }
    const s = calc.summarizeDay(day, settings);
    const margin = calc.dayMargin(day, calc.gradeCosts(costsByDate[d], settings));
    const grades = Object.fromEntries(margin.grades.map((g) => [g.key, { gallons: g.gallons, amount: g.amount, profit: g.profit }]));
    rows.push({ date: d, entered: true, gallons: s.fuelGallons, sales: s.totalSales, inside: s.insideAmount, fuelProfit: margin.profit, overShort: s.overShort, grades });
  }
  // 7-day average over the days entered in each trailing week.
  rows.forEach((r, i) => {
    const week = rows.slice(Math.max(0, i - 6), i + 1).filter((w) => w.entered);
    r.avgGallons = week.length >= 3 ? week.reduce((a, w) => a + w.gallons, 0) / week.length : null;
    r.avgSales = week.length >= 3 ? week.reduce((a, w) => a + w.sales, 0) / week.length : null;
    r.avgInside = week.length >= 3 ? week.reduce((a, w) => a + w.inside, 0) / week.length : null;
    r.avgGrade = Object.fromEntries(calc.GRADES.map((g) => [g.key, week.length >= 3 ? week.reduce((a, w) => a + (w.grades[g.key]?.gallons || 0), 0) / week.length : null]));
  });
  return rows;
}

// Per-grade figures over the days entered: gallons a day, share, average price and profit.
function gradeTotals(rows) {
  const entered = rows.filter((r) => r.entered);
  const allGallons = entered.reduce((a, r) => a + calc.GRADES.reduce((b, g) => b + (r.grades[g.key]?.gallons || 0), 0), 0);
  return Object.fromEntries(calc.GRADES.map((g) => {
    const lines = entered.map((r) => r.grades[g.key] || { gallons: 0, amount: 0, profit: null });
    const gallons = lines.reduce((a, l) => a + l.gallons, 0);
    const amount = lines.reduce((a, l) => a + l.amount, 0);
    const known = lines.filter((l) => l.profit != null && l.gallons > 0);
    const knownGallons = known.reduce((a, l) => a + l.gallons, 0);
    const profit = known.reduce((a, l) => a + l.profit, 0);
    return [g.key, {
      gallons,
      perDay: entered.length ? gallons / entered.length : null,
      share: allGallons ? gallons / allGallons : null,
      price: gallons ? amount / gallons : null,
      profit: known.length ? profit : null,
      perGallon: knownGallons ? profit / knownGallons : null,
      partial: known.length < lines.filter((l) => l.gallons > 0).length,
    }];
  }));
}

function totals(rows) {
  const entered = rows.filter((r) => r.entered);
  const sum = (k) => entered.reduce((a, r) => a + (r[k] || 0), 0);
  const profitRows = entered.filter((r) => r.fuelProfit != null);
  const profitGallons = profitRows.reduce((a, r) => a + r.gallons, 0);
  return {
    days: entered.length,
    gallonsPerDay: entered.length ? sum('gallons') / entered.length : null,
    salesPerDay: entered.length ? sum('sales') / entered.length : null,
    insidePerDay: entered.length ? sum('inside') / entered.length : null,
    profitPerGallon: profitGallons ? profitRows.reduce((a, r) => a + r.fuelProfit, 0) / profitGallons : null,
  };
}

function axisEvery(rows) {
  const n = rows.length;
  if (n <= 31) return (r, i) => (i % 7 === 0 ? shortDate(r.date) : '');
  if (n <= 120) return (r) => (r.date.endsWith('-01') || r.date.endsWith('-15') ? shortDate(r.date) : '');
  return (r) => (r.date.endsWith('-01') ? fmt.date(r.date, { month: 'short' }) : '');
}

function tableView(rows, title, key, avgKey, money) {
  const show = (v) => (v == null ? '—' : money ? fmt.money(v) : fmt.number(v));
  return `<details class="details chart__table"><summary>Show as table</summary>
    <div class="table-wrap"><table class="table">
      <thead><tr><th>Date</th><th class="num">${title}</th><th class="num">7-day average</th></tr></thead>
      <tbody>${rows.filter((r) => r.entered).slice().reverse().map((r) => `<tr><td>${mediumDate(r.date)}</td>
        <td class="num">${show(r[key])}</td>
        <td class="num">${show(r[avgKey])}</td></tr>`).join('')}</tbody>
    </table></div></details>`;
}

export function renderTrends(ctx) {
  const { settings, days } = ctx;
  stopResize?.();
  const dates = Object.keys(days).sort();
  const today = calc.todayInNewYork();
  if (!dates.length) {
    ctx.view.innerHTML = `${ctx.banner()}<header class="page-head"><div><p class="eyebrow">Money</p><h1>Trends</h1></div></header>
      <section class="card"><p class="empty">Trends appear once a few days are entered.</p></section>`;
    return;
  }
  const last = dates.at(-1);
  const first = range === 'all' ? dates[0] : calc.addDays(last, -(Number(range) - 1));
  const from = first < dates[0] ? dates[0] : first;
  const rows = dailyRows(days, settings, from, last);
  const span = calc.daysBetween(from, last) + 1;
  const previousRows = range === 'all' ? [] : dailyRows(days, settings, calc.addDays(from, -span), calc.addDays(from, -1));
  const now = totals(rows);
  const before = previousRows.some((r) => r.entered) ? totals(previousRows) : null;
  const byGrade = gradeTotals(rows);
  // Only days with a daily report count, like the rest of the page: the register also has a
  // few test sales from before the station opened.
  const registerDays = Object.fromEntries(dates.filter((d) => ctx.cmdr?.days?.[d]).map((d) => [d, ctx.cmdr.days[d]]));
  const itemsNow = departmentTrends(registerDays, rows.map((r) => r.date));
  const itemsBefore = before ? departmentTrends(registerDays, previousRows.map((r) => r.date)) : null;
  const byGradeBefore = before ? gradeTotals(previousRows) : null;

  // Day-of-week averages.
  const byWeekday = WEEKDAYS.map((label, i) => {
    const list = rows.filter((r) => r.entered && weekday(r.date) === i);
    return {
      label,
      days: list.length,
      gallons: list.length ? list.reduce((a, r) => a + r.gallons, 0) / list.length : null,
      inside: list.length ? list.reduce((a, r) => a + r.inside, 0) / list.length : null,
    };
  });

  // Month over month (all months with data).
  const months = [...new Set(dates.map((d) => d.slice(0, 7)))].reverse().slice(0, 13);
  const monthRows = months.map((m) => {
    const { start, end } = calc.monthBounds(m);
    const monthDaily = dailyRows(days, settings, start, end > today ? today : end);
    const t = totals(monthDaily);
    const g = gradeTotals(monthDaily);
    const entered = dates.filter((d) => d >= start && d <= end).map((d) => calc.summarizeDay(days[d], settings));
    return {
      month: m, ...t,
      gallons: entered.reduce((a, s) => a + s.fuelGallons, 0),
      sales: entered.reduce((a, s) => a + s.totalSales, 0),
      inside: entered.reduce((a, s) => a + s.insideAmount, 0),
      overShort: entered.reduce((a, s) => a + (s.overShort || 0), 0),
      grades: g,
    };
  });
  const change = (a, b) => (a == null || b == null || !b ? '' : `<span class="muted">${a >= b ? '▲' : '▼'} ${fmt.number(Math.abs((a - b) / b) * 100, 1)}%</span>`);

  ctx.view.innerHTML = `
    ${ctx.banner()}
    <header class="page-head">
      <div><p class="eyebrow">Money</p><h1>Trends</h1></div>
      <div class="segmented" role="group" aria-label="Time range">
        ${RANGES.map(([key, label]) => `<button class="segmented__btn${key === range ? ' is-on' : ''}" type="button" data-range="${key}" aria-pressed="${key === range}">${label}</button>`).join('')}
      </div>
    </header>

    <section class="card">
      <div class="card__head">
        <h2 class="card__title">${mediumDate(from)} – ${mediumDate(last)}</h2>
        <span class="muted">${now.days} day${now.days === 1 ? '' : 's'} entered${before ? ' · compared with the period before' : ''}</span>
      </div>
      <div class="tiles">
        ${statTile('Gallons a day', fmt.number(now.gallonsPerDay == null ? null : Math.round(now.gallonsPerDay)), before ? deltaLine(now.gallonsPerDay, before.gallonsPerDay, true, 'vs the period before') : '')}
        ${statTile('Sales a day', fmt.moneyCompact(now.salesPerDay), before ? deltaLine(now.salesPerDay, before.salesPerDay, true, 'vs the period before') : '')}
        ${statTile('Inside sales a day', fmt.moneyCompact(now.insidePerDay), before ? deltaLine(now.insidePerDay, before.insidePerDay, true, 'vs the period before') : '')}
        ${statTile('Fuel profit a gallon', now.profitPerGallon == null ? '—' : fmt.cents(now.profitPerGallon), before && before.profitPerGallon != null && now.profitPerGallon != null ? `<p class="tile__delta tile__delta--${now.profitPerGallon >= before.profitPerGallon ? 'up' : 'down'}">${fmt.cents(now.profitPerGallon - before.profitPerGallon)} vs before</p>` : '')}
      </div>
    </section>

    <section class="card">
      <h2 class="card__title">Fuel gallons by day</h2>
      <div class="chart-legend"><span class="key key--col"></span>Gallons that day <span class="key key--line"></span>7-day average</div>
      <div data-chart="gallons"></div>
      ${tableView(rows, 'Gallons', 'gallons', 'avgGallons', false)}
    </section>

    <section class="card">
      <h2 class="card__title">Total sales by day</h2>
      <div class="chart-legend"><span class="key key--col"></span>Sales that day <span class="key key--line"></span>7-day average</div>
      <div data-chart="sales"></div>
      ${tableView(rows, 'Total sales', 'sales', 'avgSales', true)}
    </section>

    <section class="card">
      <h2 class="card__title">Item sales by day</h2>
      <p class="card__hint">Inside sales only: no fuel, bottle deposits or sales tax.</p>
      <div class="chart-legend"><span class="key key--col"></span>Item sales that day <span class="key key--line"></span>7-day average</div>
      <div data-chart="inside"></div>
      ${tableView(rows, 'Item sales', 'inside', 'avgInside', true)}
    </section>

    ${departmentSection(itemsNow, itemsBefore)}

    <section class="card">
      <div class="card__head">
        <h2 class="card__title">Fuel by grade</h2>
        <span class="muted">${now.days} day${now.days === 1 ? '' : 's'} entered${byGradeBefore ? ' · change vs the period before' : ''}</span>
      </div>
      <div class="table-wrap"><table class="table">
        <thead><tr><th>Grade</th><th class="num">Gallons</th><th class="num">Gallons / day</th><th class="num">Share</th><th class="num">Avg price / gal</th><th class="num">Profit / gal</th><th class="num">Fuel profit</th></tr></thead>
        <tbody>${calc.GRADES.map((g) => {
          const t = byGrade[g.key];
          const b = byGradeBefore?.[g.key];
          return `<tr>
            <td><button class="link link--button" type="button" data-grade="${g.key}">${esc(gradeName(g.key))}</button></td>
            <td class="num">${fmt.number(Math.round(t.gallons))}</td>
            <td class="num">${t.perDay == null ? '—' : fmt.number(Math.round(t.perDay))}${b ? `<br>${change(t.perDay, b.perDay)}` : ''}</td>
            <td class="num">${t.share == null ? '—' : `${fmt.number(t.share * 100, 1)}%`}</td>
            <td class="num">${fmt.ppg(t.price)}</td>
            <td class="num">${t.perGallon == null ? '—' : fmt.cents(t.perGallon)}${b?.perGallon != null && t.perGallon != null ? `<br><span class="muted">${t.perGallon >= b.perGallon ? '▲' : '▼'} ${fmt.cents(Math.abs(t.perGallon - b.perGallon))}</span>` : ''}</td>
            <td class="num">${t.profit == null ? '—' : `${fmt.money(t.profit)}${t.partial ? '*' : ''}`}</td>
          </tr>`;
        }).join('')}</tbody>
      </table></div>
      ${calc.GRADES.some((g) => byGrade[g.key].partial) ? '<p class="muted">* Some days have no fuel cost for that grade yet, so its profit leaves them out. Enter delivery prices on <a href="#/deliveries">Fuel deliveries</a>.</p>' : ''}

      <div class="card__head chart-head">
        <h3 class="card__sub">${esc(gradeName(gradeKey))} gallons by day</h3>
        <div class="segmented" role="group" aria-label="Fuel grade">
          ${calc.GRADES.map((g) => `<button class="segmented__btn${g.key === gradeKey ? ' is-on' : ''}" type="button" data-grade="${g.key}" aria-pressed="${g.key === gradeKey}">${esc(g.key === 'mid' ? 'Plus' : gradeName(g.key))}</button>`).join('')}
        </div>
      </div>
      <div class="chart-legend"><span class="key key--col"></span>Gallons that day <span class="key key--line"></span>7-day average</div>
      <div data-chart="grade"></div>
      <details class="details chart__table"><summary>Show as table</summary>
        <div class="table-wrap"><table class="table">
          <thead><tr><th>Date</th>${calc.GRADES.map((g) => `<th class="num">${esc(g.key === 'mid' ? 'Plus' : gradeName(g.key))}</th>`).join('')}</tr></thead>
          <tbody>${rows.filter((r) => r.entered).slice().reverse().map((r) => `<tr><td>${mediumDate(r.date)}</td>${calc.GRADES.map((g) => `<td class="num">${fmt.number(Math.round(r.grades[g.key]?.gallons || 0))}</td>`).join('')}</tr>`).join('')}</tbody>
        </table></div>
      </details>
    </section>

    <div class="grid-2">
      <section class="card">
        <h2 class="card__title">Average gallons by day of the week</h2>
        <div data-chart="weekday-gallons"></div>
        <details class="details chart__table"><summary>Show as table</summary>
          <table class="table"><tbody>${byWeekday.map((w) => `<tr><td>${w.label}</td><td class="num">${w.gallons == null ? '—' : fmt.number(Math.round(w.gallons))}</td><td class="num muted">${w.days} days</td></tr>`).join('')}</tbody></table>
        </details>
      </section>
      <section class="card">
        <h2 class="card__title">Average inside sales by day of the week</h2>
        <div data-chart="weekday-inside"></div>
        <details class="details chart__table"><summary>Show as table</summary>
          <table class="table"><tbody>${byWeekday.map((w) => `<tr><td>${w.label}</td><td class="num">${w.inside == null ? '—' : fmt.money(w.inside)}</td><td class="num muted">${w.days} days</td></tr>`).join('')}</tbody></table>
        </details>
      </section>
    </div>

    <section class="card">
      <h2 class="card__title">Month over month</h2>
      <div class="table-wrap"><table class="table">
        <thead><tr><th>Month</th><th class="num">Days</th><th class="num">Gallons</th><th class="num">Gallons / day</th><th class="num">Total sales</th><th class="num">Sales / day</th><th class="num">Inside sales</th><th class="num">Fuel profit / gal</th><th class="num">Cash over/short</th></tr></thead>
        <tbody>${monthRows.map((m, i) => {
          const prev = monthRows[i + 1];
          return `<tr>
            <td><a class="link" href="#/profit/${m.month}">${esc(monthLabel(m.month))}</a></td>
            <td class="num">${m.days}</td>
            <td class="num">${fmt.number(Math.round(m.gallons))}</td>
            <td class="num">${fmt.number(m.gallonsPerDay == null ? null : Math.round(m.gallonsPerDay))}<br>${change(m.gallonsPerDay, prev?.gallonsPerDay)}</td>
            <td class="num">${fmt.money(m.sales)}</td>
            <td class="num">${fmt.money(m.salesPerDay)}<br>${change(m.salesPerDay, prev?.salesPerDay)}</td>
            <td class="num">${fmt.money(m.inside)}</td>
            <td class="num">${m.profitPerGallon == null ? '—' : fmt.cents(m.profitPerGallon)}</td>
            <td class="num">${fmt.signedMoney(Math.round(m.overShort * 100) / 100)}</td>
          </tr>`;
        }).join('')}</tbody>
      </table></div>
      <p class="muted">Per-day figures average the days entered, so a month that's only partly entered still compares fairly. Changes are against the month before.</p>

      <h3 class="card__sub">Gallons a day by grade</h3>
      <div class="table-wrap"><table class="table">
        <thead><tr><th>Month</th>${calc.GRADES.map((g) => `<th class="num">${esc(g.key === 'mid' ? 'Plus' : gradeName(g.key))}</th>`).join('')}<th class="num">Profit / gal by grade</th></tr></thead>
        <tbody>${monthRows.map((m, i) => {
          const prev = monthRows[i + 1];
          return `<tr>
            <td>${esc(monthLabel(m.month))}</td>
            ${calc.GRADES.map((g) => `<td class="num">${m.grades[g.key].perDay == null ? '—' : fmt.number(Math.round(m.grades[g.key].perDay))}<br>${change(m.grades[g.key].perDay, prev?.grades[g.key].perDay)}</td>`).join('')}
            <td class="num muted">${calc.GRADES.map((g) => `${SHORT[g.key]} ${m.grades[g.key].perGallon == null ? '—' : fmt.cents(m.grades[g.key].perGallon)}`).join(' · ')}</td>
          </tr>`;
        }).join('')}</tbody>
      </table></div>
    </section>`;

  const label = axisEvery(rows);
  const daily = (key, avgKey, money) => rows.map((r, i) => ({
    label: mediumDate(r.date),
    axisLabel: label(r, i),
    value: r.entered ? r[key] : null,
    line: r[avgKey],
    tip: r.entered
      ? [['that day', money ? fmt.money(r[key]) : `${fmt.number(Math.round(r[key]))} gal`], ...(r[avgKey] != null ? [['7-day average', money ? fmt.money(r[avgKey]) : `${fmt.number(Math.round(r[avgKey]))} gal`]] : [])]
      : [['', 'Not entered']],
  }));
  const weekly = (key, money) => byWeekday.map((w) => ({
    label: `${w.label} (${w.days} days)`, axisLabel: w.label, value: w[key],
    tip: [['average', w[key] == null ? '—' : money ? fmt.money(w[key]) : `${fmt.number(Math.round(w[key]))} gal`]],
  }));
  const gradeDaily = rows.map((r, i) => {
    const v = r.entered ? r.grades[gradeKey]?.gallons || 0 : null;
    const avg = r.avgGrade?.[gradeKey];
    return {
      label: mediumDate(r.date),
      axisLabel: label(r, i),
      value: v,
      line: avg,
      tip: r.entered
        ? [['that day', `${fmt.number(Math.round(v))} gal`], ...(avg != null ? [['7-day average', `${fmt.number(Math.round(avg))} gal`]] : [])]
        : [['', 'Not entered']],
    };
  });
  const draws = [
    () => drawColumns(ctx.view.querySelector('[data-chart="gallons"]'), daily('gallons', 'avgGallons', false)),
    () => drawColumns(ctx.view.querySelector('[data-chart="grade"]'), gradeDaily),
    () => drawColumns(ctx.view.querySelector('[data-chart="sales"]'), daily('sales', 'avgSales', true), { money: true }),
    () => drawColumns(ctx.view.querySelector('[data-chart="inside"]'), daily('inside', 'avgInside', true), { money: true }),
    () => drawDepartments(ctx.view, itemsNow, itemsBefore, rows.map((r) => r.date), label),
    () => drawColumns(ctx.view.querySelector('[data-chart="weekday-gallons"]'), weekly('gallons', false), { height: 180, strong: true }),
    () => drawColumns(ctx.view.querySelector('[data-chart="weekday-inside"]'), weekly('inside', true), { height: 180, money: true, strong: true }),
  ];
  draws.forEach((d) => d());
  stopResize = keepSized(draws);

  ctx.view.querySelectorAll('[data-grade]').forEach((button) => {
    button.addEventListener('click', () => {
      gradeKey = button.dataset.grade;
      const y = window.scrollY;
      renderTrends(ctx);
      window.scrollTo(0, y);
    });
  });
  ctx.view.querySelectorAll('[data-range]').forEach((button) => {
    button.addEventListener('click', () => {
      range = button.dataset.range;
      renderTrends(ctx);
    });
  });
}
