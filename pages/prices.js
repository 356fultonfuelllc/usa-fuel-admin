// Prices: the Commander's PLU price book, read by the store PC (phase 1: view only).
// "Refresh from Commander" queues a cmdr_requests job; the store PC reads every PLU with the
// read-only vPLUs command and saves them to cmdr_pricebook. This page never talks to the
// Commander and nothing here can change a price yet.

import { fmt, esc, pill, toast } from '../ui.js';
import { stationStatus } from './live.js';

const REFRESH_TIMEOUT = 4 * 60 * 1000;
const PENDING_TIMEOUT = 60 * 1000;
const PAGE = 200;

let cache = null; // { pull, plus } while the dashboard stays open
const view = { q: '', dept: '', sort: 'name', limit: PAGE };
let stopWatching = [];

export const digits = (s) => String(s ?? '').replace(/\D/g, '');

// A typed or scanned UPC matches in any of its forms: the 12-digit UPC-A with its check digit
// (012000002304), the 11 digits without it (01200000230), or the Commander's 14-digit PLU
// (00012000002304). Each of those, without leading zeros, is a run of digits in the PLU.
export function upcMatches(upc, query) {
  const q = digits(query).replace(/^0+/, '');
  return q.length >= 3 && String(upc).replace(/^0+/, '').includes(q);
}

const looksLikeUpc = (q) => /^[\d\s-]+$/.test(q) && digits(q).length >= 3;

export function filterPlus(plus, { q = '', dept = '', sort = 'name' } = {}) {
  const query = q.trim();
  const words = query.toUpperCase().split(/\s+/).filter(Boolean);
  let rows = plus;
  if (dept) rows = rows.filter((p) => String(p.department) === dept);
  if (query) {
    rows = looksLikeUpc(query)
      ? rows.filter((p) => upcMatches(p.upc, query))
      : rows.filter((p) => { const d = String(p.description || '').toUpperCase(); return words.every((w) => d.includes(w)); });
  }
  const byName = (a, b) => String(a.description).localeCompare(String(b.description));
  const price = (p) => (p.price == null ? Infinity : Number(p.price));
  const sorters = {
    name: byName,
    'price-asc': (a, b) => price(a) - price(b) || byName(a, b),
    'price-desc': (a, b) => (price(b) === Infinity ? -1 : price(a) === Infinity ? 1 : price(b) - price(a)) || byName(a, b),
    dept: (a, b) => (a.department ?? 1e9) - (b.department ?? 1e9) || byName(a, b),
    upc: (a, b) => String(a.upc).localeCompare(String(b.upc)),
  };
  return rows.slice().sort(sorters[sort] || byName);
}

function names(lookups, group, codes) {
  const list = (codes || []).map((c) => lookups?.[group]?.[String(c)] || `#${c}`);
  return list.length ? list.join(', ') : '';
}

function deptName(lookups, n) {
  if (n == null) return '';
  return lookups?.departments?.[String(n)] || `Dept ${n}`;
}

function when(iso) {
  const d = new Date(iso);
  const date = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'America/New_York' });
  const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' });
  const mins = Math.round((Date.now() - d.getTime()) / 60000);
  const ago = mins < 1 ? 'just now' : mins < 60 ? `${mins} min ago` : mins < 48 * 60 ? `${Math.round(mins / 60)} h ago` : `${Math.round(mins / 1440)} days ago`;
  return `${date}, ${time} (${ago})`;
}

const pluLabel = (p) => `${p.upc}${p.modifier && p.modifier !== '000' ? ` / ${p.modifier}` : ''}`;

function rowHtml(p, lookups) {
  const taxes = names(lookups, 'taxRates', p.taxes);
  const fees = names(lookups, 'fees', p.fees);
  const ids = names(lookups, 'ageValidations', p.id_checks);
  const pcode = p.product_code == null ? '' : lookups?.prodCodes?.[String(p.product_code)] || `#${p.product_code}`;
  const extras = [
    taxes ? `Tax: ${esc(taxes)}` : '<span class="muted">No tax</span>',
    fees ? esc(fees) : '',
    ids ? `ID check: ${esc(ids)}` : '',
  ].filter(Boolean).join('<br>');
  return `<tr>
    <td data-label="PLU" class="mono">${esc(pluLabel(p))}</td>
    <td data-label="Description"><strong>${esc(p.description)}</strong>${p.sell_unit != null && Number(p.sell_unit) !== 1 ? ` <span class="muted">sell unit ${esc(p.sell_unit)}</span>` : ''}</td>
    <td data-label="Department"${pcode ? ` title="Product code: ${esc(pcode)}"` : ''}>${esc(deptName(lookups, p.department))}</td>
    <td data-label="Price" class="num"><strong>${p.price == null ? '—' : fmt.money(Number(p.price))}</strong></td>
    <td data-label="Tax and fees" class="price-extras">${extras}</td>
  </tr>`;
}

function setupMessage(err) {
  const text = String(err?.message || err);
  if (/cmdr_pricebook|does not exist|schema cache/i.test(text)) {
    return 'The price book tables aren\'t set up in the database yet. Run migrations/2026-11-30-pricebook.sql in the Supabase SQL editor, then reload.';
  }
  return `Couldn't load the price list: ${text}`;
}

export async function renderPrices(ctx) {
  stopWatching.forEach((stop) => stop());
  stopWatching = [];
  const { store } = ctx;
  if (!store.pricebook) {
    ctx.view.innerHTML = `<header class="page-head"><div><p class="eyebrow">Commander price book</p><h1>Prices</h1></div></header>
      <section class="card"><p class="empty">Prices come from the register through the store PC, so they aren't available in this copy of the dashboard.</p></section>`;
    return;
  }

  ctx.view.innerHTML = `
    <header class="page-head">
      <div><p class="eyebrow">Commander price book</p><h1>Prices</h1></div>
      <div class="page-head__actions"><button class="btn btn--primary" type="button" data-refresh>Refresh from Commander</button></div>
    </header>
    <section class="card live-status">
      <p data-summary class="muted">Loading the price list…</p>
      <p data-station class="muted"></p>
      <p data-refresh-status role="status" aria-live="polite"></p>
    </section>
    <section class="card">
      <div class="price-tools no-print">
        <label class="fld price-tools__search"><span class="fld__label">Find an item</span><span class="fld__control"><input type="search" placeholder="Name, UPC or PLU (scan works too)" autocomplete="off" data-q value="${esc(view.q)}"></span></label>
        <label class="fld"><span class="fld__label">Department</span><span class="fld__control"><select data-dept><option value="">All departments</option></select></span></label>
        <label class="fld"><span class="fld__label">Sort by</span><span class="fld__control"><select data-sort>
          <option value="name">Name (A–Z)</option>
          <option value="price-asc">Price (low to high)</option>
          <option value="price-desc">Price (high to low)</option>
          <option value="dept">Department</option>
          <option value="upc">PLU number</option>
        </select></span></label>
      </div>
      <div data-list><p class="muted">Loading…</p></div>
    </section>`;

  const $ = (sel) => ctx.view.querySelector(sel);
  const summary = $('[data-summary]');
  const station = $('[data-station]');
  const status = $('[data-refresh-status]');
  const list = $('[data-list]');
  const qInput = $('[data-q]');
  const deptSelect = $('[data-dept]');
  const sortSelect = $('[data-sort]');
  const refreshButton = $('[data-refresh]');
  sortSelect.value = view.sort;

  const drawList = () => {
    if (!cache?.pull) {
      list.innerHTML = '<p class="empty">No price list yet. Tap <strong>Refresh from Commander</strong>: the store PC reads every PLU from the register, which takes about a minute.</p>';
      return;
    }
    const { lookups } = cache.pull;
    const rows = filterPlus(cache.plus, view);
    const shown = rows.slice(0, view.limit);
    const priced = rows.filter((p) => p.price != null);
    const avg = priced.length ? priced.reduce((a, p) => a + Number(p.price), 0) / priced.length : null;
    list.innerHTML = `
      <p class="muted price-count">${fmt.number(rows.length)} of ${fmt.number(cache.plus.length)} items${view.q || view.dept ? ` · average price ${fmt.money(avg)}` : ''}</p>
      ${rows.length ? `<div class="table-wrap"><table class="table prices-table">
        <thead><tr><th>PLU</th><th>Description</th><th>Department</th><th class="num">Price</th><th>Tax, fees, ID check</th></tr></thead>
        <tbody>${shown.map((p) => rowHtml(p, lookups)).join('')}</tbody>
      </table></div>` : `<p class="empty">Nothing matches${view.q ? ` “${esc(view.q)}”` : ''}${view.dept ? ' in that department' : ''}.</p>`}
      ${rows.length > shown.length ? `<p><button class="btn btn--ghost" type="button" data-more>Show ${fmt.number(Math.min(PAGE, rows.length - shown.length))} more</button> <span class="muted">${fmt.number(rows.length - shown.length)} not shown</span></p>` : ''}`;
    list.querySelector('[data-more]')?.addEventListener('click', () => { view.limit += PAGE; drawList(); });
  };

  const drawFilters = () => {
    const counts = {};
    for (const p of cache?.plus || []) counts[p.department] = (counts[p.department] || 0) + 1;
    const lookups = cache?.pull?.lookups;
    const options = Object.keys(counts).map((n) => [n, deptName(lookups, n === 'null' ? null : Number(n)) || 'No department'])
      .sort((a, b) => a[1].localeCompare(b[1]));
    deptSelect.innerHTML = `<option value="">All departments</option>${options.map(([n, name]) => `<option value="${esc(n)}">${esc(name)} (${counts[n]})</option>`).join('')}`;
    if (view.dept && !counts[view.dept]) view.dept = '';
    deptSelect.value = view.dept;
  };

  const drawSummary = () => {
    if (!cache?.pull) { summary.textContent = 'The price list hasn\'t been read from the Commander yet.'; return; }
    const depts = new Set(cache.plus.map((p) => p.department)).size;
    summary.innerHTML = `<strong>${fmt.number(cache.plus.length)} PLUs</strong> in ${depts} departments · read from the Commander ${esc(when(cache.pull.pulled_at))}`;
  };

  const load = async (force = false) => {
    try {
      if (!cache || force) cache = await store.latestPricebook();
    } catch (err) {
      cache = null;
      summary.innerHTML = pill('bad', setupMessage(err));
      list.innerHTML = '';
      return false;
    }
    drawSummary();
    drawFilters();
    drawList();
    return true;
  };

  const showStation = async () => {
    if (!store.heartbeat) return;
    try {
      const hb = await store.heartbeat();
      const s = stationStatus(hb);
      station.innerHTML = pill(s.tone, s.label);
    } catch { station.textContent = ''; }
  };

  qInput.addEventListener('input', () => { view.q = qInput.value; view.limit = PAGE; drawList(); });
  deptSelect.addEventListener('change', () => { view.dept = deptSelect.value; view.limit = PAGE; drawList(); });
  sortSelect.addEventListener('change', () => { view.sort = sortSelect.value; view.limit = PAGE; drawList(); });

  refreshButton.addEventListener('click', async () => {
    refreshButton.disabled = true;
    status.textContent = 'Asking the store PC to read the price book…';
    let request;
    try {
      request = await store.requestPull('pricebook');
    } catch (err) {
      status.innerHTML = pill('bad', `Couldn't send the request: ${setupMessage(err).replace(/^Couldn't load the price list: /, '')}`);
      refreshButton.disabled = false;
      return;
    }
    const started = Date.now();
    let done = false;
    const finish = (html) => {
      done = true;
      clearInterval(poll);
      stopRequest();
      status.innerHTML = html;
      refreshButton.disabled = false;
    };
    const check = async () => {
      if (done) return;
      const r = await store.getRequest(request.id).catch(() => null);
      if (r?.status === 'running') status.textContent = 'The store PC is reading every PLU from the register (about a minute)…';
      if (r?.status === 'done') {
        await load(true);
        finish(pill('good', `Price list updated: ${fmt.number(cache?.plus?.length || 0)} PLUs`));
        toast('Price list refreshed from the Commander');
      } else if (r?.status === 'error') {
        finish(pill('bad', `The store PC couldn't read the price book: ${r.error || 'unknown error'}`));
      } else if (r?.status === 'pending' && Date.now() - started > PENDING_TIMEOUT) {
        finish(pill('warn', 'No answer from the store PC in a minute. It may be off or offline; the request stays queued and runs when it reconnects.'));
      } else if (Date.now() - started > REFRESH_TIMEOUT) {
        finish(pill('warn', 'This is taking longer than usual. The list will update here when it finishes; reload the page in a few minutes.'));
      }
    };
    const stopRequest = store.watch ? store.watch('cmdr_requests', check, `id=eq.${request.id}`) : () => {};
    const poll = setInterval(check, 3000);
    stopWatching.push(() => { clearInterval(poll); stopRequest(); });
  });

  await Promise.all([load(), showStation()]);

  const leave = () => {
    if (!location.hash.startsWith('#/prices')) {
      stopWatching.forEach((stop) => stop());
      stopWatching = [];
      window.removeEventListener('hashchange', leave);
    }
  };
  window.addEventListener('hashchange', leave);
}
