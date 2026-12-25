// Reads one closed day from the register's own closing files (the XML the store PC saves for
// every close) into the figures a Z tape prints. Nothing here is recalculated or taken from the
// dashboard's daily reports; `problems` lists anything in the files that doesn't agree.

export const FILES = ['summary', 'department', 'tierProduct', 'tax', 'network', 'deal', 'plu'];

export const kid = (el, ...names) => names.reduce((e, n) => (e ? [...e.children].find((c) => c.localName === n) || null : null), el);
export const kids = (el, name) => (el ? [...el.children].filter((c) => c.localName === name) : []);
const text = (el, ...names) => (kid(el, ...names)?.textContent || '').trim();
export const num = (el, ...names) => { const v = Number(text(el, ...names)); return Number.isFinite(v) ? v : 0; };
const cents = (v) => Math.round(v * 100) / 100;
const same = (a, b) => Math.abs(a - b) < 0.005;
const add = (list, key) => cents(list.reduce((t, x) => t + x[key], 0));
const countAmount = (el, ...names) => ({ count: num(el, ...names, 'count'), amount: num(el, ...names, 'amount') });

const payments = (info, side) => kids(kid(info, 'mopTotals', side), 'mopInfo').map((m) => ({ name: text(m, 'name'), count: num(m, 'count'), amount: num(m, 'amount') }));

// `roots` is { summary, department, ... }, each the file's root element.
export function parseTape(date, roots) {
  const { summary, department, tierProduct, tax, network, deal, plu } = roots;
  const period = kid(summary, 'period');
  const totals = kid(summary, 'totals');
  const info = kid(totals, 'summaryInfo');
  const grand = (when, key) => num(totals, 'totalizers', when, key);

  const tape = {
    date,
    site: text(summary, 'site'),
    siteId: kid(summary, 'site')?.getAttribute('locationId') || '',
    seq: period?.getAttribute('periodSeqNum') || '',
    begin: period?.getAttribute('periodBeginDate') || '',
    end: period?.getAttribute('periodEndDate') || '',
    total: num(info, 'mopTotals', 'netSales'),
    fuelSales: num(info, 'fuelSales'),
    merchSales: num(info, 'merchSales'),
    salesTax: num(info, 'totalSalesTaxes'),
    refundTax: num(info, 'totalRefundTaxes'),
    customers: num(info, 'customerCount'),
    itemCount: num(info, 'itemCount'),
    grand: ['insideSales', 'outsideSales', 'overallSales'].map((key) => ({ key, start: grand('start', key), end: grand('end', key), difference: grand('difference', key) })),
    payments: payments(info, 'sale'),
    refundPayments: payments(info, 'cancelRefund'),
    refunds: num(info, 'mopTotals', 'cancelRefund', 'total'),
    controls: [
      ['Discounts', countAmount(info, 'totalDiscounts')],
      ['Voided tickets', countAmount(info, 'voidTicket')],
      ['Voided lines', countAmount(info, 'voidLine')],
      ['Error corrects', countAmount(info, 'errorCorrect')],
      ['No sale', { count: num(info, 'noSaleCount'), amount: null }],
      ['Pay ins', countAmount(info, 'payIn')],
      ['Pay outs', countAmount(info, 'payOut')],
      ['Safe drops', countAmount(info, 'safeDrop', 'total')],
      ['Cash back', countAmount(info, 'cashBack')],
    ].map(([name, v]) => ({ name, ...v })),
    registers: kids(summary, 'byRegister').map((r) => {
      const ranges = kids(r, 'ticketRange');
      return {
        id: kid(r, 'register')?.getAttribute('sysid') || '',
        tickets: ranges.length === 1 ? [text(ranges[0], 'begin'), text(ranges[0], 'end')] : null,
        customers: num(r, 'summaryInfo', 'customerCount'),
        total: num(r, 'summaryInfo', 'mopTotals', 'netSales'),
      };
    }),
    departments: kids(kid(department, 'totals'), 'deptInfo').map((d) => ({
      number: kid(d, 'deptBase')?.getAttribute('sysid') || '',
      name: text(d, 'deptBase', 'name'),
      items: num(d, 'netSales', 'itemCount'),
      amount: num(d, 'netSales', 'amount'),
    })).sort((a, b) => Number(a.number) - Number(b.number)),
    departmentTotal: num(department, 'totals', 'total', 'netSales'),
    fuel: kids(kid(tierProduct, 'totals'), 'tierProductInfo').flatMap((t) => kids(t, 'productInfo')).reduce((list, p) => {
      const name = text(p, 'fuelProdBase', 'name');
      let row = list.find((x) => x.name === name);
      if (!row) list.push(row = { name, order: Number(kid(p, 'fuelProdBase')?.getAttribute('sysid')) || 99, count: 0, gallons: 0, amount: 0 });
      row.count += num(p, 'fuelInfo', 'count');
      row.gallons += num(p, 'fuelInfo', 'volume');
      row.amount = cents(row.amount + num(p, 'fuelInfo', 'amount'));
      return list;
    }, []),
    fuelTotal: { count: num(tierProduct, 'totals', 'total', 'count'), gallons: num(tierProduct, 'totals', 'total', 'volume'), amount: num(tierProduct, 'totals', 'total', 'amount') },
    taxes: kids(kid(tax, 'totals'), 'taxInfo').map((t) => ({
      name: text(t, 'taxrateBase', 'name'), rate: num(t, 'taxrateBase', 'taxRate'),
      taxable: num(t, 'taxableSales'), nontaxable: num(t, 'nonTaxableSales'), exempt: num(t, 'taxExemptSales'), net: num(t, 'netTax'),
    })).filter((t) => t.rate || t.taxable || t.net), // unused rate slots
    cards: kids(kid(network, 'totals'), 'cardInfo').map((c) => ({
      name: text(c, 'cardName'), count: num(c, 'cardCharges', 'count'), amount: cents(num(c, 'cardCharges', 'amount') + num(c, 'cardCorrections', 'amount')),
    })).filter((c) => c.count || c.amount),
    deals: kids(kid(deal, 'totals'), 'dealInfo').map((d) => ({ name: text(d, 'dealBase', 'name'), count: num(d, 'netSales', 'count'), amount: num(d, 'netSales', 'amount') })),
    items: kids(kid(plu, 'totals'), 'pluInfo').map((p) => {
      const modifier = text(p, 'pluBase', 'modifier');
      return {
        upc: Number(modifier) ? `${text(p, 'pluBase', 'upc')}-${modifier}` : text(p, 'pluBase', 'upc'),
        name: text(p, 'pluBase', 'name'), price: num(p, 'salePrice'), units: num(p, 'netSales', 'itemCount'), amount: num(p, 'netSales', 'amount'),
      };
    }).sort((a, b) => a.upc.localeCompare(b.upc) || b.price - a.price),
    itemTotal: num(plu, 'totals', 'total', 'netSales'),
    itemUnits: num(plu, 'totals', 'total', 'itemCount'),
  };
  tape.fuel.sort((a, b) => a.order - b.order);

  const overall = tape.grand[2];
  const seqs = new Set(FILES.map((f) => kid(roots[f], 'period')?.getAttribute('periodSeqNum')));
  tape.problems = [
    [seqs.size === 1 && !!tape.seq, 'the files are from different closings'],
    [same(tape.fuelSales + tape.merchSales + tape.salesTax - tape.refundTax, tape.total), 'fuel, merchandise and tax'],
    [same(add(tape.payments, 'amount') - Math.abs(tape.refunds), tape.total), 'payments'],
    [same(add(tape.departments, 'amount'), tape.fuelSales + tape.merchSales), 'departments'],
    [same(add(tape.fuel, 'amount'), tape.fuelTotal.amount), 'fuel by grade'],
    [same(add(tape.registers, 'total'), tape.total), 'registers'],
    [same(overall.end - overall.start, tape.total), 'running total'],
    [same(add(tape.items, 'amount'), tape.itemTotal), 'items'],
  ].filter(([ok]) => !ok).map(([, what]) => what);
  return tape;
}

// Compares each tape with the one before it. A closing number that's skipped is explained by the
// running total: unchanged means nothing was sold in it.
export function tapeGaps(tapes) {
  const out = [];
  for (let i = 1; i < tapes.length; i += 1) {
    const [a, b] = [tapes[i - 1], tapes[i]];
    const skipped = Number(b.seq) - Number(a.seq) - 1;
    const amount = cents(b.grand[2].start - a.grand[2].end);
    if (skipped > 0 || !same(amount, 0)) out.push({ after: a, before: b, first: Number(a.seq) + 1, last: Number(b.seq) - 1, amount });
  }
  return out;
}

const loaded = new Map(); // date -> { stamp, tape }, so changing the dates doesn't download again

// The tape for one day. `stamp` changes when the store PC uploads that day again.
export async function loadTape(store, date, stamp = '') {
  const have = loaded.get(date);
  if (have && have.stamp === stamp) return have.tape;
  const roots = Object.fromEntries(await Promise.all(FILES.map(async (name) => {
    const doc = new DOMParser().parseFromString(await store.registerFile(date, name), 'text/xml');
    if (doc.querySelector('parsererror') || !kid(doc.documentElement, 'totals')) throw new Error(`${date} ${name}: not a register closing file`);
    return [name, doc.documentElement];
  })));
  const tape = parseTape(date, roots);
  loaded.set(date, { stamp, tape });
  return tape;
}
