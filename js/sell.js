/* Sell page. The screen shows the totals; the database recalculates
 * everything from its own prices and stock when the sale is confirmed. */
(function () {
  "use strict";
  const { sb, esc, money, fromCents, rpc, errText } = Inv;
  const { computeSale } = InvCalc;
  const $ = id => document.getElementById(id);

  let products = [];                 // from product_list (no buying prices for cashiers)
  let cart = [];                     // [{id, qty, discount}]
  let clientId = null;               // one id per sale attempt → the server never records it twice
  let busy = false;

  const byId = id => products.find(p => p.id === id);

  async function loadProducts() {
    const { data, error } = await sb.from("product_list").select("*").order("name");
    if (error) products = JSON.parse(localStorage.getItem("inv_products_cache") || "[]");
    else { products = data || []; localStorage.setItem("inv_products_cache", JSON.stringify(products)); }
  }

  // ---------- search ----------
  $("searchProduct").addEventListener("input", function () {
    const q = this.value.trim().toLowerCase();
    const box = $("searchResults");
    if (!q) { box.innerHTML = ""; return; }
    box.innerHTML = products.filter(p => p.name.toLowerCase().includes(q)).slice(0, 30).map(p => `
      <div class="search-item ${p.quantity <= 0 ? "out" : ""}" data-id="${p.id}">
        ${esc(p.name)} ${p.weight ? `(${esc(p.weight)}${esc(p.weight_unit || "")})` : ""} — ${p.quantity} in stock
      </div>`).join("") || `<div class="search-item out">No match</div>`;
  });
  $("searchResults").addEventListener("click", async e => {
    const el = e.target.closest(".search-item[data-id]");
    if (!el) return;
    const p = byId(Number(el.dataset.id));
    if (!p) return;
    if (p.quantity <= 0) { await alert(`${p.name} is out of stock.`); return; }
    if (cart.some(c => c.id === p.id)) { await alert("Product already added — change its quantity instead."); return; }
    cart.push({ id: p.id, qty: "1", discount: "" });
    $("searchProduct").value = ""; $("searchResults").innerHTML = "";
    renderCart();
  });

  // ---------- cart ----------
  function renderCart() {
    const cont = $("sellContainer");
    cart = cart.filter(c => byId(c.id));
    if (!cart.length) { cont.innerHTML = `<p class="empty">No products selected. Search above to add.</p>`; updateTotals(); return; }
    cont.innerHTML = cart.map(c => {
      const p = byId(c.id);
      return `
      <div class="product-card" data-id="${p.id}">
        <h3>${esc(p.name)}</h3>
        ${p.quantity <= 5 ? `<p class="low-stock">⚠ Low Stock</p>` : ""}
        <p class="avail"><strong>Available:</strong> ${p.quantity}</p>
        <p><strong>Retail:</strong> ${money(p.retail_price)}</p>
        <p><strong>Wholesale:</strong> ${p.wholesale_price == null ? "same as retail" : money(p.wholesale_price)}</p>
        <label>Quantity</label>
        <input type="number" class="qtyInput" min="1" step="1" max="${p.quantity}" value="${esc(c.qty)}" inputmode="numeric">
        <label>Discount (Ksh, whole line)</label>
        <input type="number" class="discountInput" min="0" step="0.01" value="${esc(c.discount)}" placeholder="0">
        <p><strong>Line Total:</strong> <span class="lineTotal">Ksh 0.00</span></p>
        <p class="line-error"></p>
        <button class="btn btn-remove" style="background:red;color:white;" data-remove="${p.id}">Remove</button>
      </div>`;
    }).join("");
    updateTotals();
  }

  $("sellContainer").addEventListener("input", e => {
    const card = e.target.closest(".product-card");
    if (!card) return;
    const item = cart.find(c => c.id === Number(card.dataset.id));
    if (e.target.classList.contains("qtyInput")) item.qty = e.target.value;
    if (e.target.classList.contains("discountInput")) item.discount = e.target.value;
    clientId = null;
    updateTotals();
  });
  $("sellContainer").addEventListener("click", e => {
    const id = e.target.dataset?.remove;
    if (!id) return;
    cart = cart.filter(c => c.id !== Number(id));
    clientId = null;
    renderCart();
  });

  function current() {
    const lines = cart.map(c => ({ product: byId(c.id), qty: c.qty, discount: c.discount }));
    return computeSale(lines, $("saleType").value, $("payment").value, $("amountPaid").value);
  }

  function updateTotals() {
    const method = $("payment").value;
    const r = current();
    document.querySelectorAll(".product-card").forEach((card, i) => {
      const l = r.lines[i];
      if (!l) return;
      card.querySelector(".lineTotal").textContent = money(fromCents(l.lineTotal));
      card.querySelector(".line-error").textContent = l.errors.join(" · ");
    });
    $("subTotal").textContent   = money(fromCents(r.subtotal));
    $("discTotal").textContent  = money(fromCents(r.discountTotal));
    $("grandTotal").textContent = money(fromCents(r.total));
    $("paidNow").textContent    = money(fromCents(r.paid));
    $("change").textContent     = money(fromCents(r.change));
    $("changeRow").classList.toggle("hidden", method !== "Cash");
    $("balance").textContent    = money(fromCents(r.balance));

    $("wholesaleField").classList.toggle("hidden", $("saleType").value !== "Wholesale");
    $("mpesaField").classList.toggle("hidden", method !== "Mpesa");
    $("debtorField").classList.toggle("hidden", !(r.balance > 0 && r.total > 0));
    $("amountLabel").textContent = { Cash: "Cash Received (Ksh)", Mpesa: "Amount Paid by M-Pesa (Ksh)",
                                     Card: "Amount Paid by Card (Ksh)", Debt: "Deposit Paid Now in Cash (Ksh)" }[method];
    $("formErrors").textContent = r.errors.join("\n");
    return r;
  }

  ["saleType", "payment"].forEach(id => $(id).addEventListener("change", () => { clientId = null; updateTotals(); }));
  ["amountPaid", "debtorName", "mpesaCode", "customerName", "wholesaleShop"].forEach(id =>
    $(id).addEventListener("input", () => { clientId = null; updateTotals(); }));

  $("payFullBtn").addEventListener("click", () => {
    $("amountPaid").value = fromCents(current().total).toFixed(2);
    clientId = null; updateTotals();
  });

  // ---------- M-Pesa prompt (STK push) ----------
  window.triggerMpesaPrompt = async function () {
    const phone = $("mpesaPhone").value.trim();
    const amount = Number($("amountPaid").value) || 0;
    if (!/^(?:\+?254|0)?[17]\d{8}$/.test(phone.replace(/\s/g, ""))) { await alert("Enter a valid Safaricom number, e.g. 0712345678."); return; }
    if (amount <= 0) { await alert("Enter the amount to be paid first."); return; }
    try {
      const { data: { session } } = await sb.auth.getSession();
      const res = await fetch(`${Inv.SUPABASE_URL}/functions/v1/stkpush`, {
        method: "POST",
        headers: { "Content-Type": "application/json", apikey: Inv.SUPABASE_ANON_KEY,
                   Authorization: "Bearer " + (session?.access_token || "") },
        body: JSON.stringify({ phone, amount })
      });
      const out = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(out.error || out.message || "Payment server error");
      await alert(`📲 M-Pesa prompt of ${money(amount)} sent.\n\nWhen the customer has paid, type the M-Pesa code from the confirmation SMS in the box below.`);
      $("mpesaCode").focus();
    } catch (e) {
      await alert("❌ Could not send the M-Pesa prompt: " + errText(e) + "\n\nThe customer can pay to the Till/Paybill directly; then enter the M-Pesa code.");
    }
  };

  // ---------- confirm sale ----------
  window.handleSale = async function (printReceipt) {
    if (busy) return;
    const r = updateTotals();
    const method = $("payment").value;
    const saleType = $("saleType").value;
    const debtor = $("debtorName").value.trim();
    const code = $("mpesaCode").value.trim().toUpperCase();

    if (!cart.length) { await alert("No products selected!"); return; }
    if (r.errors.length) { await alert("❌ Please fix:\n\n" + r.errors.join("\n")); return; }
    if (saleType === "Wholesale" && !$("wholesaleShop").value.trim()) { await alert("Enter the wholesale shop name."); return; }
    if (r.balance > 0 && !debtor) { await alert(`Balance of ${money(fromCents(r.balance))} is unpaid.\nEnter the debtor's name.`); return; }
    if (method === "Mpesa" && r.paid > 0 && !/^[A-Z0-9]{8,12}$/.test(code)) {
      await alert("Enter the M-Pesa transaction code from the customer's confirmation SMS (e.g. SKL3ABCD12)."); return;
    }
    if (r.balance > 0 && !(await confirm(`Record ${money(fromCents(r.balance))} as a debt for ${debtor}?`))) return;

    clientId = clientId || Inv.uuid();
    const payload = {
      client_id: clientId,
      sale_type: saleType,
      payment_method: method,
      customer_name: $("customerName").value.trim(),
      debtor_name: r.balance > 0 ? debtor : "",
      debtor_phone: r.balance > 0 ? $("debtorPhone").value.trim() : "",
      shop_name: saleType === "Wholesale" ? $("wholesaleShop").value.trim() : "",
      amount_paid: fromCents(r.paid).toFixed(2),
      cash_tendered: method === "Cash" ? fromCents(r.received).toFixed(2) : null,
      payment_reference: method === "Mpesa" ? code : "",
      items: r.lines.map(l => ({ product_id: l.product.id, qty: l.qty, discount: fromCents(l.discount).toFixed(2) }))
    };

    busy = true;
    document.querySelectorAll(".btn-sell,.btn-print").forEach(b => b.disabled = true);
    try {
      let sale;
      try {
        sale = await rpc("create_sale", { p: payload });
      } catch (e) {
        if (!Inv.isNetworkError(e)) throw e;
        // Offline: keep the sale on this device; it is sent automatically later.
        Inv.enqueue("create_sale", { p: payload },
          `${new Date().toLocaleString()} — ${money(fromCents(r.total))} (${r.lines.map(l => l.product.name).join(", ")})`);
        sale = offlineReceipt(payload, r);
        await alert("📶 No internet. The sale was saved on this device and will be sent automatically when you are back online.\n\nStock figures will update after it is sent.");
      }
      finishSale(sale, printReceipt);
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
      offline: true, receipt_no: "PENDING (offline)", created_at: new Date().toISOString(),
      sale_type: p.sale_type, payment_method: p.payment_method, customer_name: p.customer_name,
      debtor_name: p.debtor_name, shop_name: p.shop_name,
      subtotal: fromCents(r.subtotal), discount_total: fromCents(r.discountTotal), total: fromCents(r.total),
      amount_paid: fromCents(r.paid), change_given: p.payment_method === "Cash" ? fromCents(r.change) : null,
      balance: fromCents(r.balance),
      payments: p.payment_reference ? [{ reference: p.payment_reference }] : [],
      items: r.lines.map(l => ({ product_name: l.product.name, qty: l.qty, unit_price: fromCents(l.price),
                                 discount: fromCents(l.discount), line_total: fromCents(l.lineTotal) }))
    };
  }

  async function finishSale(sale, printReceipt) {
    cart = []; clientId = null;
    sessionStorage.removeItem("sellIds");
    if (!printReceipt) {
      await alert(`✅ Sale completed.\nReceipt: ${sale.receipt_no}\nTotal: ${money(sale.total)}` +
                  (Number(sale.change_given) > 0 ? `\nChange: ${money(sale.change_given)}` : ""));
      location.href = "sales_report.html";
      return;
    }
    printReceiptPage(sale);
  }

  function printReceiptPage(s) {
    const code = (s.payments || []).map(p => p.reference).filter(Boolean).join(", ");
    const html = `
      <h2 style="text-align:center;margin:0">ADONAI AGROVET</h2>
      <p style="text-align:center;margin:2px 0 8px">Sales Receipt</p>
      <p>Receipt No: <b>${esc(s.receipt_no)}</b></p>
      <p>Date: ${esc(Inv.kDateTime(s.created_at))}</p>
      <p>Served by: ${esc(Inv.profile?.full_name || Inv.profile?.email || "")}</p>
      <p>Customer: ${esc(s.customer_name || "N/A")}</p>
      <p>Sale Type: ${esc(s.sale_type)}${s.shop_name ? " — " + esc(s.shop_name) : ""}</p>
      <hr>
      <table><tr><th align="left">Item</th><th>Qty</th><th align="right">Price</th><th align="right">Total</th></tr>
      ${(s.items || []).map(i => `<tr><td>${esc(i.product_name)}${Number(i.discount) > 0 ? `<br><small>less ${money(i.discount)}</small>` : ""}</td>
        <td align="center">${esc(i.qty)}</td><td align="right">${money(i.unit_price)}</td><td align="right">${money(i.line_total)}</td></tr>`).join("")}
      </table><hr>
      <p>Subtotal: ${money(s.subtotal)}</p>
      ${Number(s.discount_total) > 0 ? `<p>Discount: −${money(s.discount_total)}</p>` : ""}
      <p><b>TOTAL: ${money(s.total)}</b></p>
      <p>Paid (${esc(s.payment_method)}): ${money(s.amount_paid)}</p>
      ${code ? `<p>M-Pesa Code: ${esc(code)}</p>` : ""}
      ${Number(s.change_given) > 0 ? `<p>Change: ${money(s.change_given)}</p>` : ""}
      ${Number(s.balance) > 0 ? `<p><b>Balance Due: ${money(s.balance)}</b></p><p>Debtor: ${esc(s.debtor_name)}</p>` : ""}
      ${s.offline ? `<p style="text-align:center"><b>OFFLINE — receipt number will be issued when synced</b></p>` : ""}
      <p style="text-align:center;">Thank You 🙏</p>`;
    const win = window.open("", "", "width=350,height=700");
    if (!win) { alert("Popup blocked — allow popups to print receipts. You can reprint from Sales Reports."); location.href = "sales_report.html"; return; }
    win.document.write(`<html><head><title>Receipt ${esc(s.receipt_no)}</title>
      <style>body{font-family:monospace;padding:10px;font-size:12px}p{margin:3px 0}table{width:100%;border-collapse:collapse;font-size:12px}</style>
      </head><body>${html}</body></html>`);
    win.document.close();
    win.focus(); win.print();
    let gone = false;
    const go = () => { if (!gone) { gone = true; location.href = "sales_report.html"; } };
    win.onafterprint = () => { win.close(); go(); };
    const t = setInterval(() => { if (win.closed) { clearInterval(t); go(); } }, 500);
  }
  window.printReceiptPage = printReceiptPage;

  window.goBack = () => { location.href = Inv.isAdmin() ? "Stock.html" : "user_stock.html"; };

  (async () => {
    await Inv.requireAuth(["user", "admin", "super_admin"]);
    await loadProducts();
    const ids = JSON.parse(sessionStorage.getItem("sellIds") || "[]");
    cart = ids.filter(id => byId(id) && byId(id).quantity > 0).map(id => ({ id, qty: "1", discount: "" }));
    renderCart();
    // Keep available quantities fresh while selling (another till may sell too).
    sb.channel("sell-sales").on("postgres_changes", { event: "INSERT", schema: "public", table: "sales" },
      Inv.debounce(async () => { await loadProducts(); updateTotals(); renderCartQuantities(); }, 500)).subscribe();
  })();

  function renderCartQuantities() {
    document.querySelectorAll(".product-card").forEach(card => {
      const p = byId(Number(card.dataset.id));
      if (p) card.querySelector(".avail").innerHTML = `<strong>Available:</strong> ${p.quantity}`;
    });
  }
})();
