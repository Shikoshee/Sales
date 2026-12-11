/* Admin and user dashboards */
(function () {
  "use strict";
  const { esc, ROLE_LABEL } = Inv;
  const isAdminPage = /admin_dashboard/.test(location.pathname);

  async function changePassword(e) {
    e?.preventDefault();
    const p1 = await prompt("New password (at least 8 characters):");
    if (p1 === null) return;
    if (p1.length < 8) { await alert("❌ Password must be at least 8 characters."); return; }
    const p2 = await prompt("Type the new password again:");
    if (p2 === null) return;
    if (p1 !== p2) { await alert("❌ Passwords do not match."); return; }
    const { error } = await Inv.sb.auth.updateUser({ password: p1 });
    await alert(error ? "❌ " + Inv.errText(error) : "✅ Password changed.");
  }

  // Quick alerts for managers: low stock, expiring and expired stock at this branch.
  async function loadAlerts() {
    const box = document.getElementById("alerts");
    if (!box || !Inv.branchId) return;
    try {
      const show = list => {
        const low = list.filter(x => (Number(x.reorder_level) > 0 && Number(x.quantity) <= Number(x.reorder_level)) || Number(x.quantity) === 0);
        const soon = list.filter(x => { const d = Inv.daysUntil(x.next_expiry); return d != null && d <= 90; });
        const expired = list.filter(x => Number(x.expired_qty) > 0);
        box.innerHTML = `<a href="Stock.html" class="chip warn">${low.length} low / out of stock</a>
          <a href="Stock.html" class="chip warn">${soon.length} expiring within 90 days</a>
          <a href="Stock.html" class="chip bad">${expired.length} with expired stock</a>`;
      };
      show(await Inv.getCatalog(Inv.branchId, show));
    } catch (_) {}
  }

  (async () => {
    const p = await Inv.requireAuth(isAdminPage ? ["owner", "admin", "super_admin"] : ["user"]);
    document.querySelector(".welcome-box").innerHTML =
      `👋 Welcome, ${esc(p.full_name || p.email)} <small style="opacity:.75">(${esc(ROLE_LABEL[p.role])} · ${esc(Inv.business?.name || "")}${Inv.branchId ? " · " + esc(Inv.branchName(Inv.branchId)) : ""})</small>`;
    document.getElementById("logoutBtn").addEventListener("click", Inv.logout);
    document.querySelectorAll("[data-logout]").forEach(a => a.addEventListener("click", e => { e.preventDefault(); Inv.logout(); }));
    document.querySelectorAll("[data-change-password]").forEach(a => a.addEventListener("click", changePassword));
    if (Inv.isSuper()) document.querySelectorAll(".super-only").forEach(el => el.classList.remove("hidden"));
    if (Inv.isOwner()) document.querySelectorAll(".owner-only").forEach(el => el.classList.remove("hidden"));
    if (isAdminPage) loadAlerts();
  })();
})();
