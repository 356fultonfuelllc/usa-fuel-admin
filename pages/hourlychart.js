// Sales by hour: one line graph for inside, one for outside, on the same hours. They have
// their own scales because fuel is many times larger than store sales.

import { fmt, esc } from '../ui.js';
import { drawLines, keepSized } from './charts.js';
import { closedHours, liveHours } from '../hourly.js';

const SIDES = [['inside', 'Inside (store)', 'var(--series-2)'], ['outside', 'Outside (fuel)', 'var(--series-1)']];
const clock = (h) => `${h % 12 || 12} ${h % 24 < 12 ? 'AM' : 'PM'}`; // 25 is 1 AM the next morning
const span = (h) => `${clock(h)} to ${clock(h + 1)}`;
const time = (t) => new Date(t).toLocaleString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const sum = (hours, key) => hours.reduce((t, h) => t + h[key], 0);

function notesFor(r) {
  return [
    r.partial != null ? `The ${clock(r.partial)} hour isn't over yet, so the line to it is dashed. Hours come from readings taken about every 15 minutes, so a sale close to the hour can land in the one next to it.` : '',
    r.before ? `${fmt.money(r.before)} sold after the last close, the night before, isn't on the graphs.` : '',
    r.manyDays ? `This closing ran from ${time(r.begin)} to ${time(r.end)}, so each hour adds up more than one day.` : '',
    r.long ? `This closing ran from ${time(r.begin)} to ${time(r.end)}, so the evening hours can include sales from the night before.` : '',
    r.mixed ? `${fmt.money(r.mixed)} was on tickets with both fuel and store items. The register doesn't split those by hour, so their share of each hour is an estimate.` : '',
    ...r.gaps.map(([a, b]) => `No readings from ${time(a)} to ${time(b)}, so sales in that time are spread evenly.`),
  ].filter(Boolean);
}

export function hourlyHtml(r) {
  const { hours } = r;
  return `<div class="hourly">${SIDES.map(([key, name]) => {
    const best = hours.reduce((a, h) => (h[key] > a[key] ? h : a));
    return `<div class="hourly__side"><h3>${name}</h3>
      <p class="hourly__sum"><strong>${fmt.money(sum(hours, key))}</strong>${best[key] > 0 ? ` <span class="muted">Busiest ${span(best.hour)}: ${fmt.money(best[key])}</span>` : ''}</p>
      <div data-hourly="${key}"></div></div>`;
  }).join('')}</div>
  ${notesFor(r).map((n) => `<p class="muted hourly__note">${esc(n)}</p>`).join('')}
  <details class="details chart__table no-print"><summary>Show as table</summary>
    <div class="table-wrap"><table class="table"><thead><tr><th>Hour</th><th class="num">Inside</th><th class="num">Outside</th><th class="num">Total</th></tr></thead>
      <tbody>${hours.map((h) => `<tr><td>${span(h.hour)}${h.hour === r.partial ? ' <span class="muted">so far</span>' : ''}</td><td class="num">${fmt.money(h.inside)}</td><td class="num">${fmt.money(h.outside)}</td><td class="num">${fmt.money(h.inside + h.outside)}</td></tr>`).join('')}</tbody>
      <tfoot><tr><th>Total</th><th class="num">${fmt.money(sum(hours, 'inside'))}</th><th class="num">${fmt.money(sum(hours, 'outside'))}</th><th class="num">${fmt.money(sum(hours, 'inside') + sum(hours, 'outside'))}</th></tr></tfoot>
    </table></div></details>`;
}

export function drawHourly(box, r) {
  const points = r.hours.map((h, i) => ({ label: `${span(h.hour)}${h.hour === r.partial ? ' (so far)' : ''}`, axisLabel: i % 3 === 0 ? clock(h.hour) : '' }));
  for (const [key, name, color] of SIDES) {
    drawLines(box.querySelector(`[data-hourly="${key}"]`), points, [{ name, color, line: r.hours.map((h) => Math.max(0, h[key])), tip: r.hours.map((h) => fmt.money(h[key])) }], { height: 190, unitPrefix: '$', ends: false, partial: r.partial != null });
  }
}

let stopResize = () => {};
function show(box, r, head) {
  box.innerHTML = `${head}<p class="muted hourly__note">Before sales tax. Inside includes bottle deposits.</p>${hourlyHtml(r)}`;
  box.hidden = false;
  drawHourly(box, r);
  stopResize();
  stopResize = keepSized([() => { if (box.isConnected) drawHourly(box, r); }]);
}

// Live page. `keep` is false when a newer snapshot has taken over the page meanwhile.
export async function liveHourly(box, store, snap, keep = () => true) {
  if (!box || !store.liveSales || !snap?.data?.period?.begin) return;
  try {
    const r = liveHours(await store.liveSales(new Date(snap.data.period.begin).toISOString(), snap.taken_at));
    if (r?.hours.length && box.isConnected && keep()) show(box, r, '<h2 class="card__title">Sales by hour</h2>');
  } catch (err) { console.warn('Sales by hour:', err.message); }
}

// Daily report. Stays hidden for a day the register hasn't closed.
export async function reportHourly(box, store, date, cmdrDay) {
  if (!box || !store.registerFile || cmdrDay?.data?.merch_sales == null) return;
  try {
    const doc = new DOMParser().parseFromString(await store.registerFile(date, 'hourly'), 'text/xml');
    const r = closedHours(doc.documentElement, Number(cmdrDay.data.merch_sales));
    if (r.hours.length && box.isConnected) show(box, r, '<h2>Sales by hour</h2>');
  } catch (err) { console.warn(`Sales by hour ${date}:`, err.message); }
}
