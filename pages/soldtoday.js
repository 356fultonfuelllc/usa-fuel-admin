// What sold: every item and promo in a live snapshot, for the Live page. The register gives
// each item at the price it sold for; the price book's regular price shows what came off.

import * as calc from '../calc.js';
import { fmt, esc, pill, mediumDate } from '../ui.js';

const DEAL_TYPES = { combo: 'Combo', mix_match: 'Mix & match' };
const NY = 'America/New_York';
const cents = (n) => Math.round(Number(n || 0) * 100) / 100;
const nyDate = (iso) => new Date(iso).toLocaleDateString('en-CA', { timeZone: NY });
const nyTime = (iso) => new Date(iso).toLocaleTimeString('en-US', { timeZone: NY, hour: 'numeric', minute: '2-digit' });
const nyHour = (iso) => Number(new Date(iso).toLocaleTimeString('en-GB', { timeZone: NY, hour: '2-digit' }).slice(0, 2));

// The register writes a price-book modifier as "upc-modifier"; the price book keeps it apart.
function bookKey(upc) {
  const [code, modifier = ''] = String(upc).split('-');
  return `${code}/${modifier.padStart(3, '0')}`;
}

// One row per item and price, biggest sales first. `off` is what came off the regular price,
// null when the item isn't in the price book. `regular` is a Map from bookKey to price.
export function soldRows(data, regular) {
  const rows = (data?.items || []).filter((i) => Number(i.units) || Number(i.sales)).map((i) => {
    const price = regular.get(bookKey(i.upc));
    const off = price == null ? null : cents((price - Number(i.price)) * Number(i.units));
    return { upc: i.upc, name: i.description || '', units: Number(i.units), price: Number(i.price), sales: Number(i.sales), regular: price ?? null, off, promo: off != null && off > 0.004 };
  }).sort((a, b) => b.sales - a.sales || a.name.localeCompare(b.name));
  return {
    rows,
    units: rows.reduce((a, r) => a + r.units, 0),
    sales: cents(rows.reduce((a, r) => a + r.sales, 0)),
    off: cents(rows.reduce((a, r) => a + (r.promo ? r.off : 0), 0)),
  };
}

// The day that already closed this afternoon or evening: the register starts a new period at
// the close, so without this the list would go blank until the next day's import.
async function closedToday(store, snap) {
  const begin = snap.data?.period?.begin;
  if (!begin || nyDate(begin) !== calc.todayInNewYork() || nyHour(begin) < 15) return null;
  const before = await store.snapshotBefore(new Date(Date.parse(begin) - 1000).toISOString());
  return before && before.data?.period?.seq !== snap.data.period.seq ? { snap: before, closedAt: begin } : null;
}

function promosHtml(d, sold, bookDate) {
  const deals = (d.deals || []).filter((x) => Number(x.count) || Number(x.sales)).sort((a, b) => b.count - a.count || b.sales - a.sales);
  const total = Number(d.discounts || 0);
  if (!deals.length && !total && !sold.off) return '<p class="muted">No promos sold yet.</p>';
  const matches = Math.abs(total - sold.off) < 0.005;
  return `
    ${deals.length ? `<div class="table-wrap"><table class="table">
      <thead><tr><th>Promo</th><th>Type</th><th class="num">Times sold</th><th class="num">Sales</th></tr></thead>
      <tbody>${deals.map((x) => `<tr><td>${esc(x.name)}</td><td>${DEAL_TYPES[x.deal_type] || ''}</td><td class="num">${fmt.number(x.count)}</td><td class="num">${fmt.money(Number(x.sales))}</td></tr>`).join('')}</tbody>
      <tfoot><tr><th>Total</th><th></th><th class="num">${fmt.number(deals.reduce((a, x) => a + Number(x.count), 0))}</th><th class="num">${fmt.money(deals.reduce((a, x) => a + Number(x.sales), 0))}</th></tr></tfoot>
    </table></div>` : ''}
    <p class="muted">Discounts given: <strong>${fmt.money(total)}</strong>, from the register.${matches ? ' The items marked Promo below add up to the same amount.' : ` The items marked Promo below add up to ${fmt.money(sold.off)}. A price changed since the price book was read${bookDate ? ` (${mediumDate(nyDate(bookDate))})` : ''}, or an item missing from it, can cause the difference; Refresh from Commander on the Prices page updates it.`}</p>`;
}

function itemsHtml(d, sold) {
  if (!sold.rows.length) return '<p class="muted">No items sold yet.</p>';
  const inside = cents(Object.entries(d.categories || {}).filter(([k]) => k !== 'bottle' && k !== 'manual_fuel').reduce((a, [, v]) => a + Number(v || 0), 0));
  const deposits = Number(d.categories?.bottle || 0);
  const gap = cents(inside - sold.sales);
  return `<div class="table-wrap"><table class="table" data-sold-items>
      <thead><tr><th>Item</th><th class="num">Units</th><th class="num">Regular</th><th class="num">Sold at</th><th class="num">Off</th><th class="num">Sales</th></tr></thead>
      <tbody>${sold.rows.map((r) => `<tr>
        <td>${r.name ? esc(r.name) : '<em>No name at the register</em>'} ${r.promo ? pill('good', 'Promo') : ''}<br><span class="muted">${esc(r.upc)}</span></td>
        <td class="num">${fmt.number(r.units)}</td><td class="num">${r.regular == null ? '—' : fmt.money(r.regular)}</td><td class="num">${fmt.money(r.price)}</td>
        <td class="num">${r.promo ? fmt.money(r.off) : ''}</td><td class="num">${fmt.money(r.sales)}</td></tr>`).join('')}</tbody>
      <tfoot><tr><th>Total</th><th class="num">${fmt.number(sold.units)}</th><th></th><th></th><th class="num">${sold.off ? fmt.money(sold.off) : ''}</th><th class="num">${fmt.money(sold.sales)}</th></tr></tfoot>
    </table></div>
    <p class="muted">${Math.abs(gap) < 0.005 ? 'The total matches the register\'s inside sales.' : `The register's inside sales are ${fmt.money(inside)}, ${fmt.money(Math.abs(gap))} ${gap > 0 ? 'more' : 'less'} than these items.`}${deposits ? ` Bottle deposits (${fmt.money(deposits)}) are extra.` : ''} Promo means it sold below its price-book price. An item sold both ways has a line for each price. "—" means it isn't in the price book.</p>`;
}

function periodHtml(title, when, data, regular, bookDate) {
  const sold = soldRows(data, regular);
  return `<section class="card">
      <h2 class="card__title">Promos ${title}</h2><p class="card__hint">${when}</p>${promosHtml(data, sold, bookDate)}
    </section>
    <section class="card">
      <h2 class="card__title">Items sold ${title}</h2><p class="card__hint">${when}</p>${itemsHtml(data, sold)}
    </section>`;
}

// The promo and item sections for a live snapshot.
export async function soldTodayHtml(store, snap) {
  const closed = await closedToday(store, snap).catch(() => null);
  const all = [...(closed?.snap.data.items || []), ...(snap.data?.items || [])];
  let book = { prices: new Map(), pulledAt: null };
  try {
    book = await store.regularPrices([...new Set(all.map((i) => String(i.upc).split('-')[0]))]);
  } catch (err) {
    console.warn('Regular prices not loaded:', err.message);
  }
  const begin = snap.data?.period?.begin;
  const since = begin ? `Since the register closed ${mediumDate(nyDate(begin))} at ${nyTime(begin)}, as of ${nyTime(snap.taken_at)}.` : `As of ${nyTime(snap.taken_at)}.`;
  if (!closed) return periodHtml('today', since, snap.data || {}, book.prices, book.pulledAt);
  return periodHtml('today', `The register closed the day at ${nyTime(closed.closedAt)}. This is from the last reading before that, at ${nyTime(closed.snap.taken_at)}; the final list is on Item sales tomorrow.`, closed.snap.data, book.prices, book.pulledAt)
    + ((snap.data?.items || []).length ? periodHtml('since the close', since, snap.data, book.prices, book.pulledAt) : '');
}
