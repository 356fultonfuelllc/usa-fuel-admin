// Sales tax report: a printable, branded summary of a month, a New York sales tax quarter or
// any dates, for the accountant. Fuel gallons and sales by grade (gasoline and diesel apart),
// inside sales split into taxable and non-taxable, and the sales tax the register collected.
// The Accountant export's "Sales tax" CSV is built from the same numbers (periodTotals).

import * as calc from '../calc.js';
import { fmt, esc, pill, field, mediumDate, longDate, monthLabel, setPrintTitle } from '../ui.js';

// Nassau County combined sales tax (4% New York State + 4.625% county and MCTD).
export const SALES_TAX_RATE = 8.625;

const num = (v) => (v === '' || v == null || !Number.isFinite(Number(v)) ? 0 : Number(v));
const round2 = (v) => Math.round(v * 100) / 100;

// Bottle deposits are collected at the register, so they're listed (not taxed). House-account
// payments are money received on accounts, not sales, so they're left out.
export const untaxedGroups = (settings) => settings.departments.filter((d) => d.type === 'passthrough' && !/house/i.test(`${d.key} ${d.label}`));

// The days in the range that have a daily report, each with its summary.
export function periodDays(ctx, from, to) {
  return Object.keys(ctx.days).filter((d) => d >= from && d <= to).sort()
    .map((date) => ({ date, day: ctx.days[date], s: calc.summarizeDay(ctx.days[date], ctx.settings) }));
}

// Totals for a list of days from periodDays. Taxable inside sales are the tax collected ÷ the
// rate, so they always agree with the tax; the rest of inside sales is non-taxable.
export function periodTotals(ctx, list) {
  const { settings } = ctx;
  const sum = (f) => round2(list.reduce((t, x) => t + (f(x) || 0), 0));
  const grades = calc.GRADES.map((g) => ({
    ...g,
    gallons: sum((x) => x.s.fuel.find((f) => f.key === g.key)?.gallons),
    sales: sum((x) => x.s.fuel.find((f) => f.key === g.key)?.amount),
  }));
  const gas = grades.filter((g) => g.key !== 'diesel');
  const diesel = grades.find((g) => g.key === 'diesel');
  const inside = sum((x) => x.s.insideAmount);
  const tax = sum((x) => x.s.tax);
  const taxable = Math.min(inside, round2(tax / (SALES_TAX_RATE / 100)));
  const untaxed = untaxedGroups(settings).map((d) => ({ ...d, amount: sum((x) => num(x.day.departments?.[d.key])) }));
  const lottery = sum((x) => x.s.lotterySales);
  const fuelSales = sum((x) => x.s.fuelAmount);
  return {
    days: list.length,
    grades,
    gasGallons: round2(gas.reduce((t, g) => t + g.gallons, 0)),
    gasSales: round2(gas.reduce((t, g) => t + g.sales, 0)),
    dieselGallons: diesel.gallons,
    dieselSales: diesel.sales,
    manualFuel: sum((x) => x.s.manualFuel),
    fuelGallons: sum((x) => x.s.fuelGallons),
    fuelSales,
    inside,
    insideGroups: settings.departments.filter((d) => (d.type || 'inside') === 'inside')
      .map((d) => ({ ...d, amount: sum((x) => num(x.day.departments?.[d.key])) })).filter((d) => d.amount),
    taxable,
    nontaxable: round2(inside - taxable),
    tax,
    untaxed,
    lottery,
    total: round2(fuelSales + inside + tax + lottery + untaxed.reduce((t, d) => t + d.amount, 0)),
  };
}

// New York sales tax quarters: Mar–May, Jun–Aug, Sep–Nov, Dec–Feb.
function quarterOf(date) {
  const [y, m] = date.split('-').map(Number);
  const startMonth = m >= 3 && m <= 5 ? 3 : m >= 6 && m <= 8 ? 6 : m >= 9 && m <= 11 ? 9 : 12;
  const startYear = m <= 2 ? y - 1 : y;
  const from = `${startYear}-${String(startMonth).padStart(2, '0')}-01`;
  const endMonth = new Date(Date.UTC(startYear, startMonth + 1, 1)).toISOString().slice(0, 7);
  return { from, to: calc.monthBounds(endMonth).end };
}

export function lastQuarter(today) {
  return quarterOf(calc.addDays(quarterOf(today).from, -1));
}

function isQuarter(from, to) {
  const q = quarterOf(from);
  return q.from === from && q.to === to;
}

export function periodLabel(from, to) {
  if (from.endsWith('-01') && calc.monthBounds(from.slice(0, 7)).end === to) return monthLabel(from.slice(0, 7));
  const year = (d) => d.slice(0, 4);
  const short = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' });
  return year(from) === year(to) ? `${short(from)} – ${short(to)}, ${year(to)}` : `${short(from)}, ${year(from)} – ${short(to)}, ${year(to)}`;
}

const gal = (v) => fmt.number(v, 1);
const dateYear = (d) => fmt.date(d, { month: 'short', day: 'numeric', year: 'numeric' });
const ppg = (sales, gallons) => (gallons ? fmt.ppg(sales / gallons) : '—');

export function renderSalesTax(ctx, fromParam, toParam) {
  const { settings } = ctx;
  const facility = settings.facility;
  const today = calc.todayInNewYork();
  const lastMonth = calc.monthBounds(calc.previousMonth(today.slice(0, 7)));
  const from = fromParam || lastMonth.start;
  const to = toParam && toParam >= from ? toParam : (fromParam ? from : lastMonth.end);
  const list = periodDays(ctx, from, to);
  const t = periodTotals(ctx, list);
  const quarter = lastQuarter(today);

  // Days in the range, up to yesterday, with no daily report.
  const yesterday = calc.addDays(today, -1);
  const missing = [];
  for (let d = from; d <= to && d <= yesterday; d = calc.addDays(d, 1)) if (!ctx.days[d]) missing.push(d);
  const missingText = missing.length > 8
    ? `${missing.length} days (${dateYear(missing[0])} – ${dateYear(missing[missing.length - 1])})`
    : missing.map(dateYear).join(', ');

  const months = [...new Set(list.map((x) => x.date.slice(0, 7)))];
  const byMonth = months.map((m) => ({ m, t: periodTotals(ctx, list.filter((x) => x.date.startsWith(m))) }));
  const dayRows = list.map((x) => ({ date: x.date, t: periodTotals(ctx, [x]) }));
  const effective = t.inside ? (t.tax / t.inside) * 100 : null;

  ctx.view.innerHTML = `
    ${ctx.banner()}
    <div class="toolbar no-print">
      <a class="btn btn--ghost" href="#/export">Back to Accountant export</a>
      <span class="toolbar__spacer"></span>
      <a class="btn btn--ghost" href="#/sales-tax/${lastMonth.start}/${lastMonth.end}">${monthLabel(lastMonth.start.slice(0, 7))}</a>
      <a class="btn btn--ghost" href="#/sales-tax/${quarter.from}/${quarter.to}">Last tax quarter</a>
      <button class="btn btn--primary" type="button" data-print>Print or save PDF</button>
    </div>
    <form class="card inline-form no-print taxrep__dates" data-range novalidate>
      <div class="fields">
        ${field({ name: 'from', label: 'From', type: 'date', value: from })}
        ${field({ name: 'to', label: 'To', type: 'date', value: to })}
      </div>
      <div class="button-row form-actions"><button class="btn btn--ghost" type="submit">Show</button></div>
    </form>

    <article class="sheet report taxrep">
      <header class="report__head">
        <img src="assets/logo.webp" alt="" width="960" height="251">
        <div>
          <h1>Sales tax report</h1>
          <p class="taxrep__period">${esc(periodLabel(from, to))}${isQuarter(from, to) ? ' <span class="taxrep__tag">NY sales tax quarter</span>' : ''}</p>
          <p class="muted">${esc(facility.name)} · ${esc(facility.address)}${facility.phone ? ` · ${esc(facility.phone)}` : ''}</p>
        </div>
        <div class="statement__meta">
          <p><span>Period</span>${dateYear(from)} – ${dateYear(to)}</p>
          <p><span>Days reported</span>${t.days}</p>
          <p><span>Prepared</span>${dateYear(today)}</p>
        </div>
      </header>

      ${missing.length ? `<p class="taxrep__alert">${pill('warn', 'Missing days')} No daily report for ${esc(missingText)}. Those days aren't in these totals.</p>` : ''}

      <div class="report-kpis taxrep__kpis">
        <div class="report-kpi taxrep__kpi--accent"><span>Sales tax collected</span><strong>${fmt.money(t.tax)}</strong><span class="report-kpi__delta">On inside sales, at ${SALES_TAX_RATE}%</span></div>
        <div class="report-kpi"><span>Taxable sales</span><strong>${fmt.money(t.taxable)}</strong><span class="report-kpi__delta">${fmt.money(t.nontaxable)} non-taxable</span></div>
        <div class="report-kpi"><span>Fuel gallons</span><strong>${fmt.number(Math.round(t.fuelGallons))}</strong><span class="report-kpi__delta">${fmt.number(Math.round(t.gasGallons))} gasoline · ${fmt.number(Math.round(t.dieselGallons))} diesel</span></div>
        <div class="report-kpi"><span>Total sales</span><strong>${fmt.money(t.total)}</strong><span class="report-kpi__delta">Including tax</span></div>
      </div>

      <div class="taxrep__grid">
        <section class="taxrep__fuel">
          <h2>Motor fuel</h2>
          <table class="table table--report">
            <thead><tr><th>Product</th><th class="num">Gallons</th><th class="num">Sales</th><th class="num">Avg / gal</th></tr></thead>
            <tbody>
              ${t.grades.filter((g) => g.key !== 'diesel').map((g) => `<tr class="report-subrow"><td>${esc(g.label)}</td><td class="num">${gal(g.gallons)}</td><td class="num">${fmt.money(g.sales)}</td><td class="num">${ppg(g.sales, g.gallons)}</td></tr>`).join('')}
              <tr class="taxrep__sub"><th>Gasoline</th><th class="num">${gal(t.gasGallons)}</th><th class="num">${fmt.money(t.gasSales)}</th><th class="num">${ppg(t.gasSales, t.gasGallons)}</th></tr>
              <tr class="taxrep__sub"><th>Diesel</th><th class="num">${gal(t.dieselGallons)}</th><th class="num">${fmt.money(t.dieselSales)}</th><th class="num">${ppg(t.dieselSales, t.dieselGallons)}</th></tr>
              ${t.manualFuel ? `<tr><td>Manual fuel sales <span class="muted">(no gallons)</span></td><td class="num">—</td><td class="num">${fmt.money(t.manualFuel)}</td><td></td></tr>` : ''}
            </tbody>
            <tfoot><tr><th>Total fuel</th><th class="num">${gal(t.fuelGallons)}</th><th class="num">${fmt.money(t.fuelSales)}</th><th class="num">${ppg(t.fuelSales - t.manualFuel, t.fuelGallons)}</th></tr></tfoot>
          </table>
          <p class="taxrep__note">Fuel sales are at the pump price, which already includes the sales tax on motor fuel. The register's sales tax line is for inside sales only.</p>
        </section>

        <section>
          <h2>Inside sales and tax</h2>
          <table class="table table--report">
            <tbody>
              <tr><td>Taxable sales</td><td class="num">${fmt.money(t.taxable)}</td></tr>
              <tr><td>Non-taxable sales</td><td class="num">${fmt.money(t.nontaxable)}</td></tr>
              <tr class="taxrep__sub"><th>Inside sales</th><th class="num">${fmt.money(t.inside)}</th></tr>
              <tr><td>Sales tax collected</td><td class="num">${fmt.money(t.tax)}</td></tr>
            </tbody>
            <tfoot><tr><th>Inside sales with tax</th><th class="num">${fmt.money(round2(t.inside + t.tax))}</th></tr></tfoot>
          </table>
          <p class="taxrep__note">Taxable sales = tax collected ÷ ${SALES_TAX_RATE}% (Nassau County), so they always agree with the tax. ${effective == null ? '' : `Tax is ${fmt.number(effective, 2)}% of all inside sales.`}</p>

          <h2>Not taxed</h2>
          <table class="table table--report">
            <tbody>
              ${t.untaxed.map((d) => `<tr><td>${esc(d.label)}</td><td class="num">${fmt.money(d.amount)}</td></tr>`).join('')}
              <tr><td>Lottery sales</td><td class="num">${fmt.money(t.lottery)}</td></tr>
            </tbody>
          </table>
        </section>

        ${t.insideGroups.length ? `<section>
          <h2>Inside sales by group</h2>
          <table class="table table--report">
            <tbody>${t.insideGroups.map((d) => `<tr><td>${esc(d.label)}</td><td class="num">${fmt.money(d.amount)}</td><td class="num muted">${t.inside ? `${fmt.number((d.amount / t.inside) * 100, 1)}%` : ''}</td></tr>`).join('')}</tbody>
            <tfoot><tr><th>Inside sales</th><th class="num">${fmt.money(t.inside)}</th><th></th></tr></tfoot>
          </table>
        </section>` : ''}

        <section class="taxrep__total">
          <h2>All sales</h2>
          <table class="table table--report">
            <tbody>
              <tr><td>Fuel</td><td class="num">${fmt.money(t.fuelSales)}</td></tr>
              <tr><td>Inside (before tax)</td><td class="num">${fmt.money(t.inside)}</td></tr>
              <tr><td>Sales tax collected</td><td class="num">${fmt.money(t.tax)}</td></tr>
              ${t.untaxed.map((d) => `<tr><td>${esc(d.label)}</td><td class="num">${fmt.money(d.amount)}</td></tr>`).join('')}
              ${t.lottery ? `<tr><td>Lottery</td><td class="num">${fmt.money(t.lottery)}</td></tr>` : ''}
            </tbody>
            <tfoot><tr><th>Total sales</th><th class="num">${fmt.money(t.total)}</th></tr></tfoot>
          </table>
        </section>
      </div>

      ${byMonth.length > 1 ? `<section class="taxrep__months">
        <h2>By month</h2>
        <div class="table-wrap"><table class="table table--report">
          <thead><tr><th>Month</th><th class="num">Days</th><th class="num">Gasoline gal</th><th class="num">Diesel gal</th><th class="num">Fuel sales</th><th class="num">Taxable</th><th class="num">Non-taxable</th><th class="num">Sales tax</th></tr></thead>
          <tbody>${byMonth.map(({ m, t: x }) => `<tr><td>${monthLabel(m)}</td><td class="num">${x.days}</td><td class="num">${gal(x.gasGallons)}</td><td class="num">${gal(x.dieselGallons)}</td><td class="num">${fmt.money(x.fuelSales)}</td><td class="num">${fmt.money(x.taxable)}</td><td class="num">${fmt.money(x.nontaxable)}</td><td class="num">${fmt.money(x.tax)}</td></tr>`).join('')}</tbody>
          <tfoot><tr><th>Total</th><th class="num">${t.days}</th><th class="num">${gal(t.gasGallons)}</th><th class="num">${gal(t.dieselGallons)}</th><th class="num">${fmt.money(t.fuelSales)}</th><th class="num">${fmt.money(t.taxable)}</th><th class="num">${fmt.money(t.nontaxable)}</th><th class="num">${fmt.money(t.tax)}</th></tr></tfoot>
        </table></div>
      </section>` : ''}

      <footer class="taxrep__foot">
        <p>From the station's daily reports, which are imported from the Verifone Commander register and reviewed. Gallons are as sold at the pump.</p>
        <p class="taxrep__brand"><strong>USA Fuel &amp; Mart</strong> · ${esc(facility.address)}</p>
      </footer>
    </article>

    ${dayRows.length ? `<article class="sheet report taxrep taxrep--days">
      <header class="taxrep__minihead">
        <img src="assets/logo.webp" alt="" width="960" height="251">
        <h2>Sales tax report · daily detail</h2>
        <p class="muted">${esc(periodLabel(from, to))}</p>
      </header>
      <div class="table-wrap"><table class="table table--report taxrep__daytable">
        <thead><tr><th>Date</th><th class="num">Gasoline gal</th><th class="num">Diesel gal</th><th class="num">Fuel sales</th><th class="num">Inside sales</th><th class="num">Taxable</th><th class="num">Non-taxable</th><th class="num">Sales tax</th></tr></thead>
        <tbody>${dayRows.map(({ date, t: x }) => `<tr><td><a class="link" href="#/report/${date}">${mediumDate(date)}</a></td><td class="num">${gal(x.gasGallons)}</td><td class="num">${gal(x.dieselGallons)}</td><td class="num">${fmt.money(x.fuelSales)}</td><td class="num">${fmt.money(x.inside)}</td><td class="num">${fmt.money(x.taxable)}</td><td class="num">${fmt.money(x.nontaxable)}</td><td class="num">${fmt.money(x.tax)}</td></tr>`).join('')}</tbody>
        <tfoot><tr><th>${t.days} day${t.days === 1 ? '' : 's'}</th><th class="num">${gal(t.gasGallons)}</th><th class="num">${gal(t.dieselGallons)}</th><th class="num">${fmt.money(t.fuelSales)}</th><th class="num">${fmt.money(t.inside)}</th><th class="num">${fmt.money(t.taxable)}</th><th class="num">${fmt.money(t.nontaxable)}</th><th class="num">${fmt.money(t.tax)}</th></tr></tfoot>
      </table></div>
      <p class="taxrep__note">A day's taxable sales are its tax ÷ ${SALES_TAX_RATE}%, rounded to the cent, so the days can differ from the period total by a few cents.</p>
    </article>` : `<section class="card"><p class="empty">No daily reports between ${longDate(from)} and ${longDate(to)}.</p></section>`}`;

  setPrintTitle('Sales Tax Report', `${from} to ${to}`);
  ctx.view.querySelector('[data-print]').addEventListener('click', () => window.print());
  ctx.view.querySelector('[data-range]').addEventListener('submit', (event) => {
    event.preventDefault();
    const f = event.target.elements;
    if (!f.from.value || !f.to.value) return;
    const [a, b] = [f.from.value, f.to.value].sort();
    location.hash = `#/sales-tax/${a}/${b}`;
  });
}
