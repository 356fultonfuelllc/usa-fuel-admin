// Z tapes: the register's closed days, laid out like its printed tapes, one per day, for any
// dates. Built from the register's own closing files (see ztape.js), and marked as copies.

import * as calc from '../calc.js';
import { fmt, esc, pill, field, mediumDate, setPrintTitle } from '../ui.js';
import { loadTape, tapeGaps } from '../ztape.js';
import { upcLabel } from './registersales.js';

const NY = 'America/New_York';
const AT_ONCE = 4; // days downloaded at the same time, seven files each
const money = (v) => fmt.money(v);
const when = (iso) => (iso ? new Date(iso).toLocaleString('en-US', { timeZone: NY, month: '2-digit', day: '2-digit', year: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' }) : '—');
const max = (a, b) => (a > b ? a : b);
let latest = 0; // the newest visit; an older one still downloading stops

export const closingsText = (g) => (g.first === g.last ? `Closing ${g.first}` : `Closings ${g.first}–${g.last}`);

function table(title, heads, rows, total) {
  const cells = (row, tag) => row.map((v, i) => `<${i ? tag : (tag === 'th' ? 'th' : 'td')}${i ? ' class="num"' : ''}>${v}</${i ? tag : (tag === 'th' ? 'th' : 'td')}>`).join('');
  return `<section class="ztape__part"><h3>${title}</h3><table>
    ${heads ? `<thead><tr>${cells(heads, 'th')}</tr></thead>` : ''}
    <tbody>${rows.map((r) => `<tr>${cells(r, 'td')}</tr>`).join('')}</tbody>
    ${total ? `<tfoot><tr>${cells(total, 'th')}</tr></tfoot>` : ''}
  </table></section>`;
}

export function tapeHtml(t, facility) {
  const n = fmt.number;
  const names = { insideSales: 'Inside', outsideSales: 'At the pump', overallSales: 'All sales' };
  return `<article class="sheet ztape">
    <header class="ztape__head">
      <h2>${esc(facility.name)}</h2>
      <p>${esc(facility.address)}</p>
      <p>Register station: ${esc(t.site)}${t.siteId ? ` #${esc(t.siteId)}` : ''}</p>
      <p class="ztape__title">Z REPORT · DAILY CLOSE ${esc(t.seq)}</p>
      <p>Opened ${when(t.begin)} · Closed ${when(t.end)}</p>
      <p class="ztape__copy">Copy, printed from the register's saved closing files</p>
    </header>
    <div class="ztape__body">
      ${table('Sales', null, [['Fuel sales', money(t.fuelSales)], ['Merchandise sales*', money(t.merchSales)], ['Sales tax', money(t.salesTax)], ...(t.refundTax ? [['Tax refunded', money(-Math.abs(t.refundTax))]] : [])], ['Total sales', money(t.total)])}
      ${table('Counts', null, [['Customers', n(t.customers)], ['Items', n(t.itemCount)]])}
      ${table('Running totals', ['', 'At open', 'At close', 'Day'], t.grand.map((g) => [names[g.key], n(g.start, 2), n(g.end, 2), n(g.difference, 2)]))}
      ${table('Payments', ['', 'Count', 'Amount'], [...t.payments.map((p) => [esc(p.name), n(p.count), money(p.amount)]), ...t.refundPayments.map((p) => [`Refund ${esc(p.name)}`, n(p.count), money(-Math.abs(p.amount))])], ['Total', '', money(t.total)])}
      ${t.cards.length ? table('Cards', ['', 'Count', 'Amount'], t.cards.map((c) => [esc(c.name), n(c.count), money(c.amount)]), ['Total cards', n(t.cards.reduce((a, c) => a + c.count, 0)), money(t.cards.reduce((a, c) => a + c.amount, 0))]) : ''}
      ${table('Fuel by grade', ['', 'Sales', 'Gallons', 'Amount'], t.fuel.map((f) => [esc(f.name), n(f.count), n(f.gallons, 3), money(f.amount)]), ['Total fuel', n(t.fuelTotal.count), n(t.fuelTotal.gallons, 3), money(t.fuelTotal.amount)])}
      ${table('Departments', ['', 'Items', 'Net sales'], t.departments.map((d) => [`${esc(d.number)} ${esc(d.name)}`, n(d.items), money(d.amount)]), ['Total', '', money(t.departmentTotal)])}
      ${table('Sales tax', ['', 'Taxable', 'Not taxable', 'Tax'], t.taxes.map((x) => [`${esc(x.name)} ${n(x.rate, 3)}%`, n(x.taxable, 2), n(x.nontaxable, 2), money(x.net)]))}
      ${table('By register', ['', 'Customers', 'Sales'], t.registers.map((r) => [`Register ${esc(r.id)}${r.tickets ? `<br><small>Tickets ${esc(r.tickets[0])}–${esc(r.tickets[1])}</small>` : ''}`, n(r.customers), money(r.total)]))}
      ${table('Other activity', ['', 'Count', 'Amount'], t.controls.map((c) => [c.name, n(c.count), c.amount == null ? '' : money(c.amount)]))}
      ${t.deals.length ? table('Promos', ['', 'Count', 'Amount'], t.deals.map((d) => [esc(d.name), n(d.count), money(d.amount)])) : ''}
      ${table('Items sold', ['', 'Qty', 'Price', 'Amount'], t.items.map((i) => [`<small>${esc(upcLabel(i.upc))}</small> ${i.name ? esc(i.name) : 'NO NAME'}`, n(i.units), n(i.price, 2), n(i.amount, 2)]), ['Total items', n(t.itemUnits), '', money(t.itemTotal)]).replace('ztape__part"', 'ztape__part ztape__part--items"')}
      <p class="ztape__note">* The register's merchandise figure includes bottle deposits. Sales rung on a department key are in Departments but not in Items sold.</p>
      <p class="ztape__end">End of closing ${esc(t.seq)}</p>
    </div>
  </article>`;
}

export async function renderZTapes(ctx, fromParam, toParam) {
  const visit = latest += 1;
  const today = calc.todayInNewYork();
  const all = ctx.cmdr?.days || {};
  const opened = Object.keys(ctx.days).sort()[0] || today;
  const closed = Object.keys(all).sort().at(-1) || calc.addDays(today, -1);
  const from = fromParam || closed;
  const to = toParam && toParam >= from ? toParam : from;
  const dates = Object.keys(all).filter((d) => d >= opened && d >= from && d <= to).sort();
  const link = (a, b) => `#/z-tapes/${max(opened, a)}/${b}`;

  ctx.view.innerHTML = `
    ${ctx.banner()}
    <div class="toolbar no-print">
      <a class="btn btn--ghost" href="#/export">Back to Accountant export</a>
      <span class="toolbar__spacer"></span>
      <a class="btn btn--ghost" href="${link(closed, closed)}">Last closing</a>
      <a class="btn btn--ghost" href="${link(calc.addDays(closed, -6), closed)}">Last 7 days</a>
      <a class="btn btn--ghost" href="${link(calc.addDays(closed, -29), closed)}">Last 30 days</a>
      <a class="btn btn--ghost" href="${link(opened, closed)}">Since opening</a>
    </div>
    <header class="page-head no-print"><div><p class="eyebrow">Money</p><h1>Z tapes</h1></div></header>
    <form class="card inline-form no-print taxrep__dates" data-range novalidate>
      <div class="fields">
        ${field({ name: 'from', label: 'From', type: 'date', value: from })}
        ${field({ name: 'to', label: 'To', type: 'date', value: to })}
      </div>
      <div class="button-row form-actions"><button class="btn btn--ghost" type="submit">Show</button>
        <button class="btn btn--primary" type="button" data-print disabled>Print or save PDF</button></div>
      <p class="muted" data-status role="status"></p>
    </form>
    <div data-notes class="no-print"></div>
    <div data-tapes></div>`;
  const $ = (s) => ctx.view.querySelector(s);
  $('[data-print]').addEventListener('click', () => window.print());
  $('[data-range]').addEventListener('submit', (event) => {
    event.preventDefault();
    const f = event.target.elements;
    if (!f.from.value || !f.to.value) return;
    const [a, b] = [f.from.value, f.to.value].sort();
    location.hash = `#/z-tapes/${a}/${b}`;
  });
  setPrintTitle('Z Tapes', from === to ? from : `${from} to ${to}`);

  const status = $('[data-status]');
  if (!ctx.store?.registerFile) { status.textContent = "The register's files are only in the live dashboard, not in this test copy."; return; }
  if (!dates.length) { status.textContent = 'The register has no closings for those dates.'; return; }

  const tapes = [];
  const failed = [];
  const queue = dates.slice();
  const here = () => visit === latest && status.isConnected;
  const progress = () => { if (here()) status.textContent = `Getting tapes from the register's files: ${tapes.length + failed.length} of ${dates.length}…`; };
  progress();
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    while (queue.length && here()) {
      const date = queue.shift();
      const stamp = all[date].pulled_at || '';
      try {
        tapes.push(await loadTape(ctx.store, date, stamp).catch(() => loadTape(ctx.store, date, stamp)));
      } catch (err) {
        console.warn(`Z tape ${date}:`, err.message);
        failed.push(date);
      }
      progress();
    }
  }));
  if (!here()) return;

  tapes.sort((a, b) => a.date.localeCompare(b.date));
  failed.sort();
  const missing = [];
  for (let d = max(from, opened); d <= to && d < today; d = calc.addDays(d, 1)) if (!dates.includes(d)) missing.push(d);
  const wrong = tapes.filter((t) => t.problems.length);
  const list = (ds) => ds.map(mediumDate).join(', ');
  const note = (tone, label, body) => `<p class="taxrep__alert">${pill(tone, label)} ${body}</p>`;
  $('[data-notes]').innerHTML = [
    failed.length ? note('bad', 'Not loaded', `${esc(list(failed))}. Check the internet connection and press Show again before printing.`) : '',
    missing.length ? note('warn', 'No closing', `The register has no closing for ${esc(list(missing))}.`) : '',
    ...wrong.map((t) => note('bad', 'Check', `Closing ${esc(t.seq)} (${mediumDate(t.date)}): the register's own files don't agree on ${esc(t.problems.join(', '))}.`)),
    ...(failed.length ? [] : tapeGaps(tapes).map((g) => (g.last < g.first
      ? note('bad', 'Check', `The running total jumps by ${money(g.amount)} between closings ${esc(g.after.seq)} and ${esc(g.before.seq)}.`)
      : note(g.amount ? 'warn' : 'idle', 'Skipped number', `${closingsText(g)} ${g.first === g.last ? "isn't" : "aren't"} here. ${g.amount ? `The register's running total went up ${money(g.amount)} in between.` : "Nothing was sold: the register's running total is the same before and after."}`)))),
  ].join('');
  $('[data-tapes]').innerHTML = tapes.map((t) => tapeHtml(t, ctx.settings.facility)).join('');
  status.textContent = `${tapes.length} tape${tapes.length === 1 ? '' : 's'}, one page or more each.`;
  $('[data-print]').disabled = !tapes.length || failed.length > 0;
}

