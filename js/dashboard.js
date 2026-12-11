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

  (async () => {
    const p = await Inv.requireAuth(isAdminPage ? ["admin", "super_admin"] : ["user"]);
    document.querySelector(".welcome-box").innerHTML =
      `👋 Welcome, ${esc(p.full_name || p.email)} <small style="opacity:.75">(${esc(ROLE_LABEL[p.role])})</small>`;
    document.getElementById("logoutBtn").addEventListener("click", Inv.logout);
    document.querySelectorAll("[data-logout]").forEach(a => a.addEventListener("click", e => { e.preventDefault(); Inv.logout(); }));
    document.querySelectorAll("[data-change-password]").forEach(a => a.addEventListener("click", changePassword));
    if (Inv.isSuper()) document.querySelectorAll(".super-only").forEach(el => el.classList.remove("hidden"));
  })();
})();
