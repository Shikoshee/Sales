/* Sales report.
 *  Total Sales     = value of receipts made in the period (voided excluded)
 *  Cash Collected  = money received in the period, by payment date (incl. debt repayments)
 *  Outstanding     = everything still owed today, all dates
 *  VAT             = VAT included in the period's sales (VAT-registered businesses)
 *  Gross Profit    = sales − real cost of the batches sold   [managers]
 * Days are Kenya calendar days. Managers can choose a branch or all branches. */
(function () {
  "use strict";
  const { sb, esc, money, qty, cents, fromCents, kDate, kDateTime, rpc, errText } = Inv;
  const $ = id => document.getElementById(id);
  let sales = [], items = {}, payments = [], outstanding = 0;

  async function fetchAll(query) {
    const out = []; let from = 0;
    for (;;) {
      const { data, error } = await query().range(from, from + 999);
      if (error) throw error;
      out.push(...data);
      if (data.length < 1000) return out;
      from += 1000;
    }
  }
  const branchFilter = () => $("branchFilter").value;   // "" = all branches

  async function load() {
    const from = $("dateFrom").value, to = $("dateTo").value || from;
    if (!from) return;
    if (to < from) { await alert("The 'To' date is before the 'From' date."); return; }
    const start = Inv.dayStart(from), end = Inv.dayEnd(to), br = branchFilter();
    $("periodLabel").textContent = (from === to ? from : `${from} → ${to}`) + (br ? ` · ${Inv.branchName(br)}` : Inv.branches.length > 1 ? " · All branches" : "");
    try {
      // the three lists are fetched at the same time
      const [salesList, paysList, debts] = await Promise.all([
        fetchAll(() => { let q = sb.from("sales").select("*").gte("created_at", start).lt("created_at", end);
          if (br) q = q.eq("branch_id", br); return q.order("created_at", { ascending: false }); }),
        fetchAll(() => { let q = sb.from("sale_payments").select("amount, method, paid_at, sale_id, mpesa_confirmed, sales!inner(voided, receipt_no, branch_id)")
          .gte("paid_at", start).lt("paid_at", end).eq("sales.voided", false); if (br) q = q.eq("sales.branch_id", br); return q; }),
        fetchAll(() => { let q = sb.from("sales").select("balance").gt("balance", 0).eq("voided", false);
          if (br) q = q.eq("branch_id", br); return q; }),
      ]);
      sales = salesList; payments = paysList;
      items = {};
      const ids = sales.map(s => s.id);
      const chunks = [];
      for (let i = 0; i < ids.length; i += 200) chunks.push(ids.slice(i, i + 200));
      const parts = await Promise.all(chunks.map(c => sb.from("sale_items_view").select("*").in("sale_id", c)));
      parts.forEach(({ data, error }) => { if (error) throw error; data.forEach(it => (items[it.sale_id] ||= []).push(it)); });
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
      const hay = `${s.receipt_no} ${s.customer_name || ""} ${s.debtor_name || ""} ${s.shop_name || ""} ${s.prescription_ref || ""} ${names}`.toLowerCase();
      return (!q || hay.includes(q)) && (!pay || s.payment_method === pay) && (!st || s.status === st);
    });
  }
  const lineProfit = i => i.cost_total == null ? null : cents(i.line_total) - cents(i.cost_total);

  function render() {
    const list = filtered();
    const live = list.filter(s => !s.voided);
    const filtering = $("searchInput").value || $("paymentFilter").value || $("statusFilter").value;
    const ids = new Set(live.map(s => s.id));
    const pays = filtering ? payments.filter(p => ids.has(p.sale_id)) : payments;

    const totalSales = live.reduce((a, s) => a + cents(s.total), 0);
    const collected = pays.reduce((a, p) => a + cents(p.amount), 0);
    const vat = live.reduce((a, s) => a + cents(s.vat_total), 0);
    let profit = 0, known = true;
    live.forEach(s => (items[s.id] || []).forEach(i => { const p = lineProfit(i); if (p == null) known = false; else profit += p; }));

    $("totalSales").textContent = money(fromCents(totalSales));
    $("totalPaid").textContent = money(fromCents(collected));
    $("totalDebt").textContent = money(fromCents(outstanding));
    $("totalTransactions").textContent = live.length;
    $("vatCard").classList.toggle("hidden", !Inv.business?.vat_registered);
    $("totalVat").textContent = money(fromCents(vat));
    if (Inv.isAdmin()) {
      $("profitCard").classList.remove("hidden");
      $("totalProfit").textContent = money(fromCents(profit)) + (known ? "" : " *");
      $("totalProfit").title = totalSales ? `Margin ${(profit / totalSales * 100).toFixed(1)}%` : "";
    }
    const byMethod = {};
    pays.forEach(p => byMethod[p.method] = (byMethod[p.method] || 0) + cents(p.amount));
    const mp = pays.filter(p => p.method === "Mpesa"), mpOk = mp.filter(p => p.mpesa_confirmed);
    $("methodBreakdown").innerHTML = Object.keys(byMethod).sort().map(m => `<span class="chip">${esc(m)}: ${money(fromCents(byMethod[m]))}</span>`).join("") +
      (mp.length ? ` <span class="chip ok">M-Pesa confirmed by Safaricom: ${mpOk.length}</span>` +
        (mp.length > mpOk.length ? ` <span class="chip warn" title="Codes typed by hand — check them against your M-Pesa statement">M-Pesa typed by hand: ${mp.length - mpOk.length} (${money(fromCents(mp.filter(p => !p.mpesa_confirmed).reduce((a, p) => a + cents(p.amount), 0)))})</span>` : "") : "");

    renderDaily(live, pays);
    renderTop(live);
    renderTable(list);
  }

  function renderDaily(live, pays) {
    const daily = {};
    const day = d => (daily[d] ||= { sales: 0, collected: 0, unpaid: 0, profit: 0, vat: 0, count: 0 });
    live.forEach(s => {
      const d = day(kDate(s.created_at));
      d.sales += cents(s.total); d.unpaid += cents(s.balance); d.vat += cents(s.vat_total); d.count++;
      (items[s.id] || []).forEach(i => { const p = lineProfit(i); if (p != null) d.profit += p; });
    });
    pays.forEach(p => { day(kDate(p.paid_at)).collected += cents(p.amount); });
    const days = Object.keys(daily).sort().reverse();
    const card = d => `
      <div class="daily-card">
        <strong>${esc(d)}${d === Inv.today() ? " (Today)" : ""}</strong>
        <p>Sales: ${money(fromCents(daily[d].sales))} (${daily[d].count} receipts)</p>
        <p>Collected: ${money(fromCents(daily[d].collected))}</p>
        <p>Unpaid from that day: ${money(fromCents(daily[d].unpaid))}</p>
        ${Inv.business?.vat_registered ? `<p>VAT: ${money(fromCents(daily[d].vat))}</p>` : ""}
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

  function renderTop(live) {
    const top = {};
    live.forEach(s => (items[s.id] || []).forEach(i => {
      const t = (top[i.product_name] ||= { qty: 0, sales: 0, profit: 0, unit: "" });
      t.qty += Number(i.base_qty ?? i.qty); t.sales += cents(i.line_total);
      const p = lineProfit(i); if (p != null) t.profit += p;
    }));
    const rows = Object.entries(top).sort((a, b) => b[1].sales - a[1].sales).slice(0, 10);
    $("topProducts").innerHTML = rows.length ? `<table class="audit-table"><thead><tr><th>Product</th><th>Qty (base units)</th><th>Sales</th>
      ${Inv.isAdmin() ? "<th>Profit</th>" : ""}</tr></thead><tbody>${rows.map(([n, t]) => `<tr><td>${esc(n)}</td><td>${esc(qty(t.qty))}</td>
      <td>${money(fromCents(t.sales))}</td>${Inv.isAdmin() ? `<td>${money(fromCents(t.profit))}</td>` : ""}</tr>`).join("")}</tbody></table>` : "";
  }

  function renderTable(list) {
    const tbody = $("salesTableBody");
    const multi = Inv.branches.length > 1 && !branchFilter();
    if (!list.length) { tbody.innerHTML = `<tr><td colspan="11" class="no-data">No sales found.</td></tr>`; return; }
    tbody.innerHTML = list.map(s => {
      const its = items[s.id] || [];
      const cls = { PAID: "status-paid", VOID: "status-void" }[s.status] || "status-unpaid";
      return `
      <tr class="${s.voided ? "voided" : ""}">
        <td>${esc(s.receipt_no)}${multi ? `<br><small>${esc(Inv.branchName(s.branch_id))}</small>` : ""}</td>
        <td>${its.map(i => `${esc(i.product_name)} ×${esc(qty(i.qty))} ${esc(i.unit_name || "")}`).join("<br>")}</td>
        <td>${esc(s.debtor_name || s.customer_name || "N/A")}${s.shop_name ? `<br><small>${esc(s.shop_name)}</small>` : ""}${s.prescription_ref ? `<br><small>Rx ${esc(s.prescription_ref)}</small>` : ""}</td>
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
    const v = await Inv.form(`Void receipt ${s.receipt_no}`, [
      { name: "info", type: "info", html: `${esc(money(s.total))} — the exact batches sold go back into stock and the sale drops out of all totals.` },
      { name: "reason", label: "Reason", required: true }], { submit: "Void Sale" });
    if (!v) return;
    try { await rpc("void_sale", { p_sale: s.id, p_reason: v.reason }); await load(); }
    catch (e) { await alert("❌ " + errText(e)); }
  }
  async function reprint(s) {
    try { Inv.printReceipt(await rpc("sale_json", { p_sale: s.id }), { copy: true }); }
    catch (e) { await alert("❌ " + errText(e)); }
  }

  $("salesTableBody").addEventListener("click", e => {
    const b = e.target.closest("button[data-act]"); if (!b) return;
    const s = sales.find(x => x.id === Number(b.dataset.id)); if (!s) return;
    ({ pay: receivePayment, void: voidSale, print: reprint })[b.dataset.act](s);
  });
  $("searchInput").addEventListener("input", render);
  ["paymentFilter", "statusFilter"].forEach(id => $(id).addEventListener("change", render));
  ["dateFrom", "dateTo", "branchFilter"].forEach(id => $(id).addEventListener("change", load));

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
    const adm = Inv.isAdmin();
    const rows = [["Receipt", "Branch", "Date", "Customer", "Debtor", "Shop", "Sale Type", "Prescription", "Product", "Unit", "Qty", "Unit Price",
                   "Discount", "Line Total", "VAT rate", "VAT", ...(adm ? ["Cost", "Line Profit"] : []), "Receipt Total", "Paid", "Balance", "Payment", "Status"]];
    filtered().forEach(s => (items[s.id] || [{}]).forEach(i => rows.push([
      s.receipt_no, Inv.branchName(s.branch_id), kDateTime(s.created_at), s.customer_name || "", s.debtor_name || "", s.shop_name || "", s.sale_type,
      s.prescription_ref || "", i.product_name || "", i.unit_name || "", i.qty ?? "", i.unit_price ?? "", i.discount ?? "", i.line_total ?? "",
      i.vat_rate ?? "", i.vat_amount ?? "",
      ...(adm ? [i.cost_total ?? "", lineProfit(i) == null ? "" : fromCents(lineProfit(i)).toFixed(2)] : []),
      s.total, s.amount_paid, s.balance, s.payment_method, s.status])));
    Inv.downloadCSV(`sales_${$("dateFrom").value}_to_${$("dateTo").value}.csv`, rows);
  };
  window.downloadPDF = async function () {
    if (!window.html2pdf) {           // loaded only when needed (it is large)
      await new Promise((ok, fail) => { const sc = document.createElement("script");
        sc.src = "https://cdnjs.cloudflare.com/ajax/libs/html2pdf.js/0.10.1/html2pdf.bundle.min.js"; sc.onload = ok; sc.onerror = fail; document.head.appendChild(sc); })
        .catch(() => alert("Could not load the PDF tool — check the internet connection."));
      if (!window.html2pdf) return;
    }
    html2pdf().set({ margin: 0.4, filename: `Sales_Report_${$("dateFrom").value}_to_${$("dateTo").value}.pdf`,
      image: { type: "jpeg", quality: 0.98 }, html2canvas: { scale: 2 }, jsPDF: { unit: "in", format: "a4", orientation: "landscape" }
    }).from(document.querySelector(".main-content")).save();
  };
  window.goBack = () => { location.href = Inv.isAdmin() ? "Stock.html" : "user_stock.html"; };

  (async () => {
    await Inv.requireAuth(["user", "owner", "admin", "super_admin"]);
    const sel = $("branchFilter");
    if (Inv.isAdmin() && Inv.branches.length > 1) {
      sel.innerHTML = `<option value="">All branches</option>` + Inv.branches.map(b => `<option value="${b.id}">${esc(b.name)}${b.active ? "" : " (closed)"}</option>`).join("");
    } else {
      sel.innerHTML = `<option value="${Inv.branchId || ""}">${esc(Inv.branchName(Inv.branchId))}</option>`;
      sel.closest("label").classList.add("hidden");
    }
    $("dateFrom").value = $("dateTo").value = Inv.today();
    await load();
    const refresh = Inv.debounce(load, 800);
    sb.channel("report-live")
      .on("postgres_changes", { event: "*", schema: "public", table: "sales" }, refresh)
      .on("postgres_changes", { event: "*", schema: "public", table: "sale_payments" }, refresh)
      .subscribe();
    document.addEventListener("inv:synced", refresh);
  })();
})();
