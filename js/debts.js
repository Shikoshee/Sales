/* Debts, grouped by debtor. A payment from a debtor clears their oldest
 * receipts first (done in the database, in one transaction). */
(function () {
  "use strict";
  const { sb, esc, money, cents, fromCents, kDate, kDateTime, rpc, errText } = Inv;
  const $ = id => document.getElementById(id);
  let open = [];          // unpaid / part-paid receipts
  let repaid = 0;         // debt repayments received (payments after the sale itself)
  const expanded = new Set();

  async function load() {
    try {
      const { data, error } = await sb.from("sales")
        .select("id, receipt_no, branch_id, debtor_name, debtor_phone, customer_name, total, amount_paid, balance, created_at, client_id")
        .gt("balance", 0).eq("voided", false).order("created_at");
      if (error) throw error;
      open = data || [];

      // Repayments = payments that were not made at the moment of the sale.
      const { data: pays, error: e2 } = await sb.from("sale_payments")
        .select("amount, batch_id, sales!inner(client_id, voided)").eq("sales.voided", false).not("batch_id", "is", null);
      if (e2) throw e2;
      repaid = (pays || []).filter(p => p.batch_id !== p.sales.client_id).reduce((a, p) => a + cents(p.amount), 0);
      render();
    } catch (e) {
      $("debtContainer").innerHTML = `<div class="empty-state">${Inv.isNetworkError(e) ? "📶 You are offline. Debts need an internet connection." : "❌ " + esc(errText(e))}</div>`;
    }
  }

  function groups() {
    const g = {};
    open.forEach(s => {
      const named = !!(s.debtor_name || "").trim();
      const name = named ? s.debtor_name.trim() : `${(s.customer_name || "Unknown").trim()} (no debtor name)`;
      const key = named ? name.toLowerCase() : "#" + s.id;   // receipts without a debtor name are paid one by one
      (g[key] ||= { key, name, phone: "", receipts: [], owed: 0, noName: !named });
      g[key].receipts.push(s);
      g[key].owed += cents(s.balance);
      if (s.debtor_phone) g[key].phone = s.debtor_phone;
    });
    return Object.values(g).sort((a, b) => b.owed - a.owed);
  }

  function render() {
    const q = ($("searchDebtor").value || "").trim().toLowerCase();
    const all = groups();
    const list = all.filter(g => g.key.includes(q) || g.phone.includes(q));

    $("totalDebt").textContent = money(fromCents(all.reduce((a, g) => a + g.owed, 0)));
    $("totalCleared").textContent = money(fromCents(repaid));
    $("totalDebtors").textContent = all.length;

    if (!list.length) { $("debtContainer").innerHTML = `<div class="empty-state">📭 No outstanding debts.</div>`; return; }
    $("debtContainer").innerHTML = `
      <table>
        <thead><tr><th>Debtor</th><th>Phone</th><th>Receipts</th><th>Oldest Debt</th><th>Total Owed</th><th>Action</th></tr></thead>
        <tbody>${list.map(g => {
          const oldest = g.receipts[0].created_at;
          const days = Math.floor((Date.now() - new Date(oldest)) / 86400000);
          return `
          <tr class="debtor-row">
            <td><strong>${esc(g.name)}</strong></td>
            <td>${esc(g.phone || "-")}</td>
            <td><button class="btn-link" data-act="toggle" data-key="${esc(g.key)}">${g.receipts.length} ${expanded.has(g.key) ? "▲" : "▼"}</button></td>
            <td>${esc(kDate(oldest))}<br><small>${days} day${days === 1 ? "" : "s"} ago</small></td>
            <td class="danger-text"><strong>${money(fromCents(g.owed))}</strong></td>
            <td><button class="btn-pay" data-act="payDebtor" data-key="${esc(g.key)}">Receive Payment</button></td>
          </tr>
          ${expanded.has(g.key) ? g.receipts.map(s => `
          <tr class="receipt-row">
            <td colspan="2">↳ ${esc(s.receipt_no)}${Inv.branches.length > 1 ? ` <small>· ${esc(Inv.branchName(s.branch_id))}</small>` : ""}</td>
            <td>${esc(kDateTime(s.created_at))}</td>
            <td>Total ${money(s.total)}<br><small>Paid ${money(s.amount_paid)}</small></td>
            <td class="danger-text">${money(s.balance)}</td>
            <td><button class="btn-pay small" data-act="payReceipt" data-id="${s.id}">Pay this receipt</button></td>
          </tr>`).join("") : ""}`;
        }).join("")}</tbody>
      </table>`;
  }

  async function payDebtor(g) {
    if (g.noName) return payReceipt(g.receipts[0]);
    const p = await Inv.askPayment(g.owed, `${g.name} owes ${money(fromCents(g.owed))} on ${g.receipts.length} receipt(s).\nThe oldest receipts are cleared first.`);
    if (!p) return;
    try {
      const r = await rpc("record_debtor_payment", { p_debtor: g.name, p_amount: p.amount, p_method: p.method, p_reference: p.ref, p_batch: Inv.uuid() });
      const lines = (r.allocations || []).map(a => `${a.receipt_no}: ${money(a.amount)}`).join("\n");
      await alert(`✅ Payment of ${money(p.amount)} recorded.\n\n${lines}\n\nStill owed: ${money(r.remaining_debt)}`);
      await load();
    } catch (e) { await alert("❌ " + errText(e)); }
  }

  async function payReceipt(s) {
    const p = await Inv.askPayment(cents(s.balance), `Receipt ${s.receipt_no}`);
    if (!p) return;
    try {
      const r = await rpc("record_payment", { p_sale: s.id, p_amount: p.amount, p_method: p.method, p_reference: p.ref, p_batch: Inv.uuid() });
      await alert(Number(r.balance) > 0 ? `✅ Payment recorded.\nRemaining on this receipt: ${money(r.balance)}` : "✅ Receipt fully paid!");
      await load();
    } catch (e) { await alert("❌ " + errText(e)); }
  }

  $("debtContainer").addEventListener("click", e => {
    const b = e.target.closest("button[data-act]");
    if (!b) return;
    if (b.dataset.act === "toggle") {
      expanded.has(b.dataset.key) ? expanded.delete(b.dataset.key) : expanded.add(b.dataset.key);
      render();
    } else if (b.dataset.act === "payDebtor") {
      const g = groups().find(x => x.key === b.dataset.key); if (g) payDebtor(g);
    } else if (b.dataset.act === "payReceipt") {
      const s = open.find(x => x.id === Number(b.dataset.id)); if (s) payReceipt(s);
    }
  });
  window.renderDebts = render;

  window.exportDebts = function () {
    const rows = [["Debtor", "Phone", "Receipt", "Branch", "Date", "Total", "Paid", "Balance"]];
    groups().forEach(g => g.receipts.forEach(s => rows.push([g.name, g.phone, s.receipt_no, Inv.branchName(s.branch_id), kDateTime(s.created_at), s.total, s.amount_paid, s.balance])));
    Inv.downloadCSV(`debts_${Inv.today()}.csv`, rows);
  };

  (async () => {
    await Inv.requireAuth(["user", "owner", "admin", "super_admin"]);
    $("backBtn").href = Inv.isAdmin() ? "Stock.html" : "user_stock.html";
    await load();
    const refresh = Inv.debounce(load, 600);
    sb.channel("debts-live")
      .on("postgres_changes", { event: "*", schema: "public", table: "sales" }, refresh)
      .on("postgres_changes", { event: "*", schema: "public", table: "sale_payments" }, refresh)
      .subscribe();
    document.addEventListener("inv:synced", refresh);
  })();
})();
