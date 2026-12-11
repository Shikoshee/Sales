/* Sale arithmetic shown on screen. Mirrors the database function create_sale
 * (the database is still the final authority). Amounts are in whole cents,
 * quantities in thousandths, so there are no floating-point errors. */
(function (root) {
  "use strict";
  const toCents = v => { const n = Number(v); return Number.isFinite(n) ? Math.round(n * 100) : NaN; };
  const toMilli = v => { const n = Number(v); return Number.isFinite(n) ? Math.round(n * 1000) : NaN; };

  function unitPrice(unit, saleType) {
    if (saleType === "Wholesale" && unit.wholesale_price != null) return toCents(unit.wholesale_price);
    return toCents(unit.retail_price);
  }
  function vatRate(product, biz) {
    if (!biz || !biz.vat_registered) return 0;
    return product.vat_category === "standard" ? Number(biz.standard_vat_rate || 0) : 0;
  }

  /**
   * lines:    [{product, unit, qty, discount}]  (qty, discount as typed; product has sellable, allow_decimal, name, base_unit)
   * biz:      {vat_registered, standard_vat_rate}
   * received: amount handed over now (as typed)
   */
  function computeSale(lines, saleType, method, received, biz) {
    const errors = [];
    let subtotal = 0, discountTotal = 0, vatTotal = 0;
    const usedMilli = {};                      // base units per product across lines (packs + pieces)

    const out = lines.map(l => {
      const p = l.product, u = l.unit;
      const q = Number(l.qty);
      const qm = toMilli(l.qty);
      const factorMilli = toMilli(u.factor);
      const baseMilli = Number.isFinite(qm) ? Math.round(qm * factorMilli / 1000) : NaN;
      const price = unitPrice(u, saleType);
      const disc = l.discount === "" || l.discount == null ? 0 : toCents(l.discount);
      const lineErr = [];

      if (!Number.isFinite(q) || qm <= 0) lineErr.push("Quantity must be above 0");
      else if (!p.allow_decimal && baseMilli % 1000 !== 0) lineErr.push(`Sold in whole ${p.base_unit} only`);
      const gross = lineErr.length ? 0 : Math.round(qm * price / 1000);
      if (Number.isNaN(disc) || disc < 0) lineErr.push("Discount cannot be negative");
      else if (disc > gross) lineErr.push("Discount is more than the line value");

      if (!lineErr.length) usedMilli[p.id] = (usedMilli[p.id] || 0) + baseMilli;
      const lineTotal = lineErr.length ? 0 : gross - disc;
      const rate = vatRate(p, biz);
      const vat = rate ? Math.round(lineTotal * rate / (100 + rate)) : 0;
      if (!lineErr.length) { subtotal += gross; discountTotal += disc; vatTotal += vat; }
      return { product: p, unit: u, qty: q, baseMilli, price, discount: disc, gross, lineTotal, vatRate: rate, vat, errors: lineErr };
    });

    // stock check per product (all its lines together)
    Object.keys(usedMilli).forEach(pid => {
      const first = out.find(l => String(l.product.id) === pid);
      const available = toMilli(first.product.sellable ?? first.product.quantity);
      if (usedMilli[pid] > available) {
        const msg = `Only ${available / 1000} ${first.product.base_unit} in stock`;
        out.filter(l => String(l.product.id) === pid).forEach(l => { l.errors.push(msg); });
      }
    });
    out.forEach(l => l.errors.forEach(e => errors.push(`${l.product.name}${l.unit.is_base ? "" : " (" + l.unit.name + ")"}: ${e}`)));
    // drop lines with stock errors from the totals
    out.forEach(l => {
      if (l.errors.length && l.lineTotal) { subtotal -= l.gross; discountTotal -= l.discount; vatTotal -= l.vat; l.lineTotal = 0; }
    });

    const total = subtotal - discountTotal;
    let rec = received === "" || received == null ? 0 : toCents(received);
    if (Number.isNaN(rec) || rec < 0) { errors.push("Amount received must be 0 or more"); rec = 0; }
    let paid, change = 0;
    if (method === "Cash" || method === "Debt") {
      paid = Math.min(rec, total);
      change = Math.max(rec - total, 0);
      if (method === "Debt" && change > 0) { errors.push("Deposit is more than the total"); change = 0; }
    } else {
      if (rec > total) errors.push("Amount paid is more than the total");
      paid = Math.min(rec, total);
    }
    return { lines: out, subtotal, discountTotal, vatTotal, total, received: rec, paid, change, balance: total - paid, errors,
             needsPrescription: out.some(l => l.product.prescription_only) };
  }

  const api = { computeSale, toCents, toMilli };
  if (typeof module !== "undefined") module.exports = api; else root.InvCalc = api;
})(typeof window !== "undefined" ? window : globalThis);
