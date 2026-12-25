// Supabase storage and sign-in. Tables, security rules and the owner allow-list are
// created by admin/supabase-setup.sql.

import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';
import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, ADMIN_LOGIN } from './config.js';
import { withDefaults } from './defaults.js';

// Record lists and the Supabase table each one lives in.
const COLLECTIONS = ['price_changes', 'deposits', 'house_accounts', 'house_charges', 'house_payments', 'expenses', 'compliance_items', 'inspections', 'maintenance', 'item_reports'];

// Sign-in is email + password only; the dashboard never sends email.
const db = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, { auth: { detectSessionInUrl: false } });
const PAGE = 1000;

function check({ data, error }) {
  if (error) throw new Error(error.message);
  return data;
}

// Supabase returns at most 1,000 rows per request, so read in pages.
// `tie` settles rows that share the same `order`, so a page never repeats or skips one.
async function readAll(table, columns, order, ...tie) {
  const rows = [];
  for (let from = 0; ; from += PAGE) {
    const page = check(await tie.reduce((q, c) => q.order(c), db.from(table).select(columns).order(order)).range(from, from + PAGE - 1));
    rows.push(...page);
    if (page.length < PAGE) return rows;
  }
}

async function upsertInChunks(table, rows) {
  for (let i = 0; i < rows.length; i += 500) {
    check(await db.from(table).upsert(rows.slice(i, i + 500)));
  }
}

const now = () => new Date().toISOString();

export const cloudStore = {
  mode: 'cloud',

  // ---- Sign-in ----
  async currentUser() {
    const { data } = await db.auth.getSession();
    return data.session?.user || null;
  },
  adminLogin: ADMIN_LOGIN,
  async signIn(password) {
    check(await db.auth.signInWithPassword({ email: ADMIN_LOGIN, password }));
  },
  async setPassword(password) {
    check(await db.auth.updateUser({ password }));
  },
  async signOut() {
    await db.auth.signOut();
  },
  // The allow-list only lets an owner see their own row, so any row back means access.
  async isAdmin() {
    return check(await db.from('admins').select('user_id').limit(1)).length > 0;
  },

  // ---- Data ----
  async getSettings() {
    const row = check(await db.from('settings').select('data').eq('id', 1).maybeSingle());
    return withDefaults(row?.data);
  },
  async saveSettings(settings) {
    check(await db.from('settings').upsert({ id: 1, data: settings, updated_at: now() }));
  },

  async getDays() {
    const rows = await readAll('daily_reports', 'report_date, data', 'report_date');
    return Object.fromEntries(rows.map((r) => [r.report_date, r.data]));
  },
  async saveDay(day) {
    check(await db.from('daily_reports').upsert({ report_date: day.date, data: day, updated_at: now() }));
  },
  async deleteDay(date) {
    check(await db.from('daily_reports').delete().eq('report_date', date));
  },

  async getReconNotes() {
    const rows = await readAll('recon_notes', 'period_start, tank_key, data', 'period_start');
    return Object.fromEntries(rows.map((r) => [`${r.period_start}:${r.tank_key}`, r.data]));
  },
  async saveReconNote(periodStart, tankKey, note) {
    check(await db.from('recon_notes').upsert({ period_start: periodStart, tank_key: tankKey, data: note, updated_at: now() }));
  },

  // Lists of records. Every record has an `id` and a `day` (YYYY-MM-DD).
  async list(collection) {
    if (!COLLECTIONS.includes(collection)) throw new Error(`Unknown list: ${collection}`);
    return (await readAll(collection, 'data', 'day')).map((r) => r.data);
  },
  async save(collection, record) {
    check(await db.from(collection).upsert({ id: record.id, day: record.day, data: record, updated_at: now() }));
  },
  async remove(collection, id) {
    check(await db.from(collection).delete().eq('id', id));
  },

  // Website content: deals, announcement, holiday hours. The public site reads these too.
  async getContent() {
    const rows = check(await db.from('site_content').select('key, data'));
    return Object.fromEntries(rows.map((r) => [r.key, r.data]));
  },
  async saveContent(key, data) {
    check(await db.from('site_content').upsert({ key, data, updated_at: now() }));
  },

  // ---- Commander data uploaded by the store PC (cmdr_* tables) ----
  commander: true,
  async getCommanderDays() {
    return readAll('cmdr_days', 'business_date, period_name, pulled_at, data, checks_ok, items_count, items_total', 'business_date');
  },
  async getCommanderItems() {
    return readAll('cmdr_items', 'business_date, upc, description, customers, units, price, sales', 'business_date', 'upc', 'price');
  },
  async getCommanderDeals() {
    return readAll('cmdr_deals', 'business_date, promotion_id, name, deal_type, customers, count, items, sales', 'business_date', 'deal_type', 'promotion_id');
  },
  async latestSnapshot() {
    return check(await db.from('cmdr_live_snapshots').select('id, taken_at, request_id, data').order('taken_at', { ascending: false }).limit(1).maybeSingle());
  },
  // Just the tank readings from the live snapshots between two times, oldest first.
  async liveTanks(fromIso, toIso) {
    return check(await db.from('cmdr_live_snapshots').select('taken_at, tanks:data->tanks').gte('taken_at', fromIso).lte('taken_at', toIso).order('taken_at'));
  },
  // Running fuel and store sales from the live snapshots between two times, oldest first.
  async liveSales(fromIso, toIso) {
    return check(await db.from('cmdr_live_snapshots').select('taken_at, begin:data->period->>begin, fuel:data->fuel_sales, merch:data->merch_sales').gte('taken_at', fromIso).lte('taken_at', toIso).order('taken_at'));
  },
  // The snapshot taken closest before `iso` (within `minutes`), e.g. the same time last week.
  async snapshotBefore(iso, minutes = 45) {
    const earliest = new Date(new Date(iso).getTime() - minutes * 60000).toISOString();
    return check(await db.from('cmdr_live_snapshots').select('id, taken_at, data').lte('taken_at', iso).gte('taken_at', earliest).order('taken_at', { ascending: false }).limit(1).maybeSingle());
  },
  async snapshotForRequest(requestId) {
    return check(await db.from('cmdr_live_snapshots').select('id, taken_at, request_id, data').eq('request_id', requestId).limit(1).maybeSingle());
  },
  // One of the register's own closing files (XML), as the store PC saved it: 'summary', 'plu'...
  async registerFile(date, name) {
    return check(await db.storage.from('cmdr-raw').download(`${date}/${name}.xml`)).text();
  },
  async heartbeat() {
    return check(await db.from('cmdr_heartbeat').select('last_seen, script_version, last_error, last_day_uploaded').eq('id', 1).maybeSingle());
  },
  // The Commander's PLU price book: the latest complete read by the store PC.
  pricebook: true,
  async latestPricebook() {
    const pull = check(await db.from('cmdr_pricebook_pulls').select('id, pulled_at, plu_count, pages, lookups').eq('complete', true)
      .order('pulled_at', { ascending: false }).limit(1).maybeSingle());
    if (!pull) return null;
    const plus = [];
    const columns = 'upc, modifier, description, price, sell_unit, department, product_code, fees, taxes, flags, id_checks, blue_laws, max_qty';
    for (let from = 0; ; from += PAGE) {
      const page = check(await db.from('cmdr_pricebook').select(columns).eq('last_pull', pull.id).order('upc').order('modifier').range(from, from + PAGE - 1));
      plus.push(...page);
      if (page.length < PAGE) return { pull, plus };
    }
  },
  // The price book's price and department for some UPCs, as a Map by "upc/modifier".
  async priceBookFor(upcs) {
    const pull = check(await db.from('cmdr_pricebook_pulls').select('id, pulled_at, departments:lookups->departments').eq('complete', true)
      .order('pulled_at', { ascending: false }).limit(1).maybeSingle());
    const items = new Map();
    for (let i = 0; pull && i < upcs.length; i += 100) {
      const rows = check(await db.from('cmdr_pricebook').select('upc, modifier, description, price, department').eq('last_pull', pull.id).in('upc', upcs.slice(i, i + 100)));
      for (const r of rows) items.set(`${r.upc}/${r.modifier || '000'}`, { price: Number(r.price), dept: r.department, name: r.description || '' });
    }
    return { items, departments: pull?.departments || {}, pulledAt: pull?.pulled_at || null };
  },
  // Price changes: one cmdr_price_changes row per item plus a 'price_change' request for the
  // store PC, all sharing a batch id. Rows are the change log; the owner can't edit or delete them.
  async requestPriceChanges(changes, device) {
    const batchId = crypto.randomUUID();
    check(await db.from('cmdr_price_changes').insert(changes.map((c) => ({ ...c, batch_id: batchId, requested_from: device }))));
    const request = check(await db.from('cmdr_requests').insert({ kind: 'price_change', batch_id: batchId }).select('id').single());
    return { batchId, requestId: request.id };
  },
  async getPriceChanges(batchId) {
    return check(await db.from('cmdr_price_changes').select('*').eq('batch_id', batchId).order('requested_at'));
  },
  async recentPriceChanges(limit = 100) {
    return check(await db.from('cmdr_price_changes').select('*').order('requested_at', { ascending: false }).limit(limit));
  },
  async requestPull(kind = 'live', businessDate = null) {
    return check(await db.from('cmdr_requests').insert({ kind, business_date: businessDate }).select('id, status, requested_at').single());
  },
  async getRequest(id) {
    return check(await db.from('cmdr_requests').select('id, kind, status, error, started_at, finished_at').eq('id', id).maybeSingle());
  },
  // Live updates; returns a function that stops listening.
  watch(table, onChange, filter) {
    const channel = db.channel(`watch-${table}-${Math.random().toString(36).slice(2)}`)
      .on('postgres_changes', { event: '*', schema: 'public', table, ...(filter ? { filter } : {}) }, (payload) => onChange(payload))
      .subscribe();
    return () => db.removeChannel(channel);
  },
  // Creates the day only if nobody has saved it yet; never overwrites a saved day.
  async insertDayIfMissing(day) {
    const rows = check(await db.from('daily_reports').upsert({ report_date: day.date, data: day, updated_at: now() }, { onConflict: 'report_date', ignoreDuplicates: true }).select('report_date'));
    return rows.length > 0;
  },

  async exportAll() {
    const collections = {};
    for (const name of COLLECTIONS) {
      collections[name] = Object.fromEntries((await this.list(name)).map((r) => [r.id, r]));
    }
    return {
      settings: await this.getSettings(),
      days: await this.getDays(),
      recon: await this.getReconNotes(),
      collections,
      content: await this.getContent(),
    };
  },
  // Restoring adds or replaces records; it never deletes anything that isn't in the backup.
  async importAll(data) {
    if (!data || !data.settings || !data.days) throw new Error('That file is not a USA Fuel dashboard backup.');
    const realDays = Object.values(data.days).filter((day) => !day.sample);
    await this.saveSettings(withDefaults(data.settings));
    await upsertInChunks('daily_reports', realDays.map((day) => ({ report_date: day.date, data: day, updated_at: now() })));
    await upsertInChunks('recon_notes', Object.entries(data.recon || {}).map(([key, note]) => {
      const [periodStart, tankKey] = key.split(':');
      return { period_start: periodStart, tank_key: tankKey, data: note, updated_at: now() };
    }));
    for (const name of COLLECTIONS) {
      const records = Object.values(data.collections?.[name] || {}).filter((r) => !r.sample);
      await upsertInChunks(name, records.map((r) => ({ id: r.id, day: r.day, data: r, updated_at: now() })));
    }
    for (const [key, value] of Object.entries(data.content || {})) {
      if (!value?.sample) await this.saveContent(key, value);
    }
  },
};
