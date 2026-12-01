// Prototype storage: this browser's localStorage. Used when admin/config.js has no
// Supabase project, or when the page is opened on localhost with ?local.

import { withDefaults } from './defaults.js';

const KEY = 'usafuel-admin-v1';
const blank = () => ({ settings: withDefaults(), days: {}, recon: {}, collections: {}, content: {} });

function read() {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY));
    if (saved && saved.settings) return { ...blank(), ...saved, settings: withDefaults(saved.settings) };
  } catch {
    // fall through to a fresh state
  }
  return blank();
}

let state = read();

function write() {
  localStorage.setItem(KEY, JSON.stringify(state));
}

// The price book isn't kept in this browser: the local copy shows made-up PLUs so the
// Prices page can be tried out, and "Refresh" pretends to ask a store PC.
let samplePricebook = null;
const localRequests = {};
const localChanges = []; // pretend change log for the local copy

export const localStore = {
  mode: 'local',

  pricebook: true,
  async latestPricebook() {
    if (!samplePricebook) samplePricebook = (await import('./sample.js')).makeSamplePricebook();
    return structuredClone(samplePricebook);
  },
  // Pretend store PC for price changes: each change "saves" a couple of seconds later.
  async requestPriceChanges(changes, device) {
    const batchId = `local-batch-${Date.now()}`;
    const at = Date.now();
    for (const c of changes) localChanges.unshift({ id: `${batchId}-${c.upc}`, batch_id: batchId, requested_at: new Date(at).toISOString(), requested_from: device, status: 'pending', _at: at, ...c });
    return { batchId, requestId: batchId };
  },
  async getPriceChanges(batchId) {
    const book = samplePricebook;
    for (const r of localChanges.filter((x) => x.batch_id === batchId)) {
      const age = Date.now() - r._at;
      if (r.status === 'pending' && age > 1200) r.status = 'running';
      if (r.status === 'running' && age > 3000) {
        const p = book?.plus.find((x) => x.upc === r.upc);
        if (r.action === 'add') {
          if (p) Object.assign(r, { status: 'refused', message: `Already on the register as ${p.description}` });
          else {
            Object.assign(r, { status: 'done', register_after: r.new_price, message: `Added; the register reads back ${r.description}`, finished_at: new Date().toISOString() });
            book?.plus.push({ upc: r.upc, modifier: '000', description: r.description, price: r.new_price, sell_unit: 1, flags: [1, 5], blue_laws: [], max_qty: 0, ...(r.item || {}) });
          }
          continue;
        }
        if (p && Number(p.price) !== Number(r.old_price)) Object.assign(r, { status: 'refused', register_before: p.price, message: `The price at the register is now $${Number(p.price).toFixed(2)}` });
        else Object.assign(r, { status: 'done', register_before: r.old_price, register_after: r.new_price, message: `Saved; the register reads back $${Number(r.new_price).toFixed(2)}`, finished_at: new Date().toISOString() });
        if (p && r.status === 'done') p.price = r.new_price;
      }
    }
    return structuredClone(localChanges.filter((x) => x.batch_id === batchId).reverse());
  },
  async recentPriceChanges(limit = 100) {
    return structuredClone(localChanges.slice(0, limit));
  },
  async requestPull(kind) {
    const id = `local-${Date.now()}`;
    localRequests[id] = { id, kind, at: Date.now() };
    return { id, status: 'pending' };
  },
  async getRequest(id) {
    const r = localRequests[id];
    if (!r) return null;
    const age = Date.now() - r.at;
    if (age < 1500) return { id, kind: r.kind, status: 'pending' };
    if (age < 4000) return { id, kind: r.kind, status: 'running' };
    if (samplePricebook) samplePricebook.pull.pulled_at = new Date().toISOString();
    return { id, kind: r.kind, status: 'done' };
  },

  async getSettings() {
    return structuredClone(state.settings);
  },
  async saveSettings(settings) {
    state.settings = structuredClone(settings);
    write();
  },

  async getDays() {
    return structuredClone(state.days);
  },
  async saveDay(day) {
    state.days[day.date] = structuredClone(day);
    write();
  },
  async deleteDay(date) {
    delete state.days[date];
    write();
  },

  // Notes for a tank's 10-day period: cause, action taken, water answer.
  async getReconNotes() {
    return structuredClone(state.recon);
  },
  async saveReconNote(periodStart, tankKey, note) {
    state.recon[`${periodStart}:${tankKey}`] = structuredClone(note);
    write();
  },

  // Lists of records (price changes, deposits, house accounts, charges, payments).
  // Every record has an `id` and a `day` (YYYY-MM-DD).
  async list(collection) {
    return Object.values(structuredClone(state.collections[collection] || {}));
  },
  async save(collection, record) {
    state.collections[collection] = { ...state.collections[collection], [record.id]: structuredClone(record) };
    write();
  },
  async remove(collection, id) {
    delete state.collections[collection]?.[id];
    write();
  },

  // Website content: deals, announcement, holiday hours.
  async getContent() {
    return structuredClone(state.content);
  },
  async saveContent(key, data) {
    state.content[key] = structuredClone(data);
    write();
  },

  async exportAll() {
    return structuredClone(state);
  },
  async importAll(data) {
    if (!data || !data.settings || !data.days) throw new Error('That file is not a USA Fuel dashboard backup.');
    state = { ...blank(), ...structuredClone(data), settings: withDefaults(data.settings) };
    write();
  },
  // Commander data only exists in the cloud database.
  commander: false,

  async clearAll() {
    state = blank();
    write();
  },
};
