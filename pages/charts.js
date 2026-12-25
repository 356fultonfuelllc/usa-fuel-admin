// Small SVG column charts with an optional average line and a hover readout.
// Colors are validated for the white card surface (dataviz validate_palette):
// --chart-line #1F4FD0 and --chart-col #93AEF2. The light column color is below 3:1
// against white, so every chart also has a legend and a table view.

const SVG = 'http://www.w3.org/2000/svg';

// Top of the y-axis: four clean gridline steps just above the largest value.
function niceMax(value) {
  if (value <= 0) return 1;
  const raw = value / 4;
  const exp = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((s) => s * exp >= raw) * exp;
  return step * 4;
}

const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });

function el(name, attrs = {}) {
  const node = document.createElementNS(SVG, name);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  return node;
}

// A column with a 4px rounded top, square at the baseline.
function columnPath(x, y, w, h) {
  const r = Math.min(4, w / 2, h);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

// Gridlines, y-axis labels, and x labels where a point asks for one (hairline, recessive).
function drawAxis(svg, { width, height, pad, slot, max, y }, points, unitPrefix) {
  for (let i = 0; i <= 4; i++) {
    const v = (max / 4) * i;
    const gy = y(v);
    svg.append(el('line', { x1: pad.left, x2: width - pad.right, y1: gy, y2: gy, class: i === 0 ? 'chart__base' : 'chart__grid' }));
    const t = el('text', { x: pad.left - 6, y: gy + 4, 'text-anchor': 'end', class: 'chart__tick' });
    t.textContent = `${unitPrefix}${compact.format(v)}`;
    svg.append(t);
  }
  points.forEach((p, i) => {
    if (!p.axisLabel) return;
    const t = el('text', { x: pad.left + slot * i + slot / 2, y: height - 8, 'text-anchor': 'middle', class: 'chart__tick' });
    t.textContent = p.axisLabel;
    svg.append(t);
  });
}

// An SVG path through the points, broken where there's no value.
function linePath(values, x, y) {
  let d = '';
  let pen = false;
  values.forEach((v, i) => {
    if (v == null) { pen = false; return; }
    d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
    pen = true;
  });
  return d;
}

function addTip(box) {
  const tip = document.createElement('div');
  tip.className = 'chart__tip';
  tip.hidden = true;
  box.append(tip);
  return tip;
}

function tipHead(tip, text) {
  tip.textContent = '';
  const head = document.createElement('p');
  head.className = 'chart__tip-head';
  head.textContent = text;
  tip.append(head);
}

function placeTip(tip, cx, width, top) {
  tip.hidden = false;
  const right = cx + 12 + tip.offsetWidth > width;
  tip.style.left = `${Math.max(0, right ? cx - tip.offsetWidth - 12 : cx + 12)}px`;
  tip.style.top = `${top}px`;
}

// Mouse, touch and arrow keys move the readout. On a phone, a sideways drag moves it (up and
// down still scrolls the page) and it stays until something else is tapped.
function scrub(svg, hit, { pad, slot, count }, show, hide) {
  let current = count - 1;
  const move = (event) => {
    const rect = svg.getBoundingClientRect();
    current = Math.min(count - 1, Math.max(0, Math.floor((event.clientX - rect.left - pad.left) / slot)));
    show(current);
  };
  hit.addEventListener('pointermove', move);
  hit.addEventListener('pointerdown', (event) => {
    if (event.pointerType !== 'touch') return;
    move(event);
    hit.focus({ preventScroll: true });
    const away = (next) => {
      if (next.target === hit) return;
      document.removeEventListener('pointerdown', away);
      hide();
    };
    document.addEventListener('pointerdown', away);
  });
  hit.addEventListener('pointerleave', (event) => { if (event.pointerType !== 'touch') hide(); });
  hit.addEventListener('focus', () => show(current));
  hit.addEventListener('blur', hide);
  hit.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowLeft') current = Math.max(0, current - 1);
    else if (event.key === 'ArrowRight') current = Math.min(count - 1, current + 1);
    else return;
    event.preventDefault();
    show(current);
  });
}

/**
 * Draw a column chart into `box` (a div), sized to its width.
 * points: [{ label, axisLabel?, value (number|null), line? (number|null), tip: [[label, text], ...] }]
 * options: { height, money, lineLabel, colLabel }
 */
export function drawColumns(box, points, { height = 220, money = false, unitPrefix = money ? '$' : '', strong = false } = {}) {
  if (!box || !box.isConnected) return;
  box.textContent = '';
  box.classList.add('chart');
  const width = Math.max(280, box.clientWidth || 600);
  const pad = { top: 12, right: 8, bottom: 26, left: 44 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const max = niceMax(Math.max(0, ...points.map((p) => Math.max(p.value ?? 0, p.line ?? 0))));
  const y = (v) => pad.top + plotH - (v / max) * plotH;
  const slot = plotW / Math.max(1, points.length);
  const gap = slot > 6 ? 2 : slot > 3 ? 1 : 0;
  const barW = Math.max(1, Math.min(24, slot - gap));

  const svg = el('svg', { width, height, viewBox: `0 0 ${width} ${height}`, role: 'img' });
  drawAxis(svg, { width, height, pad, slot, max, y }, points, unitPrefix);
  // Columns.
  points.forEach((p, i) => {
    if (p.value == null || p.value <= 0) return;
    const x = pad.left + slot * i + (slot - barW) / 2;
    svg.append(el('path', { d: columnPath(x, y(p.value), barW, plotH - (y(p.value) - pad.top)), class: strong ? 'chart__col chart__col--strong' : 'chart__col' }));
  });
  // Average line (2px), broken where there's no value.
  if (points.some((p) => p.line != null)) {
    let d = '';
    let pen = false;
    points.forEach((p, i) => {
      if (p.line == null) { pen = false; return; }
      d += `${pen ? 'L' : 'M'}${pad.left + slot * i + slot / 2},${y(p.line)}`;
      pen = true;
    });
    svg.append(el('path', { d, class: 'chart__line' }));
  }
  // Crosshair + hover readout.
  const cross = el('line', { y1: pad.top, y2: pad.top + plotH, class: 'chart__cross', visibility: 'hidden' });
  const dot = el('circle', { r: 4, class: 'chart__dot', visibility: 'hidden' });
  svg.append(cross, dot);
  const hit = el('rect', { x: pad.left, y: pad.top, width: plotW, height: plotH, fill: 'transparent', tabindex: 0, class: 'chart__hit' });
  svg.append(hit);
  box.append(svg);

  const tip = addTip(box);

  const show = (i) => {
    const p = points[i];
    if (!p) return;
    const cx = pad.left + slot * i + slot / 2;
    cross.setAttribute('x1', cx);
    cross.setAttribute('x2', cx);
    cross.setAttribute('visibility', 'visible');
    if (p.line != null) {
      dot.setAttribute('cx', cx);
      dot.setAttribute('cy', y(p.line));
      dot.setAttribute('visibility', 'visible');
    } else dot.setAttribute('visibility', 'hidden');
    tipHead(tip, p.label);
    for (const [label, text] of p.tip || []) {
      const row = document.createElement('p');
      const strong = document.createElement('strong');
      strong.textContent = text;
      row.append(strong, ` ${label}`);
      tip.append(row);
    }
    placeTip(tip, cx, width, pad.top);
  };
  const hide = () => {
    tip.hidden = true;
    cross.setAttribute('visibility', 'hidden');
    dot.setAttribute('visibility', 'hidden');
  };
  scrub(svg, hit, { pad, slot, count: points.length }, show, hide);
}

/**
 * Draw one line per series into `box`, each named at its right-hand end (unless `ends` is false).
 * `partial` dashes the last step, for a period that isn't over.
 * points: [{ label, axisLabel? }]; series: [{ name, color, line: [number|null], tip: [text|null] }]
 */
export function drawLines(box, points, series, { height = 280, unitPrefix = '', ends: named = true, partial = false } = {}) {
  if (!box || !box.isConnected) return;
  box.textContent = '';
  box.classList.add('chart');
  const width = Math.max(280, box.clientWidth || 600);
  const pad = { top: 12, right: named ? 132 : 8, bottom: 26, left: 44 };
  const plotH = height - pad.top - pad.bottom;
  const max = niceMax(Math.max(0, ...series.flatMap((s) => s.line.map((v) => v ?? 0))));
  const slot = (width - pad.left - pad.right) / Math.max(1, points.length);
  const x = (i) => pad.left + slot * i + slot / 2;
  const y = (v) => pad.top + plotH - (v / max) * plotH;
  const svg = el('svg', { width, height, viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': `Lines for ${series.map((s) => s.name).join(', ')}` });
  drawAxis(svg, { width, height, pad, slot, max, y }, points, unitPrefix);

  // Names at the line ends, pushed apart so they don't overlap.
  const ends = (named ? series : []).map((s) => {
    const i = s.line.findLastIndex((v) => v != null);
    return i < 0 ? null : { s, i, at: y(s.line[i]), text: y(s.line[i]) };
  }).filter(Boolean).sort((a, b) => a.at - b.at);
  ends.forEach((e, i) => { if (i) e.text = Math.max(e.text, ends[i - 1].text + 15); });
  const over = (ends.at(-1)?.text ?? 0) - (pad.top + plotH);
  if (over > 0) {
    ends.at(-1).text -= over;
    for (let i = ends.length - 2; i >= 0; i -= 1) ends[i].text = Math.min(ends[i].text, ends[i + 1].text - 15);
  }
  for (const s of series) {
    const last = s.line.length - 1;
    const parts = partial && last > 0
      ? [[s.line.map((v, i) => (i < last ? v : null)), 'chart__line'], [s.line.map((v, i) => (i >= last - 1 ? v : null)), 'chart__line chart__line--partial']]
      : [[s.line, 'chart__line']];
    for (const [line, cls] of parts) {
      const path = el('path', { d: linePath(line, x, y), class: cls });
      path.style.stroke = s.color;
      svg.append(path);
    }
  }
  for (const e of ends) {
    const lx = width - pad.right + 10;
    const lead = el('path', { d: `M${x(e.i) + 3},${e.at}L${lx - 3},${e.text}`, class: 'chart__lead' });
    lead.style.stroke = e.s.color;
    const t = el('text', { x: lx, y: e.text + 4, class: 'chart__name' });
    t.textContent = e.s.name.length > 17 ? `${e.s.name.slice(0, 16)}…` : e.s.name;
    svg.append(lead, t);
  }

  const cross = el('line', { y1: pad.top, y2: pad.top + plotH, class: 'chart__cross', visibility: 'hidden' });
  svg.append(cross);
  const dots = series.map((s) => {
    const dot = el('circle', { r: 4, class: 'chart__dot', visibility: 'hidden' });
    dot.style.fill = s.color;
    svg.append(dot);
    return dot;
  });
  const hit = el('rect', { x: pad.left, y: pad.top, width: width - pad.left - pad.right, height: plotH, fill: 'transparent', tabindex: 0, class: 'chart__hit' });
  svg.append(hit);
  box.append(svg);
  const tip = addTip(box);
  const show = (i) => {
    if (!points[i]) return;
    const cx = x(i);
    cross.setAttribute('x1', cx);
    cross.setAttribute('x2', cx);
    cross.setAttribute('visibility', 'visible');
    tipHead(tip, points[i].label);
    series.forEach((s, n) => {
      const v = s.line[i];
      dots[n].setAttribute('visibility', v == null ? 'hidden' : 'visible');
      if (v != null) { dots[n].setAttribute('cx', cx); dots[n].setAttribute('cy', y(v)); }
    });
    // Same order as the lines at that point, highest first.
    for (const s of series.slice().sort((a, b) => (b.line[i] ?? -1) - (a.line[i] ?? -1))) {
      if (s.tip[i] == null) continue;
      const row = document.createElement('p');
      const key = document.createElement('span');
      key.className = 'key key--line chart__tip-key';
      key.style.background = s.color;
      const value = document.createElement('strong');
      value.textContent = s.tip[i];
      row.append(key, value, ` ${s.name}`);
      tip.append(row);
    }
    if (tip.children.length === 1) tip.append(Object.assign(document.createElement('p'), { textContent: 'No register data' }));
    placeTip(tip, cx, width, pad.top);
  };
  const hide = () => {
    tip.hidden = true;
    cross.setAttribute('visibility', 'hidden');
    dots.forEach((dot) => dot.setAttribute('visibility', 'hidden'));
  };
  scrub(svg, hit, { pad, slot, count: points.length }, show, hide);
}

// A small line with no axes, for a list row. Returns SVG text.
export function sparkline(values, { width = 96, height = 30 } = {}) {
  const max = Math.max(0, ...values.map((v) => v ?? 0)) || 1;
  const x = (i) => 2 + (i * (width - 4)) / Math.max(1, values.length - 1);
  const y = (v) => height - 3 - (v / max) * (height - 6);
  return `<svg class="spark" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" aria-hidden="true"><path class="chart__base" d="M0,${height - 1}H${width}"/><path class="chart__line" d="${linePath(values, x, y)}"/></svg>`;
}

// Redraw charts when the window width changes.
export function keepSized(draws) {
  let timer;
  let width = window.innerWidth;
  const onResize = () => {
    if (window.innerWidth === width) return; // a phone's address bar hiding, not a new size
    width = window.innerWidth;
    clearTimeout(timer);
    timer = setTimeout(() => draws.forEach((d) => d()), 150);
  };
  window.addEventListener('resize', onResize);
  return () => window.removeEventListener('resize', onResize);
}
