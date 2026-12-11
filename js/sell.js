/* Sell page: scan barcodes or search, sell in any pack (box / strip / piece / kg),
 * VAT and prescriptions. The database recalculates everything on confirm. */
(function () {
  "use strict";
  const { sb, esc, money, qty, fromCents, rpc, errText } = Inv;
  const { computeSale } = InvCalc;
  const $ = id => document.getElementById(id);

  let products = [];
  let byBarcode = new Map(), bySku = new Map();
  let cart = [];                    // [{pid, uid, qty, discount}]
  let clientId = null;              // one id per sale attempt → never recorded twice
  let busy = false;

  const prod = id => products.find(p => p.id === id);
  const unitOf = (p, uid) => (p?.units || []).find(u => u.id === uid);
  const baseUnit = p => (p.units || []).find(u => u.is_base) || p.units?.[0];

  function index(list) {
    products = list;
    byBarcode = new Map(); bySku = new Map();
    products.forEach(p => {
      if (p.sku) bySku.set(p.sku.toLowerCase(), p);
      (p.units || []).forEach(u => { if (u.barcode) byBarcode.set(u.barcode, { p, u }); });
    });
  }
  // Saved copy first (instant), then the up-to-date stock as soon as it arrives.
  async function loadProducts() {
    index(await Inv.getCatalog(Inv.branchId, fresh => { index(fresh); if (booted) { cart.length ? updateTotals() : renderCart(); } }));
  }
  let booted = false;

  // ---------- adding items ----------
  async function addItem(p, u, n = 1) {
    if (!p || !u) return;
    if (Number(p.sellable) <= 0) {
      await alert(`${p.name} is out of stock${Number(p.expired_qty) > 0 ? " (only expired stock left)" : ""}.`); return;
    }
    const line = cart.find(c => c.pid === p.id && c.uid === u.id);
    if (line) line.qty = qty(Number(line.qty || 0) + n);
    else cart.push({ pid: p.id, uid: u.id, qty: String(n), discount: "" });
    clientId = null;
    renderCart();
  }

  $("scanInput").addEventListener("keydown", async e => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    const code = e.target.value.trim();
    if (!code) return;
    const hit = byBarcode.get(code);
    if (hit) await addItem(hit.p, hit.u);
    else if (bySku.has(code.toLowerCase())) { const p = bySku.get(code.toLowerCase()); await addItem(p, baseUnit(p)); }
    else {
      const m = products.filter(p => p.name.toLowerCase().includes(code.toLowerCase()));
      if (m.length === 1) await addItem(m[0], baseUnit(m[0]));
      else { $("searchProduct").value = code; showResults(code); if (!m.length) await alert(`No product with code "${code}".`); }
    }
    e.target.value = "";
  });

  function showResults(q) {
    q = q.trim().toLowerCase();
    const box = $("searchResults");
    if (!q) { box.innerHTML = ""; return; }
    const list = products.filter(p => p.name.toLowerCase().includes(q) || (p.sku || "").toLowerCase().includes(q) ||
                                      (p.category || "").toLowerCase().includes(q)).slice(0, 30);
    box.innerHTML = list.map(p => `
      <div class="search-item ${Number(p.sellable) <= 0 ? "out" : ""}">
        <div><b>${esc(p.name)}</b> ${p.weight ? `(${esc(qty(p.weight))}${esc(p.weight_unit || "")})` : ""}
          ${p.prescription_only ? '<span class="rx">Rx</span>' : ""}
          <small> — ${esc(qty(p.sellable))} ${esc(p.base_unit)} in stock${p.next_expiry ? `, exp ${esc(p.next_expiry)}` : ""}</small></div>
        <div class="unit-btns">${(p.units || []).map(u =>
          `<button type="button" data-pid="${p.id}" data-uid="${u.id}">+ ${esc(u.name)} ${money(u.retail_price)}</button>`).join("")}</div>
      </div>`).join("") || `<div class="search-item out">No match</div>`;
  }
  $("searchProduct").addEventListener("input", e => showResults(e.target.value));
  $("searchResults").addEventListener("click", async e => {
    const b = e.target.closest("button[data-pid]");
    if (!b) return;
    const p = prod(Number(b.dataset.pid));
    await addItem(p, unitOf(p, Number(b.dataset.uid)));
    $("searchProduct").value = ""; $("searchResults").innerHTML = "";
    $("scanInput").focus();
  });

  // ---------- cart ----------
  function renderCart() {
    cart = cart.filter(c => prod(c.pid) && unitOf(prod(c.pid), c.uid));
    const cont = $("sellContainer");
    if (!cart.length) { cont.innerHTML = `<p class="empty">Scan a barcode or search above to add products.</p>`; updateTotals(); return; }
    cont.innerHTML = cart.map((c, i) => {
      const p = prod(c.pid), u = unitOf(p, c.uid);
      const br = Inv.packBreakdown(p, p.sellable);
      return `
      <div class="product-card cart-row" data-i="${i}">
        <div class="c-name"><b>${esc(p.name)}</b> ${p.prescription_only ? '<span class="rx">Rx</span>' : ""}
          <small>In stock: ${esc(qty(p.sellable))} ${esc(p.base_unit)}${br ? ` (${esc(br)})` : ""}${p.next_expiry ? ` · exp ${esc(p.next_expiry)}` : ""}</small></div>
        <select class="unitSel" aria-label="Sell as">${p.units.map(x => `<option value="${x.id}" ${x.id === u.id ? "selected" : ""}>${esc(x.name)}${x.is_base ? "" : ` (${esc(qty(x.factor))})`} — ${money(x.retail_price)}${x.wholesale_price != null ? ` / W ${money(x.wholesale_price)}` : ""}</option>`).join("")}</select>
        <input type="number" class="qtyInput" aria-label="Quantity" min="0" step="${p.allow_decimal ? "any" : "1"}" value="${esc(c.qty)}" inputmode="decimal">
        <input type="number" class="discountInput" aria-label="Discount" min="0" step="0.01" value="${esc(c.discount)}" placeholder="Discount">
        <div class="c-total"><span class="lineTotal">0</span><small class="vatNote"></small></div>
        <button class="btn-remove" data-remove="${i}" title="Remove">✕</button>
        <div class="line-error"></div>
      </div>`;
    }).join("");
    updateTotals();
  }

  $("sellContainer").addEventListener("input", e => {
    const card = e.target.closest(".product-card"); if (!card) return;
    const c = cart[Number(card.dataset.i)];
    if (e.target.classList.contains("qtyInput")) c.qty = e.target.value;
    if (e.target.classList.contains("discountInput")) c.discount = e.target.value;
    clientId = null; updateTotals();
  });
  $("sellContainer").addEventListener("change", async e => {
    if (!e.target.classList.contains("unitSel")) return;
    const i = Number(e.target.closest(".product-card").dataset.i);
    const uid = Number(e.target.value);
    if (cart.some((c, j) => j !== i && c.pid === cart[i].pid && c.uid === uid)) {
      await alert("This pack is already in the sale — change its quantity instead."); renderCart(); return;
    }
    cart[i].uid = uid; clientId = null; renderCart();
  });
  $("sellContainer").addEventListener("click", e => {
    const i = e.target.dataset?.remove;
    if (i == null) return;
    cart.splice(Number(i), 1); clientId = null; renderCart();
  });

  function current() {
    const lines = cart.map(c => { const p = prod(c.pid); return { product: p, unit: unitOf(p, c.uid), qty: c.qty, discount: c.discount }; });
    return computeSale(lines, $("saleType").value, $("payment").value, $("amountPaid").value, Inv.business);
  }

  // big payment buttons drive the (hidden) payment select
  function syncPay() {
    document.querySelectorAll("#payMethods button").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.m === $("payment").value)));
  }
  $("payMethods").addEventListener("click", e => {
    const b = e.target.closest("button[data-m]"); if (!b) return;
    $("payment").value = b.dataset.m;
    $("payment").dispatchEvent(new Event("change"));
  });
  // keyboard: F2 scan, F9 confirm, F10 confirm and print
  document.addEventListener("keydown", e => {
    if (document.querySelector(".inv-overlay, #inventra-modal-overlay")) return;
    if (e.key === "F2")  { e.preventDefault(); $("scanInput").focus(); }
    if (e.key === "F9")  { e.preventDefault(); window.handleSale(false); }
    if (e.key === "F10") { e.preventDefault(); window.handleSale(true); }
  });

  function updateTotals() {
    syncPay();
    const method = $("payment").value;
    const r = current();
    document.querySelectorAll(".product-card").forEach((card, i) => {
      const l = r.lines[i]; if (!l) return;
      card.querySelector(".lineTotal").textContent = money(fromCents(l.lineTotal));
      card.querySelector(".vatNote").textContent = l.vatRate ? `incl. VAT ${money(fromCents(l.vat))}` : "";
      card.querySelector(".line-error").textContent = l.errors.join(" · ");
    });
    $("subTotal").textContent   = money(fromCents(r.subtotal));
    $("discTotal").textContent  = money(fromCents(r.discountTotal));
    $("grandTotal").textContent = money(fromCents(r.total));
    $("vatTotal").textContent   = money(fromCents(r.vatTotal));
    $("vatRow").classList.toggle("hidden", !Inv.business?.vat_registered);
    $("paidNow").textContent    = money(fromCents(r.paid));
    $("change").textContent     = money(fromCents(r.change));
    $("changeRow").classList.toggle("hidden", method !== "Cash");
    $("balance").textContent    = money(fromCents(r.balance));

    $("wholesaleField").classList.toggle("hidden", $("saleType").value !== "Wholesale");
    $("mpesaField").classList.toggle("hidden", method !== "Mpesa");
    $("debtorField").classList.toggle("hidden", !(r.balance > 0 && r.total > 0));
    $("rxField").classList.toggle("hidden", !r.needsPrescription);
    $("amountLabel").textContent = { Cash: "Cash received", Mpesa: "Amount paid by M-Pesa",
                                     Card: "Amount paid by card", Debt: "Deposit paid now in cash (optional)" }[method];
    $("formErrors").textContent = r.errors.join("\n");
    return r;
  }

  ["saleType", "payment"].forEach(id => $(id).addEventListener("change", () => { clientId = null; updateTotals(); }));
  ["amountPaid", "debtorName", "mpesaCode", "customerName", "wholesaleShop", "rxRef", "rxPrescriber"].forEach(id =>
    $(id).addEventListener("input", () => { clientId = null; updateTotals(); }));
  $("payFullBtn").addEventListener("click", () => {
    $("amountPaid").value = fromCents(current().total).toFixed(2); clientId = null; updateTotals();
  });

  // ---------- M-Pesa prompt (STK push to this business's Paybill/Till) ----------
  let mpesa = { active: false, require_confirmed: false };
  function mpesaMsg(text, cls) {
    const el = $("mpesaStatus");
    el.className = "mpesa-status" + (cls ? " " + cls : ""); el.textContent = text;
  }
  function useConfirmed(code, amount) {
    $("mpesaCode").value = code;
    const total = fromCents(current().total);
    if (!(Number($("amountPaid").value) > 0)) $("amountPaid").value = Math.min(Number(amount), total).toFixed(2);
    clientId = null; updateTotals();
  }
  // Payments received for this branch but not yet used on a sale. New ones pop up with the payer's name.
  let seen = null;
  function beep() {
    try { const c = new (window.AudioContext || window.webkitAudioContext)(); const o = c.createOscillator(); const g = c.createGain();
          o.frequency.value = 880; g.gain.value = 0.08; o.connect(g); g.connect(c.destination); o.start(); o.stop(c.currentTime + 0.25); } catch (_) {}
  }
  function toast(p) {
    const box = $("payToasts");
    const el = document.createElement("div");
    el.className = "pay-toast";
    el.innerHTML = `<div class="pt-title">💰 M-Pesa payment received</div>
      <div class="pt-who">${esc(p.payer_name || "Customer")}</div>
      <div class="pt-amt">${money(p.paid_amount)}</div>
      <div class="pt-code">Code ${esc(p.mpesa_receipt)}${p.paid_phone ? " · " + esc(String(p.paid_phone).slice(0, 14)) : ""}</div>
      <div class="pt-actions"><button type="button" class="pt-use">Use for this sale</button><button type="button" class="pt-later">Later</button></div>`;
    el.querySelector(".pt-use").onclick = () => { usePayment(p); el.remove(); };
    el.querySelector(".pt-later").onclick = () => el.remove();
    box.prepend(el);
    setTimeout(() => el.classList.add("show"), 10);
    beep();
  }
  function usePayment(p) {
    $("payment").value = "Mpesa";
    useConfirmed(p.mpesa_receipt, p.paid_amount);
    mpesaMsg(`✅ ${p.payer_name || "Customer"} paid ${money(p.paid_amount)} — code ${p.mpesa_receipt}`, "ok");
    $("mpesaStatus").classList.remove("hidden");
  }
  async function loadUnused() {
    if (!mpesa.active || document.hidden) return;
    try {
      const list = await rpc("unused_mpesa_payments", { p_branch: Inv.branchId });
      const box = $("mpesaUnused");
      box.classList.toggle("hidden", !list.length);
      box.innerHTML = list.length ? "Received, not yet used on a sale: " + list.map(x =>
        `<button type="button" data-code="${esc(x.mpesa_receipt)}">${esc(x.payer_name || "Customer")} · ${money(x.paid_amount)} · ${esc(x.mpesa_receipt)}</button>`).join("") : "";
      box._list = list;
      if (seen === null) seen = new Set(list.map(x => x.mpesa_receipt));      // don't pop up old ones
      else list.filter(x => !seen.has(x.mpesa_receipt)).forEach(x => { seen.add(x.mpesa_receipt); toast(x); });
    } catch (_) {}
  }
  $("mpesaUnused").addEventListener("click", e => {
    const b = e.target.closest("button[data-code]"); if (!b) return;
    const p = ($("mpesaUnused")._list || []).find(x => x.mpesa_receipt === b.dataset.code); if (p) usePayment(p);
  });

  window.triggerMpesaPrompt = async function () {
    const phone = $("mpesaPhone").value.trim();
    const amount = Number($("amountPaid").value) || fromCents(current().total);
    if (!/^(?:\+?254|0)?[17]\d{8}$/.test(phone.replace(/\s/g, ""))) { await alert("Enter a valid Safaricom number, e.g. 0712345678."); return; }
    if (!(amount > 0)) { await alert("Add items or enter the amount to be paid first."); return; }
    const btn = $("mpesaPromptBtn"); btn.disabled = true;
    $("mpesaStatus").classList.remove("hidden");
    try {
      const st = await Inv.mpesaPrompt(phone, amount, Inv.branchId, t => mpesaMsg(t));
      if (st.status === "success") {
        mpesaMsg(`✅ Paid ${money(st.paid_amount)} — M-Pesa code ${st.mpesa_receipt}`, "ok");
        useConfirmed(st.mpesa_receipt, st.paid_amount);
      } else {
        mpesaMsg(`❌ ${st.status === "cancelled" ? "The customer cancelled the prompt." : st.status === "timeout" ? "No answer from the customer's phone." : (st.result_desc || "Payment failed.")} You can send the prompt again.`, "bad");
      }
    } catch (e) {
      mpesaMsg("❌ " + errText(e), "bad");
    } finally { btn.disabled = false; loadUnused(); }
  };

  // ---------- confirm sale ----------
  window.handleSale = async function (printIt) {
    if (busy) return;
    const r = updateTotals();
    const method = $("payment").value, saleType = $("saleType").value;
    const debtor = $("debtorName").value.trim();
    const code = $("mpesaCode").value.trim().toUpperCase();

    if (!cart.length) { await alert("No products selected!"); return; }
    if (!Inv.branchId) { await alert("No branch is selected."); return; }
    if (r.errors.length) { await alert("❌ Please fix:\n\n" + r.errors.join("\n")); return; }
    if (saleType === "Wholesale" && !$("wholesaleShop").value.trim()) { await alert("Enter the wholesale customer / shop name."); return; }
    if (r.needsPrescription && !$("rxRef").value.trim()) { await alert("This sale has prescription-only items. Enter the prescription number."); return; }
    if (r.balance > 0 && !debtor) { await alert(`Balance of ${money(fromCents(r.balance))} is unpaid.\nEnter the debtor's name.`); return; }
    if (method === "Mpesa" && r.paid > 0 && !/^[A-Z0-9]{8,12}$/.test(code)) {
      await alert("Enter the M-Pesa transaction code from the customer's confirmation SMS (e.g. SKL3ABCD12)."); return;
    }
    if (r.balance > 0 && !(await confirm(`Record ${money(fromCents(r.balance))} as a debt for ${debtor}?`))) return;

    clientId = clientId || Inv.uuid();
    const payload = {
      client_id: clientId, branch_id: Inv.branchId, sale_type: saleType, payment_method: method,
      customer_name: $("customerName").value.trim(),
      debtor_name: r.balance > 0 ? debtor : "", debtor_phone: r.balance > 0 ? $("debtorPhone").value.trim() : "",
      shop_name: saleType === "Wholesale" ? $("wholesaleShop").value.trim() : "",
      prescription_ref: r.needsPrescription ? $("rxRef").value.trim() : "", prescriber: r.needsPrescription ? $("rxPrescriber").value.trim() : "",
      amount_paid: fromCents(r.paid).toFixed(2),
      cash_tendered: method === "Cash" ? fromCents(r.received).toFixed(2) : null,
      payment_reference: method === "Mpesa" ? code : "",
      items: r.lines.map(l => ({ product_id: l.product.id, unit_id: l.unit.id, qty: String(l.qty), discount: fromCents(l.discount).toFixed(2) }))
    };

    busy = true;
    document.querySelectorAll(".btn-sell,.btn-print").forEach(b => b.disabled = true);
    try {
      let sale;
      try {
        sale = await rpc("create_sale", { p: payload });
      } catch (e) {
        if (!Inv.isNetworkError(e)) throw e;
        Inv.enqueue("create_sale", { p: payload },
          `${new Date().toLocaleString()} — ${money(fromCents(r.total))} (${r.lines.map(l => l.product.name).join(", ")})`);
        sale = offlineReceipt(payload, r);
        await alert("📶 No internet. The sale was saved on this device and will be sent automatically when you are back online.");
      }
      finish(sale, printIt);
    } catch (e) {
      await alert("❌ Sale NOT recorded:\n\n" + errText(e));
      await loadProducts(); renderCart();
    } finally {
      busy = false;
      document.querySelectorAll(".btn-sell,.btn-print").forEach(b => b.disabled = false);
    }
  };

  function offlineReceipt(p, r) {
    return {
      offline: true, receipt_no: "PENDING (offline)", created_at: new Date().toISOString(), branch_id: Inv.branchId,
      sale_type: p.sale_type, payment_method: p.payment_method, customer_name: p.customer_name, debtor_name: p.debtor_name,
      shop_name: p.shop_name, prescription_ref: p.prescription_ref, prescriber: p.prescriber,
      subtotal: fromCents(r.subtotal), discount_total: fromCents(r.discountTotal), total: fromCents(r.total), vat_total: fromCents(r.vatTotal),
      amount_paid: fromCents(r.paid), change_given: p.payment_method === "Cash" ? fromCents(r.change) : null, balance: fromCents(r.balance),
      payments: p.payment_reference ? [{ reference: p.payment_reference }] : [],
      items: r.lines.map(l => ({ product_name: l.product.name, unit_name: l.unit.name, qty: l.qty, unit_price: fromCents(l.price),
        discount: fromCents(l.discount), line_total: fromCents(l.lineTotal), vat_rate: l.vatRate, vat_amount: fromCents(l.vat) }))
    };
  }

  async function finish(sale, printIt) {
    cart = []; clientId = null;
    sessionStorage.removeItem("sellIds");
    const next = () => { location.href = "Sell.html"; };
    if (printIt) {
      Inv.printReceipt(sale, { servedBy: Inv.profile?.full_name || Inv.profile?.email, after: next });
    } else {
      await alert(`✅ Sale completed.\nReceipt: ${sale.receipt_no}\nTotal: ${money(sale.total)}` +
                  (Number(sale.change_given) > 0 ? `\nChange: ${money(sale.change_given)}` : ""));
      next();
    }
  }

  window.goBack = () => { location.href = Inv.isAdmin() ? "Stock.html" : "user_stock.html"; };

  (async () => {
    await Inv.requireAuth(["user", "owner", "admin", "super_admin"]);
    $("branchLabel").textContent = Inv.branchName(Inv.branchId);
    const productsReady = loadProducts();                  // runs at the same time as the M-Pesa check
    const mpesaStatus = () => rpc("get_mpesa_status", { p_branch: Inv.branchId }).then(st => {
      mpesa = st || mpesa;
      $("mpesaPromptBtn").classList.toggle("hidden", !mpesa.active);
      $("mpesaPayTo").textContent = mpesa.pay_to ? `Customer pays to: ${mpesa.pay_to}` : "";
      $("mpesaCodeHint").textContent = mpesa.require_confirmed ? "(only payments received from Safaricom are accepted)" : "(fills in by itself when paid, or type it from the SMS)";
    });
    mpesaStatus().then(() => {
      loadUnused();
      setInterval(loadUnused, 5000);                        // new payments to the Till pop up within ~5 seconds
    }).catch(() => {});
    Inv.live(["settings"], () => mpesaStatus().catch(() => {}));
    $("payment").addEventListener("change", () => { if ($("payment").value === "Mpesa") loadUnused(); });
    await productsReady;
    const ids = JSON.parse(sessionStorage.getItem("sellIds") || "[]");
    ids.map(prod).filter(p => p && Number(p.sellable) > 0).forEach(p => cart.push({ pid: p.id, uid: baseUnit(p).id, qty: "1", discount: "" }));
    renderCart(); booted = true;
    $("scanInput").focus();
    // new products, prices and stock (from this or any other device) appear without refreshing
    Inv.live(["stock"], async () => { await loadProducts(); cart.length ? updateTotals() : renderCart(); });
  })();
})();
