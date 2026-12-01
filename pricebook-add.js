// Adding items to the Commander price book (Prices page, phase 3).
//
// PLU numbers: the store's convention is "00" + the 12-digit UPC-A, check digit included, which
// is how the Commander lists them after a reload (UPC 012000002304 is PLU 00012000002304).
// In the config site's Add form that is typed as 13 digits ("00" + the first 11 digits) and the
// Commander shows the check digit in its own box.
//
// Sending a new item to the register is switched off (ADD_SENDING_ON) until one real add has
// been captured from the config site, so the exact request format is known, not guessed.

export const ADD_SENDING_ON = false;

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

// What the owner typed or scanned → { upc (12 digits), plu (14 digits), note } or { error }.
// Accepts the 12-digit UPC-A (check digit verified), 11 digits (check digit added), the
// 13-digit EAN form of a UPC-A (leading 0) and the Commander's 14-digit PLU (leading 00).
export function normalizeUpc(input) {
  const raw = String(input ?? '').replace(/[\s-]/g, '');
  if (!raw) return { error: 'Scan or type the UPC from the barcode' };
  if (!/^\d+$/.test(raw)) return { error: 'A UPC is digits only' };
  if (raw.length === 8 || raw.length === 6) return { error: 'That is a short (UPC-E) barcode. Type the full 12-digit UPC printed on the box.' };
  let twelve;
  let note = '';
  if (raw.length === 11) {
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
