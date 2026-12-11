/* Platform page — super admin (developer) only:
 * approve / suspend businesses, open a business for support, see the activity log. */
(function () {
  "use strict";
  const { sb, esc, money, rpc, errText, BUSINESS_TYPES } = Inv;
  const $ = id => document.getElementById(id);
  let list = [];

  async function load() {
    try { list = await rpc("platform_businesses"); } catch (e) { await alert("❌ " + errText(e)); list = []; }
    const f = $("statusFilter").value, q = $("search").value.trim().toLowerCase();
    const view = list.filter(b => (!f || b.status === f) && (!q || `${b.name} ${b.owner || ""} ${b.phone || ""}`.toLowerCase().includes(q)));
    $("counts").innerHTML = ["pending", "active", "suspended"].map(s =>
      `<span class="chip ${s === "pending" ? "warn" : s === "suspended" ? "bad" : ""}">${list.filter(b => b.status === s).length} ${s}</span>`).join("");
    $("bizBody").innerHTML = view.map(b => `
      <tr><td><b>${esc(b.name)}</b><br><small>${esc(BUSINESS_TYPES[b.business_type] || b.business_type)} · #${b.id}</small></td>
        <td><small>${esc(b.owner || "-")}<br>${esc(b.phone || "")}</small></td>
        <td><span class="status-${esc(b.status)}">${esc(b.status)}</span><br><small>since ${esc(Inv.kDate(b.created_at))}</small></td>
        <td><small>${b.branches} branches · ${b.staff} staff · ${b.products} products</small></td>
        <td>${money(b.sales_30d)}</td>
        <td class="actions">
          ${b.status !== "active" ? `<button class="btn btn-add" data-act="active" data-id="${b.id}">${b.status === "pending" ? "Approve" : "Reactivate"}</button>` : ""}
          ${b.status === "active" ? `<button class="btn btn-delete" data-act="suspended" data-id="${b.id}">Suspend</button>` : ""}
          <button class="btn btn-print-small" data-act="open" data-id="${b.id}">Open (support)</button>
        </td></tr>`).join("") || `<tr><td colspan="6">No businesses.</td></tr>`;
  }

  $("bizBody").addEventListener("click", async e => {
    const b = e.target.closest("button[data-act]"); if (!b) return;
    const biz = list.find(x => x.id === Number(b.dataset.id));
    try {
      if (b.dataset.act === "open") {
        await rpc("platform_open_business", { p_business: biz.id });
        location.href = "admin_dashboard.html";
      } else {
        if (b.dataset.act === "suspended" && !(await confirm(`Suspend "${biz.name}"? Its staff will not be able to log in.`))) return;
        await rpc("platform_set_status", { p_business: biz.id, p_status: b.dataset.act });
        await load();
      }
    } catch (ex) { await alert("❌ " + errText(ex)); }
  });
  $("statusFilter").addEventListener("change", load);
  $("search").addEventListener("input", Inv.debounce(load, 300));

  async function loadAudit() {
    const { data, error } = await sb.from("audit_log").select("*").order("at", { ascending: false }).limit(200);
    if (error) return;
    const names = Object.fromEntries(list.map(b => [b.id, b.name]));
    $("auditBody").innerHTML = (data || []).map(a => `<tr><td>${esc(Inv.kDateTime(a.at))}</td><td>${esc(names[a.business_id] || "-")}</td>
      <td>${esc(a.actor_email || "system")}</td><td>${esc(a.action)}</td></tr>`).join("");
  }

  (async () => {
    await Inv.requireAuth(["super_admin"], { platform: true });
    Inv.live(["platform", "settings", "staff"], () => { load(); loadAudit(); });
    if (Inv.business) {   // came here while inside a business → leave support mode
      await rpc("platform_open_business", { p_business: null }); location.reload(); return;
    }
    await load(); loadAudit();
  })();
})();
