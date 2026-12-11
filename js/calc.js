/* Sale arithmetic shown on screen. It mirrors the database function
 * create_sale exactly (the database is still the final authority).
 * All amounts are worked in whole cents. */
(function (root) {
  "use strict";
  const toCents = v => { const n = Number(v); return Number.isFinite(n) ? Math.round(n * 100) : NaN; };

  function unitPrice(product, saleType) {
    if (saleType === "Wholesale" && product.wholesale_price != null) return toCents(product.wholesale_price);
    return toCents(product.retail_price);
  }

  /**
   * @param lines    [{product, qty, discount}]  (qty, discount as typed)
   * @param saleType "Retail" | "Wholesale"
   * @param method   "Cash" | "Mpesa" | "Card" | "Debt"
   * @param received amount the customer handed over now (Ksh, as typed)
   */
  function computeSale(lines, saleType, method, received) {
    const errors = [];
    let subtotal = 0, discountTotal = 0;
    const out = lines.map(l => {
      const p = l.product;
      const qty = Number(l.qty);
      const price = unitPrice(p, saleType);
      const disc = l.discount === "" || l.discount == null ? 0 : toCents(l.discount);
      const gross = Number.isInteger(qty) && qty > 0 ? qty * price : 0;
      const lineErr = [];
      if (!Number.isInteger(qty) || qty <= 0) lineErr.push("Quantity must be a whole number above 0");
      else if (qty > p.quantity)               lineErr.push(`Only ${p.quantity} in stock`);
      if (Number.isNaN(disc) || disc < 0)      lineErr.push("Discount cannot be negative");
      else if (disc > gross)                   lineErr.push("Discount is more than the line value");
      const lineTotal = lineErr.length ? 0 : gross - disc;
      if (!lineErr.length) { subtotal += gross; discountTotal += disc; }
      lineErr.forEach(e => errors.push(`${p.name}: ${e}`));
      return { product: p, qty, price, discount: disc, gross, lineTotal, errors: lineErr };
    });

    const total = subtotal - discountTotal;
    let rec = received === "" || received == null ? 0 : toCents(received);
    if (Number.isNaN(rec) || rec < 0) { errors.push("Amount received must be 0 or more"); rec = 0; }

    let paid, change = 0;
    if (method === "Cash" || method === "Debt") {      // cash can be more than the total → change
      paid = Math.min(rec, total);
      change = Math.max(rec - total, 0);
      if (method === "Debt" && change > 0) { errors.push("Deposit is more than the total"); change = 0; }
    } else {                                            // M-Pesa / card: exact amount only
      paid = rec;
      if (rec > total) errors.push("Amount paid is more than the total");
      paid = Math.min(rec, total);
    }
    const balance = total - paid;
    return { lines: out, subtotal, discountTotal, total, received: rec, paid, change, balance, errors };
  }

  const api = { computeSale, toCents };
  if (typeof module !== "undefined") module.exports = api; else root.InvCalc = api;
})(typeof window !== "undefined" ? window : globalThis);
