// Prices: the Commander's PLU price book, read by the store PC.
// "Refresh from Commander" queues a cmdr_requests job; the store PC reads every PLU with the
// read-only vPLUs command and saves them to cmdr_pricebook.
// Changing prices (phase 2): click a price, or tick several items and set one price. Every
// change is confirmed first ("COKE 2L: $4.09 → $4.99"), then queued as cmdr_price_changes rows
// plus a 'price_change' request. The store PC saves each one on the Commander, reads it back
// and records the result on its row, which is also the change log shown at the bottom.
// This page never talks to the Commander itself.

import { fmt, esc, pill, toast } from '../ui.js';
import { stationStatus } from './live.js';
import { PRESETS, ADD_SENDING_ON, normalizeUpc, cleanDescription, departmentSetups, departmentList } from '../pricebook-add.js';
import { canScan, scanBarcode } from '../barcode-scan.js';

const scanButton = (attr) => (canScan() ? `<button class="btn btn--ghost btn--small scan-btn" type="button" ${attr} aria-label="Scan a barcode with the camera">Scan</button>` : '');

const REFRESH_TIMEOUT = 4 * 60 * 1000;
const PENDING_TIMEOUT = 60 * 1000;
const PAGE = 200;
const SAVE_TIMEOUT = 5 * 60 * 1000;
const MAX_BATCH = 300;

let cache = null; // { pull, plus } while the dashboard stays open
const view = { q: '', dept: '', sort: 'name', limit: PAGE };
const selected = new Set(); // keys (upc/modifier) ticked for a bulk price
let editing = null; // key of the row whose price is being typed
let pending = null; // [{ p, price }] waiting for "Save to register"
let addOpen = false;
const addDraft = { upc: '', description: '', price: '', preset: '', dept: '', deptSetup: null };
let stopWatching = [];

// Items the register sold in the last UNKNOWN_DAYS days whose barcode isn't in the price book
// (the register's item report shows them as NO DESCRIPTION, with no department or tax), most
// sales first: [{ upc, units, sales, days, lastSold, lastPrice }].
const UNKNOWN_DAYS = 90;
const digitsKey = (upc) => String(upc || '').replace(/\D/g, '').replace(/^0+/, '');
export function soldNotInPricebook(items, plus, today) {
  const known = new Set((plus || []).map((p) => digitsKey(p.upc)));
  const since = new Date(Date.parse(`${today}T12:00:00Z`) - UNKNOWN_DAYS * 86400000).toISOString().slice(0, 10);
  const out = {};
  for (const i of items || []) {
    const key = digitsKey(i.upc);
    if (!key || known.has(key) || i.business_date < since) continue;
    const t = out[key] ||= { upc: String(i.upc).replace(/\D/g, ''), units: 0, sales: 0, days: new Set(), lastSold: '', lastPrice: null };
    t.units += Number(i.units) || 0;
    t.sales += Number(i.sales) || 0;
    t.days.add(i.business_date);
    if (i.business_date >= t.lastSold) {
      t.lastSold = i.business_date;
      const price = Number(i.price) || (Number(i.units) ? Number(i.sales) / Number(i.units) : null);
      if (price) t.lastPrice = Math.round(price * 100) / 100;
    }
  }
  return Object.values(out).map((t) => ({ ...t, days: t.days.size, sales: Math.round(t.sales * 100) / 100 }))
    .sort((a, b) => b.sales - a.sales || b.lastSold.localeCompare(a.lastSold));
}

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
export const keyOf = (p) => `${p.upc}/${p.modifier || '000'}`;

// Dollars and cents, more than $0 and less than $1,000. Returns a number or an error message.
export function parsePrice(text) {
  const t = String(text ?? '').trim().replace(/^\$/, '');
  if (!/^\d{1,3}(\.\d{1,2})?$|^\.\d{1,2}$/.test(t)) return { error: 'Enter dollars and cents, like 4.99' };
  const n = Math.round(Number(t) * 100) / 100;
  if (!(n > 0)) return { error: 'The price must be more than $0' };
  if (n >= 1000) return { error: 'The price must be less than $1,000' };
  return { price: n };
}

// The confirm line the owner sees: "COKE 2L: $4.09 → $4.99".
export const changeLine = (p, price) => `${p.description}: ${fmt.money(Number(p.price))} → ${fmt.money(price)}`;

function bigChange(p, price) {
  const old = Number(p.price);
  return old > 0 && (Math.abs(price - old) / old > 0.5 || Math.abs(price - old) >= 10);
}

// A short label for the change log: which browser and device sent the change.
function deviceLabel() {
  const ua = navigator.userAgent;
  const browser = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : /Firefox\//.test(ua) ? 'Firefox' : 'Browser';
  const os = /iPhone|iPad/.test(ua) ? 'iPhone/iPad' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : 'device';
  return `${browser} on ${os}`;
}

const RESULT = {
  pending: ['idle', 'Waiting for the store PC'],
  running: ['idle', 'Saving…'],
  done: ['good', 'Saved'],
  unchanged: ['good', 'Already that price'],
  mismatch: ['bad', 'Saved, but the register reads back differently'],
  refused: ['warn', 'Not sent'],
  error: ['bad', 'Failed'],
};
const resultPill = (status) => pill(...(RESULT[status] || ['idle', status]));
const FINAL = new Set(['done', 'unchanged', 'mismatch', 'refused', 'error']);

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
  const key = keyOf(p);
  const priceCell = editing === key
    ? `<span class="price-edit"><input class="cell-input" type="text" inputmode="decimal" value="${p.price == null ? '' : Number(p.price).toFixed(2)}" aria-label="New price for ${esc(p.description)}" data-edit-input>
        <button class="btn btn--primary btn--small" type="button" data-edit-review>Review</button>
        <button class="btn btn--ghost btn--small" type="button" data-edit-cancel>Cancel</button></span>`
    : `<button class="price-btn" type="button" data-edit="${esc(key)}" title="Change the price">${p.price == null ? '—' : fmt.money(Number(p.price))}</button>`;
  return `<tr class="${selected.has(key) ? 'is-selected' : ''}">
    <td class="pick"><input type="checkbox" data-pick="${esc(key)}" ${selected.has(key) ? 'checked' : ''} aria-label="Select ${esc(p.description)}"></td>
    <td data-label="PLU" class="mono">${esc(pluLabel(p))}</td>
    <td data-label="Description"><strong>${esc(p.description)}</strong>${p.sell_unit != null && Number(p.sell_unit) !== 1 ? ` <span class="muted">sell unit ${esc(p.sell_unit)}</span>` : ''}</td>
    <td data-label="Department"${pcode ? ` title="Product code: ${esc(pcode)}"` : ''}>${esc(deptName(lookups, p.department))}</td>
    <td data-label="Price" class="num">${priceCell}</td>
    <td data-label="Tax and fees" class="price-extras">${extras}</td>
  </tr>`;
}

function setupMessage(err) {
  const text = String(err?.message || err);
  if (/cmdr_price_changes|batch_id/i.test(text)) {
    return 'Price changes aren\'t set up in the database yet. Run migrations/2026-11-30-price-changes.sql in the Supabase SQL editor, then reload.';
  }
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
      <div class="page-head__actions"><button class="btn btn--ghost" type="button" data-add-open>Add item</button><button class="btn btn--primary" type="button" data-refresh>Refresh from Commander</button></div>
    </header>
    <section class="card" data-add hidden></section>
    <section class="card live-status">
      <p data-summary class="muted">Loading the price list…</p>
      <p data-station class="muted"></p>
      <p data-refresh-status role="status" aria-live="polite"></p>
    </section>
    <section class="card" data-unknown hidden></section>
    <section class="card">
      <div class="price-tools no-print">
        <label class="fld price-tools__search"><span class="fld__label">Find an item</span><span class="fld__control"><input type="search" placeholder="Name, UPC or PLU (scan works too)" autocomplete="off" data-q value="${esc(view.q)}">${scanButton('data-scan-search')}</span></label>
        <label class="fld"><span class="fld__label">Department</span><span class="fld__control"><select data-dept><option value="">All departments</option></select></span></label>
        <label class="fld"><span class="fld__label">Sort by</span><span class="fld__control"><select data-sort>
          <option value="name">Name (A–Z)</option>
          <option value="price-asc">Price (low to high)</option>
          <option value="price-desc">Price (high to low)</option>
          <option value="dept">Department</option>
          <option value="upc">PLU number</option>
        </select></span></label>
      </div>
      <div data-confirm></div>
      <div data-bulk></div>
      <div data-list><p class="muted">Loading…</p></div>
    </section>
    <section class="card">
      <div class="card__head"><h2 class="card__title">Price change log</h2><span class="muted">Every change sent from this page, newest first</span></div>
      <div data-log><p class="muted">Loading…</p></div>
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
  const confirmBox = $('[data-confirm]');
  const bulkBox = $('[data-bulk]');
  const logBox = $('[data-log]');
  const addBox = $('[data-add]');
  const unknownBox = $('[data-unknown]');
  sortSelect.value = view.sort;
  const byKey = () => new Map((cache?.plus || []).map((p) => [keyOf(p), p]));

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
        <thead><tr><th class="pick"><input type="checkbox" data-pick-all aria-label="Select all shown" ${shown.length && shown.every((p) => selected.has(keyOf(p))) ? 'checked' : ''}></th><th>PLU</th><th>Description</th><th>Department</th><th class="num">Price</th><th>Tax, fees, ID check</th></tr></thead>
        <tbody>${shown.map((p) => rowHtml(p, lookups)).join('')}</tbody>
      </table></div>` : `<p class="empty">Nothing matches${view.q ? ` “${esc(view.q)}”` : ''}${view.dept ? ' in that department' : ''}.</p>`}
      ${rows.length > shown.length ? `<p><button class="btn btn--ghost" type="button" data-more>Show ${fmt.number(Math.min(PAGE, rows.length - shown.length))} more</button> <span class="muted">${fmt.number(rows.length - shown.length)} not shown</span></p>` : ''}`;
    list.querySelector('[data-more]')?.addEventListener('click', () => { view.limit += PAGE; drawList(); });
    list.querySelector('[data-pick-all]')?.addEventListener('change', (event) => {
      for (const p of shown) { if (event.target.checked) selected.add(keyOf(p)); else selected.delete(keyOf(p)); }
      drawList();
      drawBulk();
    });
    const input = list.querySelector('[data-edit-input]');
    if (input) { input.focus(); input.select(); }
  };

  // ---- Bulk: one price for every ticked item ----
  const drawBulk = () => {
    if (!selected.size) { bulkBox.innerHTML = ''; return; }
    bulkBox.innerHTML = `<div class="bulk-bar no-print">
      <strong>${fmt.number(selected.size)} selected</strong>
      <label class="fld bulk-bar__price"><span class="fld__label">Set them all to</span><span class="fld__control"><span class="fld__affix">$</span><input type="text" inputmode="decimal" placeholder="4.99" data-bulk-price></span></label>
      <button class="btn btn--primary" type="button" data-bulk-review>Review</button>
      <button class="btn btn--ghost" type="button" data-bulk-clear>Clear selection</button>
      <span class="muted" data-bulk-error role="alert"></span>
    </div>`;
    const priceInput = bulkBox.querySelector('[data-bulk-price]');
    const go = () => {
      const r = parsePrice(priceInput.value);
      bulkBox.querySelector('[data-bulk-error]').textContent = r.error || '';
      if (r.error) { priceInput.focus(); return; }
      const map = byKey();
      review([...selected].map((k) => map.get(k)).filter(Boolean).map((p) => ({ p, price: r.price })));
    };
    bulkBox.querySelector('[data-bulk-review]').addEventListener('click', go);
    priceInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
    bulkBox.querySelector('[data-bulk-clear]').addEventListener('click', () => { selected.clear(); drawBulk(); drawList(); });
  };

  // ---- Confirm step ----
  const review = (changes) => {
    const real = changes.filter((c) => Number(c.p.price) !== c.price);
    const same = changes.length - real.length;
    if (!real.length) { toast(same === 1 ? 'That is already the price' : 'Those are already that price'); return; }
    if (real.length > MAX_BATCH) { toast(`That's ${real.length} changes; do ${MAX_BATCH} or fewer at a time.`); return; }
    pending = real;
    const big = real.filter((c) => bigChange(c.p, c.price));
    confirmBox.innerHTML = `<div class="confirm-box" role="dialog" aria-label="Confirm price changes">
      <h3 class="card__sub">Change ${real.length === 1 ? 'this price' : `${real.length} prices`} at the register?</h3>
      <ul class="confirm-list">${real.slice(0, 50).map((c) => `<li${bigChange(c.p, c.price) ? ' class="is-big"' : ''}>${esc(changeLine(c.p, c.price))}</li>`).join('')}${real.length > 50 ? `<li class="muted">…and ${real.length - 50} more</li>` : ''}</ul>
      ${same ? `<p class="muted">${same} already at that price; left out.</p>` : ''}
      ${big.length ? `<p>${pill('warn', `${big.length === 1 ? 'One change is' : `${big.length} changes are`} more than half the old price or $10+. Check before saving.`)}</p>` : ''}
      <p class="muted">The store PC saves each one on the Commander, then reads it back to check. Cashiers see the new price on the next sale.</p>
      <div class="button-row"><button class="btn btn--primary" type="button" data-confirm-save>Save to register</button><button class="btn btn--ghost" type="button" data-confirm-cancel>Cancel</button></div>
    </div>`;
    confirmBox.scrollIntoView({ behavior: 'smooth', block: 'center' });
    confirmBox.querySelector('[data-confirm-cancel]').addEventListener('click', () => { pending = null; confirmBox.innerHTML = ''; });
    confirmBox.querySelector('[data-confirm-save]').addEventListener('click', save);
  };

  // ---- Save, then follow each item until the store PC reports back ----
  const save = async () => {
    if (!pending) return;
    const changes = pending;
    pending = null;
    await send(changes.map((c) => ({
      upc: c.p.upc, modifier: c.p.modifier || '000', description: c.p.description, old_price: Number(c.p.price), new_price: c.price,
    })), confirmBox, () => { editing = null; selected.clear(); drawBulk(); });
  };

  // Queue changes (price changes and/or new items) for the store PC, then follow each one until
  // it reports back, showing the results in `box`.
  const lineFor = (r) => (r.action === 'add'
    ? `${esc(r.description)}: new item at ${fmt.money(Number(r.new_price))}`
    : `${esc(r.description)}: ${fmt.money(Number(r.old_price))} → ${fmt.money(Number(r.new_price))}`);
  const send = async (payload, box, onSent) => {
    const adds = payload.filter((c) => c.action === 'add').length;
    box.innerHTML = `<div class="confirm-box"><p>${pill('idle', `Sending ${payload.length === 1 ? (adds ? 'the new item' : 'the change') : `${payload.length} changes`} to the store PC…`)}</p></div>`;
    let sent;
    try {
      sent = await store.requestPriceChanges(payload, deviceLabel());
    } catch (err) {
      box.innerHTML = `<div class="confirm-box"><p>${pill('bad', `Couldn't send: ${setupMessage(err).replace(/^Couldn't load the price list: /, '')}`)}</p></div>`;
      return;
    }
    onSent?.();
    const started = Date.now();
    let finished = false;
    const show = (rows, note = '') => {
      box.innerHTML = `<div class="confirm-box">
        <h3 class="card__sub">${rows.every((r) => FINAL.has(r.status)) ? 'Done' : 'Saving at the register…'}</h3>
        <ul class="result-list">${rows.map((r) => `<li><span>${lineFor(r)}</span> ${resultPill(r.status)}${(r.status === 'done' || r.status === 'unchanged') && r.register_after != null ? ` <span class="muted">${r.action === 'add' ? 'added; the register reads it back' : 'register reads back'} ${fmt.money(Number(r.register_after))}</span>` : r.message ? ` <span class="muted">${esc(r.message)}</span>` : ''}</li>`).join('')}</ul>
        ${note ? `<p class="muted">${esc(note)}</p>` : ''}
        ${rows.every((r) => FINAL.has(r.status)) ? '<div class="button-row"><button class="btn btn--ghost btn--small" type="button" data-result-close>Close</button></div>' : ''}
      </div>`;
      box.querySelector('[data-result-close]')?.addEventListener('click', () => { box.innerHTML = ''; });
    };
    const check = async () => {
      if (finished) return;
      const rows = await store.getPriceChanges(sent.batchId).catch(() => null);
      if (!rows) return;
      if (rows.every((r) => FINAL.has(r.status))) {
        finished = true;
        clearInterval(poll);
        stopRequest();
        const map = byKey();
        for (const r of rows) {
          const key = `${r.upc}/${r.modifier || '000'}`;
          const p = map.get(key);
          if (r.action === 'add' && !p && (r.status === 'done' || r.status === 'mismatch') && r.register_after != null && cache) {
            const it = r.item || {};
            cache.plus.push({ upc: r.upc, modifier: r.modifier || '000', description: r.description, price: Number(r.register_after), sell_unit: 1,
              department: it.department, product_code: it.product_code, fees: it.fees || [], taxes: it.taxes || [], flags: [1, 5], id_checks: it.id_checks || [], blue_laws: [] });
          } else if (p && r.register_after != null) p.price = Number(r.register_after);
        }
        show(rows);
        drawFilters();
        drawList();
        drawUnknown();
        drawLog();
        const ok = rows.filter((r) => r.status === 'done' || r.status === 'unchanged').length;
        const what = adds && adds === rows.length ? (ok === 1 ? 'Item added' : `${ok} items added`) : (ok === 1 ? 'Price saved' : `${ok} prices saved`);
        toast(ok === rows.length ? `${what} and checked at the register` : `${ok} of ${rows.length} done; see the results`);
        return;
      }
      const age = Date.now() - started;
      const waiting = rows.every((r) => r.status === 'pending');
      if (waiting && age > PENDING_TIMEOUT) show(rows, 'No answer from the store PC yet. It may be off or offline; the changes stay queued and run when it reconnects.');
      else if (age > SAVE_TIMEOUT) show(rows, 'This is taking longer than usual. Results will appear in the change log below.');
      else show(rows);
    };
    const stopRequest = store.watch ? store.watch('cmdr_requests', check, `id=eq.${sent.requestId}`) : () => {};
    const poll = setInterval(check, 2500);
    stopWatching.push(() => { clearInterval(poll); stopRequest(); });
    check();
  };

  // ---- Add item (phase 3) ----
  const lookupName = (group, n) => cache?.pull?.lookups?.[group]?.[String(n)];
  const presetSummary = (preset) => {
    const pad = (n) => String(n).padStart(4, '0');
    const parts = [
      `${lookupName('departments', preset.department) || `Dept ${preset.department}`} (${pad(preset.department)})`,
      `product code ${pad(preset.product_code)} ${lookupName('prodCodes', preset.product_code) || ''}`.trim(),
      `tax ${preset.taxes.map((t) => lookupName('taxRates', t) || `#${t}`).join(' + ') || 'none'}`,
      preset.fees.length ? `fee ${preset.fees.map((f) => lookupName('fees', f) || `#${f}`).join(', ')}` : 'no fee',
      preset.id_checks.length ? `ID check ${preset.id_checks.map((i) => lookupName('ageValidations', i) || `#${i}`).join(', ')}` : 'no ID check',
    ];
    return parts.join(' · ');
  };
  const existing = (plu) => (cache?.plus || []).find((p) => p.upc === plu);

  // ---- Sold but not in the price book ----
  let unknownAll = false;
  const drawUnknown = () => {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());
    const rows = cache?.pull && ctx.cmdr?.items?.length ? soldNotInPricebook(ctx.cmdr.items, cache.plus, today) : [];
    unknownBox.hidden = !rows.length;
    if (!rows.length) { unknownBox.innerHTML = ''; return; }
    const shown = unknownAll ? rows : rows.slice(0, 10);
    const total = rows.reduce((a, r) => a + r.sales, 0);
    unknownBox.innerHTML = `
      <div class="card__head"><h2 class="card__title">Sold but not in the price book</h2><span class="muted">${rows.length} barcode${rows.length === 1 ? '' : 's'} · ${fmt.money(total)} in the last ${UNKNOWN_DAYS} days</span></div>
      <p class="muted">The register sold these barcodes but has no item set up for them, so they show as NO DESCRIPTION with no department or sales tax. Tap <strong>Add</strong> to set one up; the UPC and the price it sold at are filled in.</p>
      <div class="table-wrap"><table class="table unknown-table">
        <thead><tr><th>UPC</th><th class="num">Units</th><th class="num">Sales</th><th class="num">Sold at</th><th>Last sold</th><th></th></tr></thead>
        <tbody>${shown.map((r) => `<tr>
          <td data-label="UPC" class="mono">${esc(r.upc.length === 14 && r.upc.startsWith('00') ? r.upc.slice(2) : r.upc)}</td>
          <td data-label="Units" class="num">${fmt.number(r.units)}</td>
          <td data-label="Sales" class="num">${fmt.money(r.sales)}</td>
          <td data-label="Sold at" class="num">${r.lastPrice != null ? fmt.money(r.lastPrice) : '—'}</td>
          <td data-label="Last sold">${esc(fmt.date(r.lastSold, { month: 'short', day: 'numeric' }))}${r.days > 1 ? ` <span class="muted">· ${r.days} days</span>` : ''}</td>
          <td class="num"><button class="btn btn--ghost btn--small" type="button" data-add-unknown="${esc(r.upc)}" data-price="${r.lastPrice ?? ''}">Add</button></td>
        </tr>`).join('')}</tbody>
      </table></div>
      ${rows.length > shown.length ? `<p><button class="btn btn--ghost btn--small" type="button" data-unknown-all>Show all ${rows.length}</button></p>` : ''}`;
    unknownBox.querySelector('[data-unknown-all]')?.addEventListener('click', () => { unknownAll = true; drawUnknown(); });
    unknownBox.querySelectorAll('[data-add-unknown]').forEach((button) => button.addEventListener('click', () => {
      const d = button.dataset.addUnknown;
      Object.assign(addDraft, { upc: d.length === 14 && d.startsWith('00') ? d.slice(2) : d, description: '', price: button.dataset.price ? Number(button.dataset.price).toFixed(2) : '' });
      addOpen = true;
      drawAdd();
      addBox.scrollIntoView({ behavior: 'smooth', block: 'start' });
      addBox.querySelector('[name="description"]')?.focus({ preventScroll: true });
    }));
  };

  const drawAdd = () => {
    addBox.hidden = !addOpen;
    if (!addOpen) { addBox.innerHTML = ''; return; }
    addBox.innerHTML = `
      <div class="card__head"><h2 class="card__title">Add an item</h2><button class="btn btn--ghost btn--small" type="button" data-add-close>Close</button></div>
      <form class="add-form" data-add-form novalidate>
        <div class="fields">
          <label class="fld"><span class="fld__label">UPC</span><span class="fld__control"><input name="upc" inputmode="numeric" autocomplete="off" placeholder="Scan or type the 12-digit UPC" value="${esc(addDraft.upc)}">${scanButton('data-scan-upc')}</span><span class="fld__hint" data-upc-status></span></label>
          <label class="fld"><span class="fld__label">Name on the register</span><span class="fld__control"><input name="description" maxlength="40" autocomplete="off" placeholder="KUMI 6 STRAWBERRY FANTA" value="${esc(addDraft.description)}"></span><span class="fld__hint" data-desc-status>Up to 40 characters; saved in capitals.</span></label>
          <label class="fld"><span class="fld__label">Price</span><span class="fld__control"><span class="fld__affix">$</span><input name="price" inputmode="decimal" autocomplete="off" placeholder="24.99" value="${esc(addDraft.price)}"></span></label>
        </div>
        <fieldset class="preset-pick"><legend class="fld__label">Type</legend>
          ${Object.entries(PRESETS).map(([key, preset]) => `<label class="preset-option${addDraft.preset === key ? ' is-on' : ''}"><input type="radio" name="preset" value="${key}" ${addDraft.preset === key ? 'checked' : ''}>
            <span><strong>${esc(preset.label)}</strong> <span class="muted">${esc(preset.hint)}</span><br><span class="muted">${esc(presetSummary(preset))}</span></span></label>`).join('')}
          <label class="preset-option${addDraft.preset === 'dept' ? ' is-on' : ''}"><input type="radio" name="preset" value="dept" ${addDraft.preset === 'dept' ? 'checked' : ''}>
            <span><strong>By department</strong> <span class="muted">anything else</span><br><span class="muted">Pick the department; the tax, fee and ID check fill in from how your other items in it are set up.</span></span></label>
        </fieldset>
        <div data-dept-panel></div>
        <p class="muted" data-add-error role="alert"></p>
        <div class="button-row"><button class="btn btn--primary" type="submit">Review</button></div>
      </form>
      <div data-add-confirm></div>`;
    const form = addBox.querySelector('[data-add-form]');
    const upcStatus = addBox.querySelector('[data-upc-status]');
    const showUpc = () => {
      addDraft.upc = form.upc.value;
      if (!form.upc.value.trim()) { upcStatus.textContent = 'The check digit is checked before anything is sent.'; return null; }
      const r = normalizeUpc(form.upc.value);
      if (r.error) { upcStatus.innerHTML = pill('bad', r.error); return null; }
      const dup = existing(r.plu);
      if (dup) {
        upcStatus.innerHTML = `${pill('warn', `Already on the register: ${dup.description} (${fmt.money(Number(dup.price))})`)} <button class="link link--button" type="button" data-show-plu="${esc(r.plu)}">Show it in the list</button>`;
        upcStatus.querySelector('[data-show-plu]').addEventListener('click', () => { view.q = r.plu; qInput.value = r.plu; view.limit = PAGE; drawList(); list.scrollIntoView({ behavior: 'smooth' }); });
        return null;
      }
      upcStatus.innerHTML = `${pill('good', `PLU ${r.plu}`)}${r.note ? ` <span class="muted">${esc(r.note)}</span>` : ''} <span class="muted">Not in the price book yet.</span>`;
      return r;
    };
    showUpc();
    form.upc.addEventListener('input', showUpc);
    addBox.querySelector('[data-scan-upc]')?.addEventListener('click', async () => {
      const code = await scanBarcode({ title: 'Scan the item\'s barcode' });
      if (!code) return;
      form.upc.value = code;
      showUpc();
      form.description.focus();
    });
    form.description.addEventListener('input', () => { addDraft.description = form.description.value; });
    form.price.addEventListener('input', () => { addDraft.price = form.price.value; });
    // ---- By department ----
    const deptPanel = addBox.querySelector('[data-dept-panel]');
    const pad = (n) => String(n).padStart(4, '0');
    const drawDept = () => {
      if (addDraft.preset !== 'dept') { deptPanel.innerHTML = ''; return; }
      const lookups = cache?.pull?.lookups || {};
      const depts = departmentList(cache?.plus, lookups);
      const setups = addDraft.dept ? departmentSetups(cache?.plus, addDraft.dept) : [];
      const total = setups.reduce((a, x) => a + x.count, 0);
      const ds = addDraft.deptSetup;
      const usedCodes = [...new Set([...setups.map((x) => x.product_code), ...(cache?.plus || []).map((x) => x.product_code)])].filter((c) => c != null);
      const opt = (value, label, on) => `<option value="${esc(value)}" ${on ? 'selected' : ''}>${esc(label)}</option>`;
      const same = ds && setups[0] && JSON.stringify({ ...setups[0], count: 0 }) === JSON.stringify({ ...ds, count: 0 });
      deptPanel.innerHTML = `<div class="dept-panel">
        <label class="fld"><span class="fld__label">Department</span><span class="fld__control"><select data-dept-pick>
          <option value="">Choose a department…</option>${depts.map((d) => opt(d.department, `${d.name} (${d.count} item${d.count === 1 ? "" : "s"})`, String(d.department) === String(addDraft.dept))).join('')}
        </select></span></label>
        ${ds ? `<p class="muted">${same ? `Filled in from how ${setups[0].count} of your ${total} ${esc(lookups.departments?.[addDraft.dept] || '')} items are set up.` : 'Changed from the usual setup for this department.'}${setups.length > 1 ? ` (${setups.length} different setups in this department.)` : ''}</p>
        <div class="dept-fields">
          <label class="fld"><span class="fld__label">Product code</span><span class="fld__control"><select data-dept-pcode>${usedCodes.map((c) => opt(c, `${pad(c)} ${lookups.prodCodes?.[c] || ''}`, Number(c) === Number(ds.product_code))).join('')}</select></span></label>
          <label class="fld"><span class="fld__label">Fee</span><span class="fld__control"><select data-dept-fee>${opt('', 'No fee', !ds.fees.length)}${Object.entries(lookups.fees || {}).map(([k, v]) => opt(k, v, ds.fees.includes(Number(k)))).join('')}</select></span></label>
          <label class="fld"><span class="fld__label">ID check</span><span class="fld__control"><select data-dept-id>${opt('', 'No ID check', !ds.id_checks.length)}${Object.entries(lookups.ageValidations || {}).map(([k, v]) => opt(k, v, ds.id_checks.includes(Number(k)))).join('')}</select></span></label>
          <fieldset class="dept-taxes"><legend class="fld__label">Tax</legend>${Object.entries(lookups.taxRates || {}).map(([k, v]) => `<label><input type="checkbox" data-dept-tax value="${esc(k)}" ${ds.taxes.includes(Number(k)) ? 'checked' : ''}> ${esc(v)}</label>`).join('')}${!Object.keys(lookups.taxRates || {}).length ? '<span class="muted">No tax rates in the price book</span>' : ''}</fieldset>
        </div>` : ''}
      </div>`;
      deptPanel.querySelector('[data-dept-pick]').addEventListener('change', (e) => {
        addDraft.dept = e.target.value;
        const top = addDraft.dept ? departmentSetups(cache?.plus, addDraft.dept)[0] : null;
        addDraft.deptSetup = top ? { product_code: top.product_code, fees: top.fees, taxes: top.taxes, id_checks: top.id_checks } : null;
        drawDept();
      });
      const read = () => {
        addDraft.deptSetup = {
          product_code: Number(deptPanel.querySelector('[data-dept-pcode]').value),
          fees: deptPanel.querySelector('[data-dept-fee]').value ? [Number(deptPanel.querySelector('[data-dept-fee]').value)] : [],
          id_checks: deptPanel.querySelector('[data-dept-id]').value ? [Number(deptPanel.querySelector('[data-dept-id]').value)] : [],
          taxes: [...deptPanel.querySelectorAll('[data-dept-tax]:checked')].map((x) => Number(x.value)).sort((x, y) => x - y),
        };
        drawDept();
      };
      deptPanel.querySelectorAll('[data-dept-pcode], [data-dept-fee], [data-dept-id], [data-dept-tax]').forEach((el) => el.addEventListener('change', read));
    };
    const currentPreset = () => {
      if (addDraft.preset !== 'dept') return PRESETS[addDraft.preset];
      if (!addDraft.dept || !addDraft.deptSetup) return null;
      return { label: 'By department', department: Number(addDraft.dept), ...addDraft.deptSetup };
    };
    drawDept();

    form.addEventListener('change', (event) => {
      if (event.target.name !== 'preset') return;
      addDraft.preset = event.target.value;
      form.querySelectorAll('.preset-option').forEach((el) => el.classList.toggle('is-on', el.querySelector('input').checked));
      drawDept();
    });
    addBox.querySelector('[data-add-close]').addEventListener('click', () => { addOpen = false; drawAdd(); });
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const errorBox = addBox.querySelector('[data-add-error]');
      const u = showUpc();
      const d = cleanDescription(form.description.value);
      const pr = parsePrice(form.price.value);
      const preset = currentPreset();
      const problem = !form.upc.value.trim() ? 'Scan or type the UPC.' : !u ? 'Fix the UPC first (see above).' : d.error || pr.error
        || (!preset ? (addDraft.preset === 'dept' ? 'Choose the department.' : 'Pick the type.') : '');
      errorBox.textContent = problem;
      if (problem) return;
      const item = { upc: u.plu, upc12: u.upc, description: d.description, price: pr.price, preset: addDraft.preset, ...preset };
      const box = addBox.querySelector('[data-add-confirm]');
      box.innerHTML = `<div class="confirm-box">
        <h3 class="card__sub">Add this item to the register?</h3>
        <ul class="confirm-list"><li>${esc(item.description)}: ${fmt.money(item.price)}</li></ul>
        <p>PLU <span class="mono">${esc(item.upc)}</span> · ${esc(presetSummary(preset))}</p>
        ${ADD_SENDING_ON
          ? '<div class="button-row"><button class="btn btn--primary" type="button" data-add-save>Add to register</button><button class="btn btn--ghost" type="button" data-add-cancel>Cancel</button></div>'
          : `<p>${pill('warn', 'Sending new items to the register isn\'t switched on yet')}</p>
            <p class="muted">It will be, right after the first add is watched in the config site, so the request matches exactly. For now, add it in the config site (Store Operations → PLUs → Add) with these values:</p>
            <table class="table cheat-sheet"><tbody>
              <tr><th>PLU</th><td class="mono">${esc(item.upc.slice(0, 13))}</td><td class="muted">13 digits; the check digit box should then show ${esc(item.upc.slice(13))}</td></tr>
              <tr><th>Modifier</th><td class="mono">000</td><td></td></tr>
              <tr><th>Description</th><td>${esc(item.description)}</td><td></td></tr>
              <tr><th>Price</th><td>${item.price.toFixed(2)}</td><td></td></tr>
              <tr><th>Department</th><td>${String(preset.department).padStart(4, '0')} ${esc(lookupName('departments', preset.department) || '')}</td><td></td></tr>
              <tr><th>Product code</th><td>${String(preset.product_code).padStart(4, '0')} ${esc(lookupName('prodCodes', preset.product_code) || '')}</td><td></td></tr>
              <tr><th>Fees</th><td>${esc(preset.fees.map((f) => `${f} - ${lookupName('fees', f) || ''}`).join(', ') || 'none')}</td><td></td></tr>
              <tr><th>ID check</th><td>${esc(preset.id_checks.map((i) => `${i} - ${lookupName('ageValidations', i) || ''}`).join(', ') || 'none')}</td><td></td></tr>
              <tr><th>Taxes</th><td>${esc(preset.taxes.map((t) => `${t} - ${lookupName('taxRates', t) || ''}`).join(', ') || 'none')}</td><td></td></tr>
            </tbody></table>
            <div class="button-row"><button class="btn btn--ghost" type="button" data-add-cancel>Close</button></div>`}
      </div>`;
      box.scrollIntoView({ behavior: 'smooth', block: 'center' });
      box.querySelector('[data-add-cancel]')?.addEventListener('click', () => { box.innerHTML = ''; });
      box.querySelector('[data-add-save]')?.addEventListener('click', () => {
        if (existing(item.upc)) { box.innerHTML = `<div class="confirm-box"><p>${pill('warn', 'That item is already on the register; not adding it again.')}</p></div>`; return; }
        send([{
          action: 'add', upc: item.upc, modifier: '000', description: item.description, old_price: null, new_price: item.price,
          item: { preset: item.preset, department: preset.department, product_code: preset.product_code, fees: preset.fees, taxes: preset.taxes, id_checks: preset.id_checks },
        }], box, () => { addDraft.upc = ''; addDraft.description = ''; addDraft.price = ''; });
      });
    });
    form.upc.focus();
  };
  ctx.view.querySelector('[data-add-open]').addEventListener('click', () => { addOpen = !addOpen; drawAdd(); if (addOpen) addBox.scrollIntoView({ behavior: 'smooth' }); });

  // ---- Change log ----
  const drawLog = async () => {
    if (!store.recentPriceChanges) { logBox.innerHTML = ''; return; }
    let rows;
    try {
      rows = await store.recentPriceChanges(100);
    } catch (err) {
      logBox.innerHTML = `<p class="muted">${esc(setupMessage(err))}</p>`;
      return;
    }
    logBox.innerHTML = rows.length ? `<div class="table-wrap"><table class="table log-table">
      <thead><tr><th>When</th><th>Item</th><th class="num">Old</th><th class="num">New</th><th>Result</th><th>Sent from</th></tr></thead>
      <tbody>${rows.map((r) => `<tr>
        <td data-label="When">${esc(when(r.requested_at).replace(/ \(.*\)$/, ''))}</td>
        <td data-label="Item"><strong>${esc(r.description)}</strong><br><span class="muted mono">${esc(r.upc)}</span></td>
        <td data-label="Old" class="num">${r.action === 'add' ? '<span class="muted">New item</span>' : fmt.money(r.old_price == null ? null : Number(r.old_price))}</td>
        <td data-label="New" class="num"><strong>${fmt.money(Number(r.new_price))}</strong></td>
        <td data-label="Result">${resultPill(r.status)}${r.status === 'mismatch' || r.status === 'refused' || r.status === 'error' ? `<br><span class="muted">${esc(r.message || '')}</span>` : r.register_after != null ? `<br><span class="muted">Register reads ${fmt.money(Number(r.register_after))}</span>` : ''}</td>
        <td data-label="Sent from">Admin · ${esc(r.requested_from || '—')}</td>
      </tr>`).join('')}</tbody></table></div>` : '<p class="empty">No price changes yet.</p>';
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
    drawUnknown();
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

  list.addEventListener('click', (event) => {
    const editBtn = event.target.closest('[data-edit]');
    if (editBtn) { editing = editBtn.dataset.edit; drawList(); return; }
    if (event.target.closest('[data-edit-cancel]')) { editing = null; drawList(); return; }
    if (event.target.closest('[data-edit-review]')) reviewEdit();
  });
  list.addEventListener('keydown', (event) => {
    if (!event.target.matches('[data-edit-input]')) return;
    if (event.key === 'Enter') { event.preventDefault(); reviewEdit(); }
    if (event.key === 'Escape') { editing = null; drawList(); }
  });
  list.addEventListener('change', (event) => {
    const box = event.target.closest('[data-pick]');
    if (!box) return;
    if (box.checked) selected.add(box.dataset.pick); else selected.delete(box.dataset.pick);
    box.closest('tr').classList.toggle('is-selected', box.checked);
    drawBulk();
  });
  const reviewEdit = () => {
    const input = list.querySelector('[data-edit-input]');
    const p = byKey().get(editing);
    if (!input || !p) return;
    const r = parsePrice(input.value);
    if (r.error) { input.setCustomValidity(r.error); input.reportValidity(); input.addEventListener('input', () => input.setCustomValidity(''), { once: true }); return; }
    review([{ p, price: r.price }]);
  };

  qInput.addEventListener('input', () => { view.q = qInput.value; view.limit = PAGE; drawList(); });
  ctx.view.querySelector('[data-scan-search]')?.addEventListener('click', async () => {
    const code = await scanBarcode({ title: 'Scan an item to find it' });
    if (!code) return;
    const r = normalizeUpc(code);
    const q = r.plu || code;
    qInput.value = q;
    view.q = q;
    view.limit = PAGE;
    drawList();
    const found = (cache?.plus || []).find((p) => p.upc === r.plu);
    toast(found ? `${found.description}: ${fmt.money(Number(found.price))}` : `${code} isn't in the price book. Use Add item to add it.`);
  });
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

  await Promise.all([load(), showStation(), drawLog()]);
  drawBulk();
  drawAdd();

  const leave = () => {
    if (!location.hash.startsWith('#/prices')) {
      stopWatching.forEach((stop) => stop());
      stopWatching = [];
      window.removeEventListener('hashchange', leave);
    }
  };
  window.addEventListener('hashchange', leave);
}
