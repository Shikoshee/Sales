/* Sales report.
 *  Total Sales     = value of receipts made in the period (voided excluded)
 *  Cash Collected  = money actually received in the period, by payment date
 *                    (includes debt repayments; never counts a sale twice)
 *  Outstanding     = everything still owed today, all dates
 *  Gross Profit    = line totals − (qty × buying price at time of sale)  [admins]
 * Days are Kenya calendar days. */
(function () {
  "use strict";
  const { sb, esc, money, cents, fromCents, kDate, kDateTime, rpc, errText } = Inv;
  const $ = id => document.getElementById(id);
  let sales = [], items = {}, payments = [], outstanding = 0;

  async function fetchAll(query) {         // pages through results (Supabase returns max 1000 rows per request)
    const out = []; let from = 0;
    for (;;) {
      const { data, error } = await query().range(from, from + 999);
      if (error) throw error;
      out.push(...data);
      if (data.length < 1000) return out;
      from += 1000;
    }
  }

  async function load() {
    const from = $("dateFrom").value, to = $("dateTo").value || from;
    if (!from) return;
    if (to < from) { await alert("The 'To' date is before the 'From' date."); return; }
    const start = Inv.dayStart(from), end = Inv.dayEnd(to);
    $("periodLabel").textContent = from === to ? from : `${from} → ${to}`;
    try {
      sales = await fetchAll(() => sb.from("sales").select("*").gte("created_at", start).lt("created_at", end).order("created_at", { ascending: false }));
      items = {};
      const ids = sales.map(s => s.id);
      for (let i = 0; i < ids.length; i += 200) {
        const { data, error } = await sb.from("sale_items_view").select("*").in("sale_id", ids.slice(i, i + 200));
        if (error) throw error;
        data.forEach(it => (items[it.sale_id] ||= []).push(it));
      }
      payments = await fetchAll(() => sb.from("sale_payments").select("amount, method, paid_at, sale_id, sales!inner(voided, receipt_no)")
        .gte("paid_at", start).lt("paid_at", end).eq("sales.voided", false));
      const debts = await fetchAll(() => sb.from("sales").select("balance").gt("balance", 0).eq("voided", false));
      outstanding = debts.reduce((a, s) => a + cents(s.balance), 0);
      render();
    } catch (e) {
      await alert(Inv.isNetworkError(e) ? "📶 You are offline. Reports need an internet connection." : "❌ " + errText(e));
    }
  }

  function filtered() {
    const q = $("searchInput").value.trim().toLowerCase();
    const pay = $("paymentFilter").value, st = $("statusFilter").value;
    return sales.filter(s => {
      const names = (items[s.id] || []).map(i => i.product_name).join(" ").toLowerCase();
      const hay = `${s.receipt_no} ${s.customer_name || ""} ${s.debtor_name || ""} ${s.shop_name || ""} ${names}`.toLowerCase();
      return (!q || hay.includes(q)) && (!pay || s.payment_method === pay) && (!st || s.status === st);
    });
  }

  function render() {
    const list = filtered();
    const live = list.filter(s => !s.voided);
    const filteringSales = $("searchInput").value || $("paymentFilter").value || $("statusFilter").value;
    const ids = new Set(live.map(s => s.id));

    const totalSales = live.reduce((a, s) => a + cents(s.total), 0);
    // When filters are on, "collected" is limited to payments on the receipts shown.
    const pays = filteringSales ? payments.filter(p => ids.has(p.sale_id)) : payments;
    const collected = pays.reduce((a, p) => a + cents(p.amount), 0);
    let profit = 0, profitKnown = true;
    live.forEach(s => (items[s.id] || []).forEach(i => {
      if (i.unit_cost == null) profitKnown = false;
      else profit += cents(i.line_total) - Math.round(i.qty * cents(i.unit_cost));
    }));

    $("totalSales").textContent = money(fromCents(totalSales));
    $("totalPaid").textContent = money(fromCents(collected));
    $("totalDebt").textContent = money(fromCents(outstanding));
    $("totalTransactions").textContent = live.length;
    if (Inv.isAdmin()) {
      $("profitCard").classList.remove("hidden");
      $("totalProfit").textContent = money(fromCents(profit)) + (profitKnown ? "" : " *");
    }
    const byMethod = {};
    pays.forEach(p => byMethod[p.method] = (byMethod[p.method] || 0) + cents(p.amount));
    $("methodBreakdown").innerHTML = Object.keys(byMethod).sort().map(m =>
      `<span class="chip">${esc(m)}: ${money(fromCents(byMethod[m]))}</span>`).join("") || "";

    renderDaily(live, pays);
    renderTable(list);
  }

  function renderDaily(live, pays) {
    const daily = {};
    const day = d => (daily[d] ||= { sales: 0, collected: 0, unpaid: 0, profit: 0, count: 0 });
    live.forEach(s => {
      const d = day(kDate(s.created_at));
      d.sales += cents(s.total); d.unpaid += cents(s.balance); d.count++;
      (items[s.id] || []).forEach(i => { if (i.unit_cost != null) d.profit += cents(i.line_total) - Math.round(i.qty * cents(i.unit_cost)); });
    });
    pays.forEach(p => { day(kDate(p.paid_at)).collected += cents(p.amount); });
    const days = Object.keys(daily).sort().reverse();
    const card = d => `
      <div class="daily-card">
        <strong>${esc(d)}${d === Inv.today() ? " (Today)" : ""}</strong>
        <p>Sales: ${money(fromCents(daily[d].sales))} (${daily[d].count} receipts)</p>
        <p>Collected: ${money(fromCents(daily[d].collected))}</p>
        <p>Unpaid from that day: ${money(fromCents(daily[d].unpaid))}</p>
        ${Inv.isAdmin() ? `<p>Gross profit: ${money(fromCents(daily[d].profit))}</p>` : ""}
      </div>`;
    const box = $("dailySummary");
    if (!days.length) { box.innerHTML = `<p class="no-data">No sales in this period.</p>`; return; }
    box.innerHTML = card(days[0]) + (days.length > 1 ? `
      <button class="summary-toggle" id="toggleBtn">+ Show All Days</button>
      <div id="allDailyReports" class="hidden-summary">${days.slice(1).map(card).join("")}</div>` : "");
    $("toggleBtn")?.addEventListener("click", () => {
      const hidden = $("allDailyReports").classList.toggle("hidden-summary");
      $("toggleBtn").textContent = hidden ? "+ Show All Days" : "− Hide Days";
    });
  }

  function renderTable(list) {
    const tbody = $("salesTableBody");
    if (!list.length) { tbody.innerHTML = `<tr><td colspan="11" class="no-data">No sales found.</td></tr>`; return; }
    tbody.innerHTML = list.map(s => {
      const its = items[s.id] || [];
      const cls = { PAID: "status-paid", VOID: "status-void" }[s.status] || "status-unpaid";
      return `
      <tr class="${s.voided ? "voided" : ""}">
        <td>${esc(s.receipt_no)}</td>
        <td>${its.map(i => `${esc(i.product_name)} ×${i.qty}`).join("<br>")}</td>
        <td>${esc(s.debtor_name || s.customer_name || "N/A")}${s.shop_name ? `<br><small>${esc(s.shop_name)}</small>` : ""}</td>
        <td>${its.reduce((a, i) => a + i.qty, 0)}</td>
        <td>${money(s.total)}</td>
        <td>${money(s.amount_paid)}</td>
        <td>${money(s.balance)}</td>
        <td>${esc(s.payment_method)}</td>
        <td class="${cls}">${esc(s.status)}${s.voided ? `<br><small>${esc(s.void_reason || "")}</small>` : ""}</td>
        <td>${esc(kDateTime(s.created_at))}</td>
        <td class="actions">
          ${!s.voided && Number(s.balance) > 0 ? `<button class="btn btn-pay" data-act="pay" data-id="${s.id}">Receive Payment</button>` : ""}
          <button class="btn btn-print-small" data-act="print" data-id="${s.id}">Receipt</button>
          ${Inv.isAdmin() && !s.voided ? `<button class="btn btn-void" data-act="void" data-id="${s.id}">Void</button>` : ""}
        </td>
      </tr>`;
    }).join("");
  }

  // ---------- actions ----------

  async function receivePayment(s) {
    const p = await Inv.askPayment(cents(s.balance), `Receipt ${s.receipt_no} — ${s.debtor_name || s.customer_name || ""}`);
    if (!p) return;
    try {
      const r = await rpc("record_payment", { p_sale: s.id, p_amount: p.amount, p_method: p.method, p_reference: p.ref, p_batch: Inv.uuid() });
      await alert(Number(r.balance) > 0 ? `✅ Payment recorded.\nRemaining balance: ${money(r.balance)}` : "✅ Debt fully cleared!");
      await load();
    } catch (e) { await alert("❌ " + errText(e)); }
  }

  async function voidSale(s) {
    const reason = await prompt(`Void receipt ${s.receipt_no} (${money(s.total)})?\nStock will be returned and it will drop out of all totals.\n\nReason:`);
    if (!reason) { if (reason !== null) await alert("A reason is required."); return; }
    try { await rpc("void_sale", { p_sale: s.id, p_reason: reason }); await alert("✅ Sale voided."); await load(); }
    catch (e) { await alert("❌ " + errText(e)); }
  }

  async function reprint(s) {
    try {
      const full = await rpc("sale_json", { p_sale: s.id });
      openReceipt(full);
    } catch (e) { await alert("❌ " + errText(e)); }
  }

  function openReceipt(s) {
    const code = (s.payments || []).map(p => p.reference).filter(Boolean).join(", ");
    const w = window.open("", "", "width=350,height=700");
    if (!w) { alert("Popup blocked — allow popups to print receipts."); return; }
    w.document.write(`<html><head><title>Receipt ${esc(s.receipt_no)}</title>
      <style>body{font-family:monospace;padding:10px;font-size:12px}p{margin:3px 0}table{width:100%;border-collapse:collapse}</style></head><body>
      <h2 style="text-align:center;margin:0">ADONAI AGROVET</h2><p style="text-align:center">${s.voided ? "<b>VOIDED</b> — " : ""}Receipt copy</p>
      <p>Receipt No: <b>${esc(s.receipt_no)}</b></p><p>Date: ${esc(kDateTime(s.created_at))}</p>
      <p>Customer: ${esc(s.customer_name || "N/A")}</p><p>Sale Type: ${esc(s.sale_type)}${s.shop_name ? " — " + esc(s.shop_name) : ""}</p><hr>
      <table><tr><th align="left">Item</th><th>Qty</th><th align="right">Total</th></tr>
      ${(s.items || []).map(i => `<tr><td>${esc(i.product_name)}</td><td align="center">${i.qty}</td><td align="right">${money(i.line_total)}</td></tr>`).join("")}</table><hr>
      ${Number(s.discount_total) > 0 ? `<p>Discount: −${money(s.discount_total)}</p>` : ""}
      <p><b>TOTAL: ${money(s.total)}</b></p><p>Paid: ${money(s.amount_paid)}</p>
      ${code ? `<p>M-Pesa: ${esc(code)}</p>` : ""}
      ${Number(s.balance) > 0 ? `<p><b>Balance Due: ${money(s.balance)}</b></p><p>Debtor: ${esc(s.debtor_name || "")}</p>` : ""}
      <p style="text-align:center">Thank You 🙏</p></body></html>`);
    w.document.close(); w.focus(); w.print();
  }

  $("salesTableBody").addEventListener("click", e => {
    const b = e.target.closest("button[data-act]");
    if (!b) return;
    const s = sales.find(x => x.id === Number(b.dataset.id));
    if (!s) return;
    ({ pay: receivePayment, void: voidSale, print: reprint })[b.dataset.act](s);
  });

  ["searchInput"].forEach(id => $(id).addEventListener("input", render));
  ["paymentFilter", "statusFilter"].forEach(id => $(id).addEventListener("change", render));
  ["dateFrom", "dateTo"].forEach(id => $(id).addEventListener("change", load));

  window.setPeriod = function (kind) {
    const t = Inv.today();
    const d = new Date(t + "T12:00:00+03:00");
    const shift = n => kDate(new Date(d.getTime() + n * 86400000));
    if (kind === "today") { $("dateFrom").value = t; $("dateTo").value = t; }
    if (kind === "week")  { $("dateFrom").value = shift(-6); $("dateTo").value = t; }
    if (kind === "month") { $("dateFrom").value = t.slice(0, 8) + "01"; $("dateTo").value = t; }
    load();
  };

  window.exportCSV = function () {
    const rows = [["Receipt", "Date", "Customer", "Debtor", "Shop", "Sale Type", "Product", "Qty", "Unit Price", "Discount", "Line Total",
                   ...(Inv.isAdmin() ? ["Unit Cost", "Line Profit"] : []), "Receipt Total", "Paid", "Balance", "Payment", "Status"]];
    filtered().forEach(s => (items[s.id] || [{}]).forEach(i => rows.push([
      s.receipt_no, kDateTime(s.created_at), s.customer_name || "", s.debtor_name || "", s.shop_name || "", s.sale_type,
      i.product_name || "", i.qty ?? "", i.unit_price ?? "", i.discount ?? "", i.line_total ?? "",
      ...(Inv.isAdmin() ? [i.unit_cost ?? "", i.unit_cost == null ? "" : fromCents(cents(i.line_total) - Math.round(i.qty * cents(i.unit_cost))).toFixed(2)] : []),
      s.total, s.amount_paid, s.balance, s.payment_method, s.status])));
    Inv.downloadCSV(`sales_${$("dateFrom").value}_to_${$("dateTo").value}.csv`, rows);
  };

  window.downloadPDF = function () {
    html2pdf().set({
      margin: 0.4, filename: `Sales_Report_${$("dateFrom").value}_to_${$("dateTo").value}.pdf`,
      image: { type: "jpeg", quality: 0.98 }, html2canvas: { scale: 2 },
      jsPDF: { unit: "in", format: "a4", orientation: "landscape" }
    }).from(document.querySelector(".main-content")).save();
  };

  window.goBack = () => { location.href = Inv.isAdmin() ? "Stock.html" : "user_stock.html"; };

  (async () => {
    await Inv.requireAuth(["user", "admin", "super_admin"]);
    $("dateFrom").value = $("dateTo").value = Inv.today();
    await load();
    const refresh = Inv.debounce(load, 600);
    sb.channel("report-live")
      .on("postgres_changes", { event: "*", schema: "public", table: "sales" }, refresh)
      .on("postgres_changes", { event: "*", schema: "public", table: "sale_payments" }, refresh)
      .subscribe();
    document.addEventListener("inv:synced", refresh);
  })();
})();
