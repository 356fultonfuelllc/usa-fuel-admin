// Register sales report: a printable stand-in for the register's daily Z tapes, for the lottery
// or any agency that asks for them. Fuel sales, merchandise sales, customer count and every item
// sold, for any dates. Everything comes from the register's own closed days (ctx.cmdr), never
// from what was typed into a daily report, and each day carries its register closing number.

import * as calc from '../calc.js';
import { fmt, esc, pill, field, selectField, mediumDate, longDate, setPrintTitle } from '../ui.js';
import { periodLabel } from './salestax.js';
import { bookKey } from './soldtoday.js';
import { loadTape, tapeGaps } from '../ztape.js';

const NY = 'America/New_York';
const FUEL = [['reg', 'regular'], ['mid', 'mid'], ['prem', 'premium'], ['dsl', 'diesel']];
const NOT_MERCHANDISE = new Set(['fuel', 'manual_fuel', 'bottle']);
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const cents = (v) => Math.round(num(v) * 100) / 100;
const add = (list, f) => list.reduce((t, x) => t + num(f(x)), 0);
const time = (iso) => new Date(iso).toLocaleTimeString('en-US', { timeZone: NY, hour: 'numeric', minute: '2-digit' });
const nyDate = (iso) => new Date(iso).toLocaleDateString('en-CA', { timeZone: NY });
const dateYear = (d) => fmt.date(d, { month: 'short', day: 'numeric', year: 'numeric' });
const gal = (v) => fmt.number(v, 1);

// A UPC as printed on the package; short codes typed at the register lose their padding.
export function upcLabel(upc) {
  const [code, modifier] = String(upc || '').split('-');
  const text = /^0{6}/.test(code) ? code.replace(/^0+/, '') : code.replace(/^00(?=\d{12}$)/, '');
  return Number(modifier) ? `${text}-${modifier}` : text;
}

// One closed register day, with its items. `itemGap` is merchandise less the items: above zero
// was rung on a department key with no item; below zero is an item the register counted as fuel.
export function registerDay(date, data, items) {
  const depts = data.departments || [];
  const category = (key) => cents(add(depts.filter((d) => d.category === key), (d) => d.sales));
  const grades = FUEL.map(([code, key]) => ({ key, gallons: num(data.fuel?.[code]?.gallons), sales: num(data.fuel?.[code]?.sales) }));
  const manualFuel = category('manual_fuel');
  const fuelSales = cents(add(grades, (g) => g.sales) + manualFuel);
  const merchDepts = depts.filter((d) => !NOT_MERCHANDISE.has(d.category));
  const merchandise = cents(add(merchDepts, (d) => d.sales));
  const deposits = category('bottle');
  const tax = cents(data.sales_tax);
  const itemSales = cents(add(items, (i) => i.sales));
  const total = cents(fuelSales + merchandise + deposits + tax);
  return {
    date, items, grades, manualFuel, fuelSales, merchDepts, merchandise, deposits, tax, itemSales, total,
    gallons: add(grades, (g) => g.gallons),
    customers: num(data.customer_count),
    itemGap: cents(merchandise - itemSales),
    seq: data.period?.seq || '', begin: data.period?.begin || null, end: data.period?.end || null,
    ties: data.commander_total == null || Math.abs(total - num(data.commander_total)) < 0.005,
  };
}

// Every closed day in the range. The register also has test sales from before the station
// opened; the first daily report marks the opening.
export function registerDays(ctx, from, to) {
  const opened = Object.keys(ctx.days).sort()[0];
  const items = new Map();
  for (const i of ctx.cmdr?.items || []) {
    if (i.business_date < from || i.business_date > to) continue;
    if (!items.has(i.business_date)) items.set(i.business_date, []);
    items.get(i.business_date).push(i);
  }
  return Object.keys(ctx.cmdr?.days || {}).filter((d) => opened && d >= opened && d >= from && d <= to).sort()
    .map((d) => {
      const row = ctx.cmdr.days[d];
      const day = registerDay(d, row.data || {}, items.get(d) || []);
      // The item list must be complete: as many lines, and as much money, as the register sent.
      day.itemsComplete = (row.items_count == null || day.items.length === num(row.items_count)) && (row.items_total == null || Math.abs(day.itemSales - num(row.items_total)) < 0.005);
      return day;
    });
}

export function registerTotals(list) {
  const depts = new Map();
  for (const day of list) for (const d of day.merchDepts) {
    const t = depts.get(String(d.number)) || { units: 0, sales: 0 };
    depts.set(String(d.number), { name: d.name, units: t.units + num(d.items), sales: t.sales + num(d.sales) });
  }
  const sum = (key) => cents(add(list, (d) => d[key]));
  return {
    days: list.length,
    customers: add(list, (d) => d.customers),
    gallons: add(list, (d) => d.gallons),
    grades: FUEL.map(([, key], i) => ({ key, gallons: add(list, (d) => d.grades[i].gallons), sales: cents(add(list, (d) => d.grades[i].sales)) })),
    manualFuel: sum('manualFuel'), fuelSales: sum('fuelSales'), merchandise: sum('merchandise'),
    deposits: sum('deposits'), tax: sum('tax'), total: sum('total'), itemSales: sum('itemSales'),
    noItem: cents(add(list, (d) => Math.max(0, d.itemGap))),
    asFuel: cents(add(list, (d) => Math.max(0, -d.itemGap))),
    depts: [...depts.values()].filter((d) => d.units || Math.abs(d.sales) > 0.004).sort((a, b) => b.sales - a.sales),
  };
}

// One row per item for the whole list of days, best seller first.
export function itemTotals(list) {
  const rows = new Map();
  for (const day of list) for (const i of day.items) {
    const t = rows.get(i.upc) || { upc: i.upc, name: '', units: 0, sales: 0 };
    rows.set(i.upc, { upc: i.upc, name: i.description || t.name, units: t.units + num(i.units), sales: t.sales + num(i.sales) });
  }
  return [...rows.values()].map((r) => ({ ...r, sales: cents(r.sales) })).sort((a, b) => b.sales - a.sales || a.upc.localeCompare(b.upc));
}

// Register closings that never became a day (an extra close minutes after the first one, say).
export function skippedClosings(days, from, to) {
  const list = Object.keys(days).sort().map((date) => ({ ...days[date].data?.period, date })).filter((p) => p.seq && p.begin && p.end);
  const out = [];
  for (let i = 1; i < list.length; i += 1) {
    const [a, b] = [list[i - 1], list[i]];
    if (Number(b.seq) <= Number(a.seq) + 1) continue;
    const day = nyDate(a.end);
    if (day < from || day > to) continue;
    const first = Number(a.seq) + 1;
    const last = Number(b.seq) - 1;
    out.push({ first, last, from: a.end, to: b.begin, dates: [list[i - 1].date, list[i].date] });
  }
  return out;
}

// Names and departments from the register's price book, loaded once per item.
const book = new Map();
let departments = {};
async function loadBook(store, upcs) {
  const wanted = upcs.filter((u) => !book.has(bookKey(u)));
  if (!wanted.length || !store?.priceBookFor) return false;
  const found = await store.priceBookFor([...new Set(wanted.map((u) => String(u).split('-')[0]))]);
  departments = { ...departments, ...found.departments };
  for (const u of wanted) book.set(bookKey(u), found.items.get(bookKey(u)) || null);
  return true;
}
const itemName = (i) => i.name || i.description || book.get(bookKey(i.upc))?.name || '';
const nameHtml = (i) => (itemName(i) ? esc(itemName(i)) : '<em>No name in the register</em>');
const deptName = (upc) => { const d = book.get(bookKey(upc))?.dept; return d == null ? '' : departments[String(d)] || `Dept ${d}`; };

// The lines that take the item list to the register's merchandise figure.
function tieRows(itemSales, noItem, asFuel, merchandise, span) {
  const row = (label, amount, tag = 'td') => `<tr><${tag} colspan="${span}">${label}</${tag}><${tag} class="num">${fmt.money(amount)}</${tag}></tr>`;
  if (!noItem && !asFuel) return row('Merchandise sales', merchandise, 'th');
  return row('All items', itemSales, 'th')
    + (noItem ? row('Rung on a department key, no item scanned', noItem) : '')
    + (asFuel ? row('Less: item the register counted as manual fuel', -asFuel) : '')
    + row('Merchandise sales', merchandise, 'th');
}

function periodItemsHtml(list, t) {
  const rows = itemTotals(list);
  return `<div class="table-wrap"><table class="table table--report regrep__items">
      <thead><tr><th>UPC</th><th>Item</th><th>Department</th><th class="num">Sold</th><th class="num">Sales</th></tr></thead>
      <tbody>${rows.map((r) => `<tr><td>${esc(upcLabel(r.upc))}</td><td>${nameHtml(r)}</td><td>${esc(deptName(r.upc))}</td><td class="num">${fmt.number(r.units)}</td><td class="num">${fmt.money(r.sales)}</td></tr>`).join('')}</tbody>
      <tbody class="regrep__tie">${tieRows(t.itemSales, t.noItem, t.asFuel, t.merchandise, 4)}</tbody>
    </table></div>
    <p class="taxrep__note">${fmt.number(rows.length)} different items, ${fmt.number(add(rows, (r) => r.units))} units, biggest sales first.</p>`;
}

function dayItemsHtml(d) {
  const items = d.items.slice().sort((a, b) => num(b.sales) - num(a.sales) || String(a.upc).localeCompare(String(b.upc)));
  return `<section class="regrep__day">
    <h3>${longDate(d.date)}</h3>
    <p class="taxrep__note">${d.seq ? `Register closing ${esc(d.seq)}` : 'Register closing'}${d.begin && d.end ? ` · ${mediumDate(nyDate(d.begin))} ${time(d.begin)} to ${mediumDate(nyDate(d.end))} ${time(d.end)}` : ''}</p>
    <p class="regrep__sums"><span>Customers <strong>${fmt.number(d.customers)}</strong></span><span>Fuel <strong>${fmt.money(d.fuelSales)}</strong> (${gal(d.gallons)} gal)</span><span>Merchandise <strong>${fmt.money(d.merchandise)}</strong></span><span>Tax and deposits <strong>${fmt.money(cents(d.tax + d.deposits))}</strong></span><span>Total <strong>${fmt.money(d.total)}</strong></span></p>
    <div class="table-wrap"><table class="table table--report regrep__items">
      <thead><tr><th>UPC</th><th>Item</th><th class="num">Sold</th><th class="num">Price</th><th class="num">Sales</th></tr></thead>
      <tbody>${items.map((i) => `<tr><td>${esc(upcLabel(i.upc))}</td><td>${nameHtml(i)}</td><td class="num">${fmt.number(num(i.units))}</td><td class="num">${fmt.money(num(i.price))}</td><td class="num">${fmt.money(num(i.sales))}</td></tr>`).join('')}</tbody>
      <tbody class="regrep__tie">${tieRows(d.itemSales, Math.max(0, d.itemGap), Math.max(0, -d.itemGap), d.merchandise, 4)}</tbody>
    </table></div>
  </section>`;
}

export function renderRegisterSales(ctx, fromParam, toParam, modeParam) {
  const { facility } = ctx.settings;
  const today = calc.todayInNewYork();
  const opened = Object.keys(ctx.days).sort()[0] || today;
  const closed = Object.keys(ctx.cmdr?.days || {}).sort().at(-1) || calc.addDays(today, -1);
  const max = (a, b) => (a > b ? a : b);
  const from = fromParam || max(opened, calc.addDays(closed, -29));
  const to = toParam && toParam >= from ? toParam : (fromParam ? from : closed);
  const daily = modeParam === 'daily';
  const list = registerDays(ctx, from, to);
  const t = registerTotals(list);
  const link = (a, b, mode = daily) => `#/register-sales/${a}/${b}${mode ? '/daily' : ''}`;
  const lastMonth = calc.monthBounds(calc.previousMonth(today.slice(0, 7)));
  const label = Object.fromEntries(calc.GRADES.map((g) => [g.key, g.label]));
  const perDay = (v, f) => (t.days ? `${f(v / t.days)} a day` : '');

  const have = new Set(list.map((d) => d.date));
  const missing = [];
  for (let d = max(from, opened); d <= to && d < today; d = calc.addDays(d, 1)) if (!have.has(d)) missing.push(d);
  const wrong = list.filter((d) => !d.ties || !d.itemsComplete);
  const skipped = skippedClosings(ctx.cmdr?.days || {}, from, to);
  const pct = (v, all) => (all ? `${fmt.number((v / all) * 100, 1)}%` : '');
  const some = (dates) => (dates.length > 6 ? `${dates.length} days (${dateYear(dates[0])} – ${dateYear(dates.at(-1))})` : dates.map(dateYear).join(', '));

  ctx.view.innerHTML = `
    ${ctx.banner()}
    <div class="toolbar no-print">
      <a class="btn btn--ghost" href="#/export">Back to Accountant export</a>
      <span class="toolbar__spacer"></span>
      <a class="btn btn--ghost" href="${link(max(opened, lastMonth.start), max(opened, lastMonth.end))}">Last month</a>
      <a class="btn btn--ghost" href="${link(max(opened, calc.addDays(closed, -29)), closed)}">Last 30 days</a>
      <a class="btn btn--ghost" href="${link(opened, closed)}">Since opening</a>
      <a class="btn btn--ghost" href="#/z-tapes/${from}/${to}">Z tapes</a>
      <button class="btn btn--primary" type="button" data-print>Print or save PDF</button>
    </div>
    <form class="card inline-form no-print taxrep__dates" data-range novalidate>
      <div class="fields">
        ${field({ name: 'from', label: 'From', type: 'date', value: from })}
        ${field({ name: 'to', label: 'To', type: 'date', value: to })}
        ${selectField({ name: 'mode', label: 'Items', value: daily ? 'daily' : 'total', options: [['total', 'One list for all the dates'], ['daily', 'A separate list for each day']] })}
      </div>
      <div class="button-row form-actions"><button class="btn btn--ghost" type="submit">Show</button></div>
    </form>
    ${wrong.length ? `<p class="taxrep__alert no-print">${pill('bad', 'Check')} ${some(wrong.map((d) => d.date))}: the numbers here don't add up to what the register sent. Reload the page; if this stays, don't send the report yet.</p>` : ''}

    <article class="sheet report taxrep regrep">
      <header class="report__head">
        <img src="assets/logo.webp" alt="" width="960" height="251">
        <div>
          <h1>Register sales report</h1>
          <p class="taxrep__period">${esc(periodLabel(from, to))}</p>
          <p class="muted">${esc(facility.name)} · ${esc(facility.address)}${facility.phone ? ` · ${esc(facility.phone)}` : ''}</p>
        </div>
        <div class="statement__meta">
          <p><span>Period</span>${dateYear(from)} – ${dateYear(to)}</p>
          <p><span>Days</span>${t.days}</p>
          <p><span>Prepared</span>${dateYear(today)}</p>
        </div>
      </header>
      ${missing.length ? `<p class="taxrep__alert">${pill('warn', 'Missing days')} No register closing for ${esc(some(missing))}. Those days aren't in these totals.</p>` : ''}

      <div class="report-kpis taxrep__kpis">
        <div class="report-kpi taxrep__kpi--accent"><span>Total sales</span><strong>${fmt.money(t.total)}</strong><span class="report-kpi__delta">${perDay(t.total, fmt.money)}</span></div>
        <div class="report-kpi"><span>Fuel sales</span><strong>${fmt.money(t.fuelSales)}</strong><span class="report-kpi__delta">${perDay(t.fuelSales, fmt.money)}</span></div>
        <div class="report-kpi"><span>Merchandise sales</span><strong>${fmt.money(t.merchandise)}</strong><span class="report-kpi__delta">${perDay(t.merchandise, fmt.money)}</span></div>
        <div class="report-kpi"><span>Customers</span><strong>${fmt.number(t.customers)}</strong><span class="report-kpi__delta">${perDay(t.customers, (v) => fmt.number(Math.round(v)))}</span></div>
      </div>

      <div class="taxrep__grid">
        <section>
          <h2>Fuel sales</h2>
          <table class="table table--report">
            <thead><tr><th>Grade</th><th class="num">Gallons</th><th class="num">Sales</th></tr></thead>
            <tbody>${t.grades.map((g) => `<tr><td>${esc(label[g.key] || g.key)}</td><td class="num">${gal(g.gallons)}</td><td class="num">${fmt.money(g.sales)}</td></tr>`).join('')}
              ${t.manualFuel ? `<tr><td>Manual fuel</td><td class="num">—</td><td class="num">${fmt.money(t.manualFuel)}</td></tr>` : ''}</tbody>
            <tfoot><tr><th>Total fuel</th><th class="num">${gal(t.gallons)}</th><th class="num">${fmt.money(t.fuelSales)}</th></tr></tfoot>
          </table>
          <h2>All sales</h2>
          <table class="table table--report">
            <tbody>
              <tr><td>Fuel</td><td class="num">${fmt.money(t.fuelSales)}</td></tr>
              <tr><td>Merchandise</td><td class="num">${fmt.money(t.merchandise)}</td></tr>
              <tr><td>Bottle deposits</td><td class="num">${fmt.money(t.deposits)}</td></tr>
              <tr><td>Sales tax</td><td class="num">${fmt.money(t.tax)}</td></tr>
            </tbody>
            <tfoot><tr><th>Total sales</th><th class="num">${fmt.money(t.total)}</th></tr></tfoot>
          </table>
        </section>
        <section>
          <h2>Merchandise by department</h2>
          <table class="table table--report">
            <thead><tr><th>Department</th><th class="num">Items</th><th class="num">Sales</th><th class="num">Share</th></tr></thead>
            <tbody>${t.depts.map((d) => `<tr><td>${esc(d.name)}</td><td class="num">${fmt.number(d.units)}</td><td class="num">${fmt.money(d.sales)}</td><td class="num muted">${pct(d.sales, t.merchandise)}</td></tr>`).join('')}</tbody>
            <tfoot><tr><th>Total merchandise</th><th class="num">${fmt.number(add(t.depts, (d) => d.units))}</th><th class="num">${fmt.money(t.merchandise)}</th><th></th></tr></tfoot>
          </table>
        </section>
      </div>
      <footer class="taxrep__foot">
        <p>From the register's daily closing reports (Verifone Commander). Customers are the register's own count and include fuel customers. Merchandise is before tax. This is a summary, not the register's printed tape; each day's closing number is listed so it can be checked against the register.</p>
        <p class="taxrep__brand"><strong>USA Fuel &amp; Mart</strong> · ${esc(facility.address)}</p>
      </footer>
    </article>

    ${list.length ? `<article class="sheet report taxrep taxrep--days regrep">
      ${miniHead('Daily totals', from, to)}
      <div class="table-wrap"><table class="table table--report taxrep__daytable">
        <thead><tr><th>Date</th><th>Closing</th><th>Closed</th><th class="num">Customers</th><th class="num">Gallons</th><th class="num">Fuel</th><th class="num">Merchandise</th><th class="num">Deposits</th><th class="num">Tax</th><th class="num">Total</th></tr></thead>
        <tbody>${list.map((d) => `<tr><td>${mediumDate(d.date)}</td><td>${esc(d.seq || '—')}</td><td>${d.end ? time(d.end) : '—'}</td><td class="num">${fmt.number(d.customers)}</td><td class="num">${gal(d.gallons)}</td><td class="num">${fmt.money(d.fuelSales)}</td><td class="num">${fmt.money(d.merchandise)}</td><td class="num">${fmt.money(d.deposits)}</td><td class="num">${fmt.money(d.tax)}</td><td class="num">${fmt.money(d.total)}</td></tr>`).join('')}</tbody>
        <tfoot><tr><th>${t.days} day${t.days === 1 ? '' : 's'}</th><th></th><th></th><th class="num">${fmt.number(t.customers)}</th><th class="num">${gal(t.gallons)}</th><th class="num">${fmt.money(t.fuelSales)}</th><th class="num">${fmt.money(t.merchandise)}</th><th class="num">${fmt.money(t.deposits)}</th><th class="num">${fmt.money(t.tax)}</th><th class="num">${fmt.money(t.total)}</th></tr></tfoot>
      </table></div>
      ${skipped.map((s, i) => `<p class="taxrep__note" data-skipped="${i}">Register closing${s.first === s.last ? ` ${s.first}` : `s ${s.first}–${s.last}`} (${mediumDate(nyDate(s.from))}, ${time(s.from)} to ${time(s.to)}) ${s.first === s.last ? "isn't" : "aren't"} in this report.</p>`).join('')}
    </article>

    <article class="sheet report taxrep taxrep--days regrep">
      ${miniHead(daily ? 'Items sold each day' : 'Every item sold', from, to)}
      ${daily ? list.map(dayItemsHtml).join('') : periodItemsHtml(list, t)}
    </article>` : `<section class="card"><p class="empty">No register closings between ${longDate(from)} and ${longDate(to)}.</p></section>`}`;

  setPrintTitle('Register Sales Report', `${from} to ${to}`);
  ctx.view.querySelector('[data-print]').addEventListener('click', () => window.print());
  ctx.view.querySelector('[data-range]').addEventListener('submit', (event) => {
    event.preventDefault();
    const f = event.target.elements;
    if (!f.from.value || !f.to.value) return;
    const [a, b] = [f.from.value, f.to.value].sort();
    location.hash = link(a, b, f.mode.value === 'daily');
  });

  // The register's running total shows whether a skipped closing had any sales.
  if (ctx.store?.registerFile) skipped.forEach(async (s, i) => {
    try {
      const [gap] = tapeGaps(await Promise.all(s.dates.map((d) => loadTape(ctx.store, d, ctx.cmdr.days[d].pulled_at || ''))));
      const el = ctx.view.querySelector(`[data-skipped="${i}"]`);
      if (el && gap) el.append(gap.amount ? ` The register's running total went up ${fmt.money(gap.amount)} in between.` : " Nothing was sold in it: the register's running total is the same before and after.");
    } catch (err) { console.warn('Skipped closing not checked:', err.message); }
  });

  // Departments, and names the register left blank, come from the price book.
  const here = location.hash;
  loadBook(ctx.store, itemTotals(list).map((r) => r.upc))
    .then((loaded) => { if (loaded && location.hash === here) renderRegisterSales(ctx, fromParam, toParam, modeParam); })
    .catch((err) => console.warn('Price book not loaded for the report:', err.message));
}

const miniHead = (title, from, to) => `<header class="taxrep__minihead">
        <img src="assets/logo.webp" alt="" width="960" height="251">
        <h2>Register sales report · ${title}</h2>
        <p class="muted">${esc(periodLabel(from, to))}</p>
      </header>`;
