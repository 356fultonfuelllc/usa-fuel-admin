// Sales by hour, inside (store items) and outside (fuel), before tax.
// A closed day comes from the register's own hourly closing file. Today comes from the store
// PC's live snapshots: each one has the running totals, so the change between two of them is
// what sold in that time.

import { kid, kids, num } from './ztape.js';

const HOUR = 3600000;
const LONG_GAP = 45 * 60000; // snapshots normally come every 15 minutes
const NY = 'America/New_York';
const LATE = 4; // sales before 4 AM belong to the evening before: hours 24 to 27
const cents = (v) => Math.round(v * 100) / 100;
const nyDate = (t) => new Date(t).toLocaleDateString('en-CA', { timeZone: NY });
const nyHour = (t) => Number(new Date(t).toLocaleString('en-US', { timeZone: NY, hour: 'numeric', hourCycle: 'h23' }));

// The day a moment belongs to, and its hour in that day (25 is 1 AM after a late night).
const workDate = (t) => nyDate(t - LATE * HOUR);
const lateHour = (h) => (h < LATE ? h + 24 : h);

// Every hour from the first with a sale to the last, with 0 for the quiet ones between.
function filled(byHour, last = -1) {
  const sold = [...byHour].filter(([, v]) => Math.abs(v.inside) >= 0.005 || Math.abs(v.outside) >= 0.005).map(([h]) => h);
  if (!sold.length) return [];
  const out = [];
  const run = { inside: 0, outside: 0 }; // rounds the running total, so the hours add up to the cent
  for (let h = Math.min(...sold); h <= Math.max(last, ...sold); h += 1) {
    const v = byHour.get(h) || { inside: 0, outside: 0 };
    const was = { ...run };
    run.inside += v.inside;
    run.outside += v.outside;
    out.push({ hour: h, inside: cents(cents(run.inside) - cents(was.inside)), outside: cents(cents(run.outside) - cents(was.outside)) });
  }
  return out;
}

/**
 * A closed day. `root` is hourly.xml's root element; `merch` is the register's merchandise
 * total for that closing. The register gives each hour's store-only, fuel-only and mixed
 * tickets. It doesn't split the mixed ones, but the day's store share of them is known
 * (merch - store-only), so that share is spread over the hours by their mixed sales.
 */
export function closedHours(root, merch) {
  const totals = kid(root, 'totals');
  const rows = kids(totals, 'hourlyInfo').map((h) => ({ hour: num(h, 'hour'), store: num(h, 'merchOnly', 'amount'), mixed: num(h, 'merchFuel', 'amount'), fuel: num(h, 'fuelOnly', 'amount') }));
  const sum = (key) => rows.reduce((t, r) => t + r[key], 0);
  const mixed = sum('mixed');
  const share = mixed ? Math.min(1, Math.max(0, (merch - sum('store')) / mixed)) : 0;

  const period = kid(root, 'period');
  const begin = Date.parse(period?.getAttribute('periodBeginDate'));
  const end = Date.parse(period?.getAttribute('periodEndDate'));
  const manyDays = end - begin > 48 * HOUR;
  const long = !manyDays && end - begin > 25 * HOUR; // the last hours hold two evenings
  // In a closing of a day or less, hours later than the close can only be from the night before.
  const nightBefore = (h) => end - begin <= 24 * HOUR && workDate(begin) < workDate(end) && h > lateHour(nyHour(end));

  const byHour = new Map();
  const before = { inside: 0, outside: 0 };
  for (const r of rows) {
    const inside = r.store + r.mixed * share;
    const outside = r.fuel + r.mixed * (1 - share);
    const h = lateHour(r.hour);
    const into = nightBefore(h) ? before : byHour.get(h) || { inside: 0, outside: 0 };
    into.inside += inside;
    into.outside += outside;
    if (into !== before) byHour.set(h, into);
  }
  return { hours: filled(byHour), before: cents(before.inside + before.outside), manyDays, long, mixed: cents(mixed), total: cents(sum('store') + mixed + sum('fuel')), gaps: [], begin, end };
}

/**
 * Today so far. `snaps` is [{ taken_at, begin, fuel, merch }] with running totals; only the
 * ones from the register period that's open now count. A change that crosses the hour is split
 * by how much of the time falls on each side.
 */
export function liveHours(snaps) {
  const latest = snaps.at(-1);
  if (!latest?.begin) return null;
  const points = [{ t: Date.parse(latest.begin), inside: 0, outside: 0 },
    ...snaps.filter((s) => s.begin === latest.begin).map((s) => ({ t: Date.parse(s.taken_at), inside: Number(s.merch) || 0, outside: Number(s.fuel) || 0 }))]
    .sort((a, b) => a.t - b.t);
  const now = points.at(-1).t;
  const today = workDate(now);
  const byHour = new Map();
  const before = { inside: 0, outside: 0 };
  const gaps = [];
  for (let i = 1; i < points.length; i += 1) {
    const [a, b] = [points[i - 1], points[i]];
    const inside = b.inside - a.inside;
    const outside = b.outside - a.outside;
    const span = b.t - a.t;
    if (span <= 0 || (!inside && !outside)) continue;
    if (span > LONG_GAP) gaps.push([a.t, b.t]);
    for (let start = Math.floor(a.t / HOUR) * HOUR; start < b.t; start += HOUR) {
      const part = (Math.min(b.t, start + HOUR) - Math.max(a.t, start)) / span;
      if (part <= 0) continue;
      const h = lateHour(nyHour(start));
      const into = workDate(start) < today ? before : byHour.get(h) || { inside: 0, outside: 0 };
      into.inside += inside * part;
      into.outside += outside * part;
      if (into !== before) byHour.set(h, into);
    }
  }
  return { hours: filled(byHour, lateHour(nyHour(now))), before: cents(before.inside + before.outside), manyDays: false, gaps, now, partial: lateHour(nyHour(now)), total: cents(points.at(-1).inside + points.at(-1).outside) };
}
