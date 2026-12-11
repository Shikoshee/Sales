/* Dashboards: today's figures for the branch, stock alerts (managers) and shortcuts. */
(function () {
  "use strict";
  const { sb, esc, money, cents, fromCents, ROLE_LABEL } = Inv;
  const $ = id => document.getElementById(id);
  const isAdminPage = /admin_dashboard/.test(location.pathname);

  async function changePassword(e) {
    e?.preventDefault();
    const v = await Inv.form("Change my password", [
      { name: "p1", label: "New password", type: "password", required: true, placeholder: "At least 8 characters" },
      { name: "p2", label: "Repeat new password", type: "password", required: true },
    ], { submit: "Change password", validate: x => x.p1.length < 8 ? "Use at least 8 characters." : x.p1 !== x.p2 ? "The two passwords are different." : null });
    if (!v) return;
    const { error } = await Inv.sb.auth.updateUser({ password: v.p1 });
    await alert(error ? "❌ " + Inv.errText(error) : "✅ Password changed.");
  }

  // Today's sales and money collected at the current branch (Kenya time).
  async function loadToday() {
    if (!Inv.branchId) return;
    const t = Inv.today(), start = Inv.dayStart(t), end = Inv.dayEnd(t);
    try {
      const [s, p, d] = await Promise.all([
        sb.from("sales").select("total").eq("branch_id", Inv.branchId).eq("voided", false).gte("created_at", start).lt("created_at", end),
        sb.from("sale_payments").select("amount, sales!inner(voided, branch_id)").eq("sales.branch_id", Inv.branchId).eq("sales.voided", false)
          .gte("paid_at", start).lt("paid_at", end),
        isAdminPage ? sb.from("sales").select("balance").eq("branch_id", Inv.branchId).eq("voided", false).gt("balance", 0) : Promise.resolve({ data: null }),
      ]);
      if (s.data) { $("tSales").textContent = money(fromCents(s.data.reduce((a, r) => a + cents(r.total), 0))); $("tCount").textContent = s.data.length; }
      if (p.data) $("tCollected").textContent = money(fromCents(p.data.reduce((a, r) => a + cents(r.amount), 0)));
      if (d.data && $("tDebt")) $("tDebt").textContent = money(fromCents(d.data.reduce((a, r) => a + cents(r.balance), 0)));
    } catch (_) { /* offline: leave the dashes */ }
  }

  // Stock that needs attention at this branch.
  async function loadAlerts() {
    const box = $("alerts");
    if (!box || !Inv.branchId) return;
    try {
      const show = list => {
        const low = list.filter(x => (Number(x.reorder_level) > 0 && Number(x.quantity) <= Number(x.reorder_level)) || Number(x.quantity) === 0);
        const soon = list.filter(x => { const d = Inv.daysUntil(x.next_expiry); return d != null && d <= 90; });
        const expired = list.filter(x => Number(x.expired_qty) > 0);
        box.innerHTML = !list.length ? `<a href="Stock.html" class="chip">No products yet. Add them in Stock.</a>` :
          `<a href="Stock.html" class="chip ${low.length ? "warn" : "ok"}">${low.length ? `${low.length} low or out of stock` : "Stock levels fine"}</a>
           ${soon.length ? `<a href="Stock.html" class="chip warn">${soon.length} expiring within 90 days</a>` : ""}
           ${expired.length ? `<a href="Stock.html" class="chip bad">${expired.length} with expired stock to write off</a>` : ""}`;
      };
      show(await Inv.getCatalog(Inv.branchId, show));
    } catch (_) {}
  }

  (async () => {
    const p = await Inv.requireAuth(isAdminPage ? ["owner", "admin", "super_admin"] : ["user"]);
    Inv.live(["sales", "stock"], () => { loadToday(); if (isAdminPage) loadAlerts(); });
    const first = (p.full_name || p.email || "").split(/\s+/)[0];
    const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: Inv.TZ, hour: "numeric", hour12: false }).format(new Date()));
    document.querySelector(".welcome-box").textContent = `${hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening"}, ${first}`;
    $("dashSub").innerHTML = `${esc(ROLE_LABEL[p.role])} at ${esc(Inv.business?.name || "")}${Inv.branchId ? ` <span class="branch-tag">${esc(Inv.branchName(Inv.branchId))}</span>` : ""}`;
    $("logoutBtn")?.addEventListener("click", Inv.logout);
    document.querySelectorAll("[data-logout]").forEach(a => a.addEventListener("click", e => { e.preventDefault(); Inv.logout(); }));
    document.querySelectorAll("[data-change-password]").forEach(a => a.addEventListener("click", changePassword));
    if (Inv.isSuper()) document.querySelectorAll(".super-only").forEach(el => el.classList.remove("hidden"));
    if (Inv.isOwner()) document.querySelectorAll(".owner-only").forEach(el => el.classList.remove("hidden"));
    loadToday();
    if (isAdminPage) loadAlerts();
  })();
})();
