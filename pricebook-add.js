// Adding items to the Commander price book (Prices page, phase 3).
//
// PLU numbers: the store's convention is "00" + the 12-digit UPC-A, check digit included, which
// is how the Commander lists them after a reload (UPC 012000002304 is PLU 00012000002304).
// In the config site's Add form that is typed as 13 digits ("00" + the first 11 digits) and the
// Commander shows the check digit in its own box.
//
// Sending new items is ON (owner's choice, 2026-12-01) without having watched a config-site add:
// the store PC builds the record in the shape of a real vape save and refuses any PLU already on
// the register; the first add from the phone is the test (its read-back is checked field by field).

export const ADD_SENDING_ON = true;

// Presets the owner asked for (department, product code, fees, taxes and ID check numbers are
// the Commander's own; the names come from the price book's lookup lists at run time).
export const PRESETS = {
  soda: { label: 'Soda (deposit)', hint: 'Coke, Pepsi, Sprite…', department: 11, product_code: 423, fees: [1], taxes: [1], id_checks: [] },
  nodeposit: { label: 'Arizona / no-deposit drink', hint: 'Arizona cans and other drinks with no deposit', department: 11, product_code: 423, fees: [], taxes: [1], id_checks: [] },
  pouch: { label: 'Nicotine pouch', hint: 'ZYN, Velo', department: 3, product_code: 412, fees: [], taxes: [1], id_checks: [2] },
  vape: { label: 'Vape', hint: 'JUUL, Vuse, KUMI', department: 14, product_code: 412, fees: [], taxes: [1, 2], id_checks: [2] },
};

// The UPC-A check digit for 11 digits: 3 × (odd positions) + (even positions), then up to 10.
export function upcCheckDigit(eleven) {
  const d = String(eleven).split('').map(Number);
  if (d.length !== 11 || d.some((n) => Number.isNaN(n))) throw new Error('need 11 digits');
  const odd = d.filter((_, i) => i % 2 === 0).reduce((a, n) => a + n, 0);
  const even = d.filter((_, i) => i % 2 === 1).reduce((a, n) => a + n, 0);
  return (10 - ((odd * 3 + even) % 10)) % 10;
}

// A short UPC-E barcode (8 digits, as on gum and small packs) as its full 12-digit UPC-A,
// using the standard expansion. Returns null if it isn't a UPC-E (number system 0 or 1).
export function expandUpcE(eight) {
  const s = String(eight);
  if (!/^[01]\d{7}$/.test(s)) return null;
  const [n, d1, d2, d3, d4, d5, d6, check] = s.split('');
  let body;
  if ('012'.includes(d6)) body = `${d1}${d2}${d6}0000${d3}${d4}${d5}`;
  else if (d6 === '3') body = `${d1}${d2}${d3}00000${d4}${d5}`;
  else if (d6 === '4') body = `${d1}${d2}${d3}${d4}00000${d5}`;
  else body = `${d1}${d2}${d3}${d4}${d5}0000${d6}`;
  return `${n}${body}${check}`;
}

// What the owner typed or scanned → { upc (12 digits), plu (14 digits), note } or { error }.
// Accepts the 12-digit UPC-A (check digit verified), 11 digits (check digit added), the
// 13-digit EAN form of a UPC-A (leading 0) and the Commander's 14-digit PLU (leading 00).
export function normalizeUpc(input) {
  const raw = String(input ?? '').replace(/[\s-]/g, '');
  if (!raw) return { error: 'Scan or type the UPC from the barcode' };
  if (!/^\d+$/.test(raw)) return { error: 'A UPC is digits only' };
  let twelve;
  let note = '';
  if (raw.length === 8) {
    twelve = expandUpcE(raw);
    if (!twelve) return { error: 'That 8-digit barcode isn\'t a UPC-E. Type the full 12-digit UPC printed on the package.' };
    note = `Short barcode ${raw} read as UPC ${twelve}`;
  } else if (raw.length === 6) {
    return { error: 'That is only part of a short barcode. Type all 8 digits, or the full 12-digit UPC.' };
  } else if (raw.length === 11) {
    twelve = raw + upcCheckDigit(raw);
    note = `Check digit ${twelve[11]} added`;
  } else if (raw.length === 12) {
    twelve = raw;
  } else if (raw.length === 13 && raw[0] === '0') {
    twelve = raw.slice(1);
  } else if (raw.length === 14 && raw.startsWith('00')) {
    twelve = raw.slice(2);
  } else if (raw.length === 13) {
    return { error: 'That looks like a 13-digit EAN barcode that isn\'t a UPC-A. This form only adds 12-digit UPC-A items for now.' };
  } else {
    return { error: `A UPC-A has 12 digits; that has ${raw.length}` };
  }
  const want = upcCheckDigit(twelve.slice(0, 11));
  if (Number(twelve[11]) !== want) return { error: `The check digit doesn't match (the last digit should be ${want}). Check the number or scan it again.` };
  return { upc: twelve, plu: `00${twelve}`, note };
}

// A description the register accepts: capitals, single spaces, up to 40 characters.
export function cleanDescription(text) {
  const d = String(text ?? '').toUpperCase().replace(/\s+/g, ' ').trim();
  if (!d) return { error: 'Enter the name as it should show on the register' };
  if (d.length > 40) return { error: `The register allows 40 characters; that is ${d.length}` };
  if (/[<>]/.test(d)) return { error: 'Leave out < and >' };
  return { description: d };
}

// "By department": how the store's existing items in a department are set up, most common
// first: [{ product_code, fees, taxes, id_checks, count }].
export function departmentSetups(plus, department) {
  const counts = new Map();
  for (const p of plus || []) {
    if (Number(p.department) !== Number(department)) continue;
    const setup = {
      product_code: p.product_code,
      fees: [...(p.fees || [])].sort((x, y) => x - y),
      taxes: [...(p.taxes || [])].sort((x, y) => x - y),
      id_checks: [...(p.id_checks || [])].sort((x, y) => x - y),
    };
    const key = JSON.stringify(setup);
    const seen = counts.get(key) || { ...setup, count: 0 };
    seen.count += 1;
    counts.set(key, seen);
  }
  return [...counts.values()].sort((x, y) => y.count - x.count);
}

// Departments that have items, with names and counts, by name.
export function departmentList(plus, lookups) {
  const counts = {};
  for (const p of plus || []) if (p.department != null) counts[p.department] = (counts[p.department] || 0) + 1;
  return Object.entries(counts)
    .map(([d, count]) => ({ department: Number(d), name: lookups?.departments?.[d] || `Dept ${d}`, count }))
    .sort((x, y) => x.name.localeCompare(y.name));
}
