// Accountant export: spreadsheet (CSV) files for a month or any date range.

import * as calc from '../calc.js';
import { esc, toast, field, monthLabel, mediumDate } from '../ui.js';
import { allReports } from './items.js';

let chosen = null; // { from, to } kept while moving around the dashboard

// The latest price book read from the Commander, for each item's department and tax. Loaded
// once, in the background; until it's in (or if it can't be read) those columns stay blank.
let pricebook = null; // { byUpc: Map, lookups } once loaded
let pricebookLoading = null;
function loadPricebook(ctx, onLoaded) {
  if (pricebook || pricebookLoading || !ctx.store?.latestPricebook) return;
  pricebookLoading = ctx.store.latestPricebook().then((book) => {
    const byUpc = new Map();
    for (const p of book?.plus || []) if ((p.modifier || '000') === '000') byUpc.set(upcKey(p.upc), p);
    pricebook = { byUpc, lookups: book?.pull?.lookups || {} };
  }).then(onLoaded, (err) => { console.warn('Price book not loaded for the export:', err.message); });
}

// The same item can come as 00012000002304, 012000002304 or 12000002304; match without leading zeros.
const upcKey = (upc) => String(upc || '').replace(/\D/g, '').replace(/^0+/, '');

// One CSV cell: quoted when needed, numbers left as numbers.
function cell(value) {
  if (value == null || value === '') return '';
  // A number that must stay text (a UPC): ="012000002304" keeps its leading zero and stops
  // Excel showing it as 1.2E+11.
  if (typeof value === 'object' && value.text != null) return /^\d+$/.test(value.text) ? `"=""${value.text}"""` : cell(String(value.text));
  if (typeof value === 'number') return Number.isFinite(value) ? String(Math.round(value * 10000) / 10000) : '';
  const text = String(value);
  return /[",\r\n]/.test(text) || /^[=+\-@]/.test(text) ? `"${text.replace(/"/g, '""').replace(/^([=+\-@])/, "'$1")}"` : text;
}

function csv(rows) {
  return `﻿${rows.map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`;
}

function download(name, rows) {
  const blob = new Blob([csv(rows)], { type: 'text/csv;charset=utf-8' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

const num = (v) => (v === '' || v == null || !Number.isFinite(Number(v)) ? null : Number(v));
const round2 = (v) => (v == null ? null : Math.round(v * 100) / 100);

function datesIn(days, from, to) {
  return Object.keys(days).filter((d) => d >= from && d <= to).sort();
}

function monthsIn(from, to) {
  const months = [];
  for (let m = from.slice(0, 7); m <= to.slice(0, 7); m = calc.addDays(`${m}-28`, 7).slice(0, 7)) months.push(m);
  return months;
}

// ---- The files ----

function dailySales(ctx, from, to) {
  const { settings, days } = ctx;
  const groups = settings.departments;
  const inside = groups.filter((d) => (d.type || 'inside') === 'inside');
  const pass = groups.filter((d) => d.type === 'passthrough');
  const tenderTypes = calc.tenderTypes(settings, { tenders: Object.assign({}, ...datesIn(days, from, to).map((d) => days[d].tenders || {})) });
  const costsByDate = calc.tankCosts(days, settings);
  const header = [
    'Date', 'Prepared by',
    ...calc.GRADES.flatMap((g) => [`${g.label} gallons`, `${g.label} sales`]),
    'Manual fuel sales', 'Fuel gallons', 'Fuel sales',
    ...inside.map((d) => d.label), 'Inside sales',
    ...pass.map((d) => `${d.label} (pass-through)`),
    'Lottery scratch-off', 'Lottery draw', 'Sales tax', 'Total sales',
    ...tenderTypes.map((t) => `${t.label} payments`), 'Total payments',
    'Drive-offs', 'Personal fuel gallons', 'Personal fuel on register', 'Open prepays', 'Batch number', 'Card batch total', 'Sales vs payments difference',
    'Starting bank', 'Pay ins', 'Pay outs', 'Debit cash back', 'Expected cash', 'Cash counted', 'Cash over/short', 'Bank deposit',
    'Customers', 'Fuel cost of goods (est.)', 'Fuel profit (est.)',
  ];
  const rows = [header];
  const totals = new Array(header.length).fill(0);
  for (const date of datesIn(days, from, to)) {
    const day = days[date];
    const s = calc.summarizeDay(day, settings);
    const margin = calc.dayMargin(day, calc.gradeCosts(costsByDate[date], settings));
    const row = [
      date, day.preparedBy || '',
      ...s.fuel.flatMap((f) => [f.gallons, round2(f.amount)]),
      round2(s.manualFuel), s.fuelGallons, round2(s.fuelAmount),
      ...inside.map((d) => round2(num(day.departments?.[d.key]) || 0)), round2(s.insideAmount),
      ...pass.map((d) => round2(num(day.departments?.[d.key]) || 0)),
      round2(s.lotteryInstant), round2(s.lotteryOnline), round2(s.tax), round2(s.totalSales),
      ...tenderTypes.map((t) => round2(num(day.tenders?.[t.key]) || 0)), round2(s.tenderTotal),
      round2(s.driveOffAmount), s.personalGallons || null, round2(s.personalAmount) || null, round2(s.openPrepays), day.register?.batchNumber || '', round2(s.batchTotal), s.tenderTotal ? s.salesVsPayments : null,
      round2(s.startingBank), round2(s.payIns), round2(s.payOuts), round2(s.cashBack), s.expectedCash, s.countedCash, s.overShort, s.deposit,
      s.customers || null,
      margin.profit == null ? null : round2(s.gradeAmount - margin.profit), round2(margin.profit),
    ];
    row.forEach((v, i) => { if (typeof v === 'number' && i > 1 && !/^(Starting bank|Expected cash|Cash counted)$/.test(header[i])) totals[i] += v; });
    rows.push(row);
  }
  if (rows.length > 1) rows.push(totals.map((v, i) => (i === 0 ? 'Total' : i === 1 ? '' : /^(Starting bank|Expected cash|Cash counted)$/.test(header[i]) ? '' : round2(v))));
  return rows;
}

function expenses(ctx, from, to) {
  const { settings } = ctx;
  const rows = [['Date', 'Type', 'Category', 'Paid to', 'Description', 'Reference', 'Amount']];
  for (const m of monthsIn(from, to)) {
    for (const bill of settings.fixedExpenses || []) {
      if (num(bill.amount) == null) continue;
      rows.push([`${m}-01`, 'Monthly bill', '', '', bill.label, monthLabel(m), num(bill.amount)]);
    }
  }
  const inRange = (r) => r.day >= from && r.day <= to;
  const category = (key) => (calc.EXPENSE_CATEGORIES.find(([k]) => k === key) || [key, 'Other'])[1];
  for (const e of ctx.data.expenses.filter(inRange)) rows.push([e.day, 'One-off', category(e.category), e.vendor, e.note, '', num(e.amount)]);
  for (const r of ctx.data.maintenance.filter(inRange).filter((x) => num(x.cost) != null)) {
    rows.push([r.day, 'Repair', 'Repairs & maintenance', r.vendor, [r.problem, r.action].filter(Boolean).join(' — '), r.invoice, num(r.cost)]);
  }
  const body = rows.slice(1).sort((a, b) => a[0].localeCompare(b[0]));
  const total = body.reduce((a, r) => a + (r[6] || 0), 0);
  return [rows[0], ...body, ...(body.length ? [['Total', '', '', '', '', '', round2(total)]] : [])];
}

function payouts(ctx, from, to) {
  const rows = [['Date', 'Paid to', 'What for', 'Invoice # / note', 'Amount']];
  let total = 0;
  for (const date of datesIn(ctx.days, from, to)) {
    const day = ctx.days[date];
    const list = calc.payoutList(day);
    if (list.length) {
      for (const p of list) {
        rows.push([date, p.to, calc.payoutReasonLabel(p.reason), p.note, round2(p.amount)]);
        total += p.amount;
      }
    } else if (num(day.cash?.payOuts)) {
      rows.push([date, '', 'Not itemized', 'Entered as one total', round2(num(day.cash.payOuts))]);
      total += num(day.cash.payOuts);
    }
  }
  if (rows.length > 1) rows.push(['Total', '', '', '', round2(total)]);
  return rows;
}

function deliveries(ctx, from, to) {
  const { settings, days } = ctx;
  const rows = [['Date', 'Tank', 'Product', 'Invoice gallons', 'TLS measured increase', 'Landed cost per gallon', 'Invoice total (est.)', 'Ticket / BOL']];
  for (const date of datesIn(days, from, to)) {
    for (const tank of settings.tanks) {
      for (const d of calc.deliveriesOf(days[date].tanks?.[tank.key])) {
        const gallons = num(d.invoiceGallons);
        const cost = num(d.cost);
        rows.push([date, tank.tankId, tank.product, gallons, num(d.measured), cost, gallons != null && cost != null ? round2(gallons * cost) : null, d.ticket || '']);
      }
    }
  }
  return rows;
}

function deposits(ctx, from, to) {
  const { settings, days } = ctx;
  const records = Object.fromEntries(ctx.data.deposits.map((r) => [r.id, r]));
  const today = calc.todayInNewYork();
  const rows = [['Sales date', 'Deposit amount', 'Deposited on', 'Slip #', 'Cleared on', 'Amount bank shows', 'Difference', 'Status', 'Note']];
  for (const date of datesIn(days, from, to)) {
    const s = calc.depositState(date, days[date], records[date], settings, today, calc.depositGroup(records[date], records, days));
    if (s.state === 'none') continue;
    const r = { ...(records[date] || {}), ...(s.group ? { depositedOn: s.group.depositedOn, slip: s.group.slip, clearedOn: s.group.clearedOn } : {}) };
    rows.push([date, s.amount, r.depositedOn || '', r.slip || '', r.clearedOn || '', s.clearedAmount ?? null, s.difference ?? null, s.group ? `${s.state} (combined with ${s.group.days.length - 1} other day${s.group.days.length === 2 ? '' : 's'})` : s.state, r.note || '']);
  }
  return rows;
}

function houseAccounts(ctx, from, to) {
  const accounts = Object.fromEntries(ctx.data.house_accounts.map((a) => [a.id, a]));
  const product = (key) => (calc.PRODUCTS.find((p) => p.key === key) || { label: key }).label;
  const rows = [['Date', 'Account #', 'Account', 'Type', 'Unit / truck', 'Driver', 'Product', 'Gallons', 'Price', 'Amount', 'Discount', 'Reference']];
  const inRange = (r) => r.day >= from && r.day <= to;
  for (const c of ctx.data.house_charges.filter(inRange)) {
    const a = accounts[c.accountId];
    rows.push([c.day, a?.number || '', a?.name || '', 'Charge', c.unit, c.driver, product(c.product), num(c.gallons), num(c.price), num(c.amount), calc.chargeDiscount(c, a), c.ticket || '']);
  }
  for (const p of ctx.data.house_payments.filter(inRange)) {
    const a = accounts[p.accountId];
    rows.push([p.day, a?.number || '', a?.name || '', 'Payment', '', '', '', null, null, num(p.amount), null, [p.method, p.reference].filter(Boolean).join(' ')]);
  }
  return [rows[0], ...rows.slice(1).sort((x, y) => x[0].localeCompare(y[0]))];
}

function monthlySummary(ctx, from, to) {
  const rows = [['Month', 'Days entered', 'Fuel gallons sold', 'Fuel profit (before card fees)', 'Inside sales', 'Inside profit (est.)', 'Lottery sales', 'Lottery commission', 'Gross profit', 'Card fees (est.)', 'Monthly bills', 'One-off expenses', 'Repairs', 'Total expenses', 'Net profit', 'Personal fuel gallons', 'Personal fuel at cost (owner draw)']];
  for (const m of monthsIn(from, to)) {
    const p = calc.monthProfit(m, ctx.days, ctx.settings, { priceChanges: ctx.data.price_changes, expenses: ctx.data.expenses, maintenance: ctx.data.maintenance });
    rows.push([
      monthLabel(m), p.daysEntered, Math.round(p.fuelGallons), round2(p.fuelProfit), round2(p.insideSales), round2(p.insideProfit),
      round2(p.lotterySales), round2(p.lotteryProfit), round2(p.grossProfit), round2(p.cardFees),
      round2(p.fixed.reduce((a, e) => a + e.amount, 0)), round2(p.byCategory.reduce((a, c) => a + c.amount, 0)), round2(p.repairCost),
      round2(p.expenseTotal), round2(p.net), p.personalGallons || null, round2(p.personalCost),
    ]);
  }
  return rows;
}

// ---- Item sales (from the Commander's daily PLU reports, and any reports imported on Item sales) ----

function itemInfo(plu) {
  const p = pricebook?.byUpc.get(upcKey(plu));
  if (!pricebook) return { department: '', tax: '' };
  if (!p) return { department: 'Not in price book', tax: '' };
  const names = (group, codes) => (codes || []).map((c) => pricebook.lookups?.[group]?.[String(c)] || `#${c}`);
  const taxes = names('taxRates', p.taxes);
  return { department: pricebook.lookups?.departments?.[String(p.department)] || `Dept ${p.department}`, tax: taxes.length ? taxes.join(' + ') : 'Not taxed' };
}

// A UPC as the 12 digits on the package (the Commander's 14-digit PLU without its leading 00).
function upcText(plu) {
  const d = String(plu || '').replace(/\D/g, '');
  if (!d) return plu || '';
  return { text: d.length === 14 && d.startsWith('00') ? d.slice(2) : d };
}

// Only reports that fall wholly inside the range count, as on the Item sales page.
const reportsIn = (ctx, from, to) => allReports(ctx).filter((r) => r.from >= from && r.to <= to);

function itemSales(ctx, from, to) {
  const totals = {};
  for (const r of reportsIn(ctx, from, to)) {
    for (const i of r.items || []) {
      const key = i.plu ? upcKey(i.plu) || i.plu : i.name;
      const t = totals[key] ||= { plu: i.plu || '', name: i.name, qty: 0, sales: 0, customers: 0 };
      t.name = i.name || t.name;
      t.qty += Number(i.qty) || 0;
      t.sales += Number(i.sales) || 0;
      t.customers += Number(i.customers) || 0;
    }
  }
  const rows = Object.values(totals).map((t) => ({ ...t, ...itemInfo(t.plu) }))
    .sort((a, b) => a.department.localeCompare(b.department) || b.sales - a.sales || a.name.localeCompare(b.name));
  const out = [['UPC', 'Item', 'Department', 'Tax', 'Units sold', 'Sales', 'Average price', 'Transactions']];
  for (const t of rows) out.push([upcText(t.plu), t.name, t.department, t.tax, round2(t.qty), round2(t.sales), t.qty ? round2(t.sales / t.qty) : null, t.customers || null]);
  if (rows.length) out.push(['Total', `${rows.length} items`, '', '', round2(rows.reduce((a, t) => a + t.qty, 0)), round2(rows.reduce((a, t) => a + t.sales, 0)), null, null]);
  return out;
}

function itemsOnly(ctx, from, to) {
  const full = itemSales(ctx, from, to);
  if (full.length < 2) return [['UPC', 'Item', 'Units sold', 'Sales']];
  const body = full.slice(1, -1).sort((a, b) => (b[5] || 0) - (a[5] || 0));
  const total = full[full.length - 1];
  return [['UPC', 'Item', 'Units sold', 'Sales'], ...body.map((r) => [r[0], r[1], r[4], r[5]]), ['Total', total[1], total[4], total[5]]];
}

function itemSalesByDay(ctx, from, to) {
  const out = [['Date', 'Period end', 'UPC', 'Item', 'Department', 'Tax', 'Units sold', 'Price', 'Sales']];
  let units = 0;
  let sales = 0;
  const reports = reportsIn(ctx, from, to).sort((a, b) => a.from.localeCompare(b.from));
  for (const r of reports) {
    const items = (r.items || []).slice().sort((a, b) => (Number(b.sales) || 0) - (Number(a.sales) || 0));
    for (const i of items) {
      const info = itemInfo(i.plu);
      const qty = Number(i.qty) || 0;
      const amount = Number(i.sales) || 0;
      out.push([r.from, r.to === r.from ? '' : r.to, upcText(i.plu), i.name, info.department, info.tax, round2(qty), i.price != null && i.price !== '' ? round2(Number(i.price)) : (qty ? round2(amount / qty) : null), round2(amount)]);
      units += qty;
      sales += amount;
    }
  }
  if (out.length > 1) out.push(['Total', '', '', '', '', '', round2(units), null, round2(sales)]);
  return out;
}

// Nassau County combined sales tax (4% New York State + 4.625% county and MCTD).
const SALES_TAX_RATE = 8.625;

// For the sales tax return: fuel gallons and sales by grade (gasoline and diesel apart,
// since motor fuel is taxed per gallon and its tax is already in the pump price), inside
// sales, and the sales tax the register collected. Taxable inside sales are worked out from
// that tax at 8.625%, so they always agree with the tax collected; the rest of inside sales
// is non-taxable. One row per day, a subtotal for each month, and a total.
function salesTax(ctx, from, to) {
  const { settings, days } = ctx;
  // Bottle deposits are collected at the register; house-account payments are money received
  // on accounts, not sales, so they're left out.
  const pass = settings.departments.filter((d) => d.type === 'passthrough' && !/house/i.test(`${d.key} ${d.label}`));
  const gasoline = calc.GRADES.filter((g) => g.key !== 'diesel');
  const header = [
    'Date',
    ...calc.GRADES.flatMap((g) => [`${g.label} gallons`, `${g.label} sales`]),
    'Gasoline gallons (all grades)', 'Gasoline sales', 'Diesel gallons', 'Diesel sales', 'Manual fuel sales (no gallons)', 'Total fuel sales',
    'Inside sales', `Taxable inside sales (tax ÷ ${SALES_TAX_RATE}%)`, 'Non-taxable inside sales', 'Sales tax collected',
    ...pass.map((d) => `${d.label} (not taxed)`), 'Lottery sales (not taxed)', 'Total sales incl. tax',
  ];
  const line = (label, list) => {
    const sumOf = (f) => round2(list.reduce((t, x) => t + (f(x) || 0), 0));
    const byGrade = (key, field) => sumOf((x) => x.s.fuel.find((f) => f.key === key)?.[field]);
    const gasGallons = round2(gasoline.reduce((t, g) => t + byGrade(g.key, 'gallons'), 0));
    const gasSales = round2(gasoline.reduce((t, g) => t + byGrade(g.key, 'amount'), 0));
    const inside = sumOf((x) => x.s.insideAmount);
    const tax = sumOf((x) => x.s.tax);
    const taxable = Math.min(inside, round2(tax / (SALES_TAX_RATE / 100)));
    return [
      label,
      ...calc.GRADES.flatMap((g) => [byGrade(g.key, 'gallons'), byGrade(g.key, 'amount')]),
      gasGallons, gasSales, byGrade('diesel', 'gallons'), byGrade('diesel', 'amount'), sumOf((x) => x.s.manualFuel), sumOf((x) => x.s.fuelAmount),
      inside, taxable, round2(inside - taxable), tax,
      ...pass.map((d) => sumOf((x) => num(x.day.departments?.[d.key]))), sumOf((x) => x.s.lotterySales), sumOf((x) => x.s.totalSales + pass.reduce((t, d) => t + (num(x.day.departments?.[d.key]) || 0), 0)),
    ];
  };
  const list = datesIn(days, from, to).map((date) => ({ date, day: days[date], s: calc.summarizeDay(days[date], settings) }));
  const rows = [header];
  const months = [...new Set(list.map((x) => x.date.slice(0, 7)))];
  for (const m of months) {
    const inMonth = list.filter((x) => x.date.startsWith(m));
    inMonth.forEach((x) => rows.push(line(x.date, [x])));
    if (months.length > 1) rows.push(line(`${monthLabel(m)} total`, inMonth));
  }
  if (list.length) rows.push(line('Total', list));
  return rows;
}

export const FILES = [
  { key: 'sales-tax', label: 'Sales tax', hint: `For the sales tax return: gallons and sales for each fuel grade (gasoline and diesel totals), inside sales split into taxable and non-taxable, and the sales tax collected. Taxable sales are the tax collected ÷ ${SALES_TAX_RATE}% (Nassau County). One row per day, with month subtotals and a total.`, build: salesTax },
  { key: 'daily', label: 'Daily sales', hint: 'One row per day: fuel by grade, inside sales by group, lottery, tax, payments by type, cash, deposit and estimated fuel profit. Totals at the bottom.', build: dailySales },
  { key: 'summary', label: 'Monthly profit summary', hint: 'One row per month, as on the Monthly profit page. Inside profit and card fees are estimates from the rates in Settings.', build: monthlySummary },
  { key: 'expenses', label: 'Expenses', hint: 'Monthly bills, one-off expenses and repair costs.', build: expenses },
  { key: 'payouts', label: 'Cash pay outs', hint: 'Every cash pay out from the drawer: who was paid, what for and how much.', build: payouts },
  { key: 'deliveries', label: 'Fuel deliveries', hint: 'Each delivery with invoice gallons, landed cost and ticket number.', build: deliveries },
  { key: 'deposits', label: 'Bank deposits', hint: 'Each day\'s deposit, when it was made and cleared, and any difference.', build: deposits },
  { key: 'house', label: 'House accounts', hint: 'Charges and payments on fleet/house accounts.', build: houseAccounts },
  { key: 'items', label: 'Item sales', hint: 'Every item sold in the range: units, sales and average price, with its department and sales tax from the price book. Totals at the bottom.', build: itemSales },
  { key: 'items-list', label: 'Item sales (items only)', hint: 'Just the items: UPC, item name, units sold and sales for the range, best sellers first. No departments or tax.', build: itemsOnly },
  { key: 'items-by-day', label: 'Item sales by day', hint: 'The same items, one row per item per day, as the register reported them.', build: itemSalesByDay },
];

export function renderExport(ctx) {
  loadPricebook(ctx, () => { if (location.hash === '#/export') renderExport(ctx); });
  const today = calc.todayInNewYork();
  const lastMonth = calc.previousMonth(today.slice(0, 7));
  const { start, end } = calc.monthBounds(lastMonth);
  const range = chosen || { from: start, to: end };
  const counts = Object.fromEntries(FILES.map((f) => [f.key, Math.max(0, f.build(ctx, range.from, range.to).length - 1)]));
  const fileName = (f) => `usa-fuel-${f.key}-${range.from}-to-${range.to}.csv`;

  ctx.view.innerHTML = `
    ${ctx.banner()}
    <header class="page-head">
      <div><p class="eyebrow">Money</p><h1>Accountant export</h1></div>
    </header>
    <p class="intro">Spreadsheet files (CSV) that open in Excel, Google Sheets or QuickBooks. Pick a month or any range, then download what your accountant needs. The Monthly profit page can also be printed or saved as a PDF.</p>

    <section class="card">
      <h2 class="card__title">Dates</h2>
      <form class="export-range" data-range-form novalidate>
        <div class="fields">
          ${field({ name: 'month', label: 'A whole month', type: 'month', value: range.from.slice(0, 7) === range.to.slice(0, 7) && range.from.endsWith('-01') && range.to === calc.monthBounds(range.from.slice(0, 7)).end ? range.from.slice(0, 7) : '' })}
          ${field({ name: 'from', label: 'Or from', type: 'date', value: range.from })}
          ${field({ name: 'to', label: 'To', type: 'date', value: range.to })}
        </div>
      </form>
      <p class="muted">${mediumDate(range.from)} – ${mediumDate(range.to)}</p>
    </section>

    <section class="card">
      <div class="card__head">
        <h2 class="card__title">Files</h2>
        <button class="btn btn--primary" type="button" data-download-all>Download all</button>
      </div>
      <ul class="export-list">${FILES.map((f) => `<li>
        <div><strong>${esc(f.label)}</strong> <span class="muted">· ${counts[f.key]} row${counts[f.key] === 1 ? '' : 's'}</span><p class="muted">${esc(f.hint)}</p></div>
        <button class="btn btn--ghost btn--small" type="button" data-download="${f.key}"${counts[f.key] ? '' : ' disabled'}>Download</button>
      </li>`).join('')}</ul>
      <p class="muted">"Download all" saves each file separately; your browser may ask once to allow multiple downloads. Fuel profit, inside profit and card fees are estimates from your entries and Settings; the deposits, payments and expenses are as entered. Item sales come from the register's daily item (PLU) reports${pricebook ? '' : ' (department and tax columns fill in once the price book has loaded)'}; a report that only partly overlaps the dates is left out.</p>
    </section>`;

  const form = ctx.view.querySelector('[data-range-form]');
  form.addEventListener('change', (event) => {
    const f = form.elements;
    if (event.target.name === 'month' && f.month.value) {
      const b = calc.monthBounds(f.month.value);
      chosen = { from: b.start, to: b.end };
    } else if (f.from.value && f.to.value) {
      if (f.to.value < f.from.value) return alert('"To" must be on or after "From".');
      chosen = { from: f.from.value, to: f.to.value };
    } else return;
    renderExport(ctx);
  });
  ctx.view.querySelectorAll('[data-download]').forEach((button) => {
    button.addEventListener('click', () => {
      const f = FILES.find((x) => x.key === button.dataset.download);
      download(fileName(f), f.build(ctx, range.from, range.to));
    });
  });
  ctx.view.querySelector('[data-download-all]').addEventListener('click', async () => {
    const files = FILES.filter((f) => counts[f.key]);
    for (const f of files) {
      download(fileName(f), f.build(ctx, range.from, range.to));
      await new Promise((r) => setTimeout(r, 400));
    }
    toast(`Downloaded ${files.length} file${files.length === 1 ? '' : 's'}`);
  });
}
