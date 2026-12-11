/* Staff management for the current business.
 *  Owner       : creates managers and cashiers.
 *  Manager     : creates cashiers.
 *  Super admin : anything, including owners (in support mode).
 * Cashiers work at one branch. Passwords are kept by Supabase Auth only. */
(function () {
  "use strict";
  const { sb, esc, rpc, errText, ROLE_LABEL } = Inv;
  const $ = id => document.getElementById(id);
  let users = [];

  // A second client that does NOT keep its session, so creating an account doesn't log the manager out.
  const signupClient = window.supabase.createClient(Inv.SUPABASE_URL, Inv.SUPABASE_ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false, storageKey: "inv-signup-tmp" }
  });

  function msg(text, ok) { $("msg").style.color = ok ? "green" : "red"; $("msg").textContent = text; }
  function rolesICanGive() {
    if (Inv.isSuper()) return ["user", "admin", "owner"];
    if (Inv.profile.role === "owner") return ["user", "admin"];
    return ["user"];
  }
  function canManage(u) {
    if (u.id === Inv.profile.id || u.role === "super_admin") return false;
    if (u.role === "owner") return Inv.isSuper();
    if (u.role === "admin") return Inv.isOwner();
    return true;
  }
  const branchOptions = sel => Inv.branches.filter(b => b.active)
    .map(b => `<option value="${b.id}" ${b.id === sel ? "selected" : ""}>${esc(b.name)}</option>`).join("");

  async function load() {
    const { data, error } = await sb.from("staff_profiles").select("*").eq("business_id", Inv.business.id).order("role").order("created_at");
    if (error) { msg("❌ " + errText(error)); return; }
    users = (data || []).filter(u => u.role !== "super_admin");
    render();
  }

  function render() {
    $("userTableBody").innerHTML = users.map(u => `
      <tr class="${u.active ? "" : "inactive"}">
        <td><strong>${esc(u.full_name || "-")}</strong><br><small>${esc(u.email)}</small></td>
        <td>${esc(ROLE_LABEL[u.role] || u.role)}</td>
        <td>${u.role === "user" ? esc(Inv.branchName(u.branch_id)) : "<small>All branches</small>"}</td>
        <td>${u.active ? '<span class="badge-ok">Active</span>' : '<span class="badge-off">Inactive</span>'}</td>
        <td>${u.id === Inv.profile.id ? "<small>You</small>" : ""}
          ${canManage(u) ? `<button class="action-btn edit-btn" data-act="edit" data-id="${u.id}">Edit</button>
            <button class="action-btn edit-btn" data-act="toggle" data-id="${u.id}">${u.active ? "Deactivate" : "Activate"}</button>
            <button class="action-btn delete-btn" data-act="reset" data-id="${u.id}">Send Password Reset</button>` : ""}</td>
      </tr>`).join("") || `<tr><td colspan="5">No staff yet.</td></tr>`;
  }

  async function setUser(u, role, active, name, branch) {
    try {
      await rpc("admin_set_user", { p_user: u.id, p_role: role, p_active: active, p_full_name: name ?? null,
                                    p_branch: role === "user" ? Number(branch) || null : (branch ? Number(branch) : null) });
      await load();
    } catch (e) { await alert("❌ " + errText(e)); }
  }

  $("userTableBody").addEventListener("click", async e => {
    const b = e.target.closest("button[data-act]"); if (!b) return;
    const u = users.find(x => x.id === b.dataset.id); if (!u) return;
    if (b.dataset.act === "toggle") {
      if (u.active && !(await confirm(`Deactivate ${u.email}? They will not be able to use the system.`))) return;
      await setUser(u, u.role, !u.active, null, u.branch_id);
    } else if (b.dataset.act === "edit") {
      const v = await Inv.form(`Edit ${u.email}`, [
        { name: "name", label: "Full name", value: u.full_name || "" },
        { name: "role", label: "Role", type: "select", value: u.role, options: rolesICanGive().map(r => ({ value: r, label: ROLE_LABEL[r] })) },
        { name: "branch", label: "Branch (cashiers)", type: "select", value: u.branch_id || Inv.branchId,
          options: Inv.branches.filter(x => x.active).map(x => ({ value: x.id, label: x.name })), show: x => x.role === "user" },
      ]);
      if (v) await setUser(u, v.role, u.active, v.name, v.branch);
    } else if (b.dataset.act === "reset") {
      const redirectTo = location.href.replace(/[^/]*$/, "index.html");
      const { error } = await sb.auth.resetPasswordForEmail(u.email, { redirectTo });
      await alert(error ? "❌ " + errText(error) : `✅ A password reset link was emailed to ${u.email}.`);
    }
  });

  window.createUser = async function (event) {
    event.preventDefault();
    const name = $("fullName").value.trim(), email = $("email").value.trim().toLowerCase();
    const password = $("password").value, role = $("role").value, branch = $("branch").value;
    $("errorMsg").textContent = "";
    if (password.length < 8) { $("errorMsg").textContent = "Password must be at least 8 characters."; return false; }
    if (password !== $("confirm_password").value) { $("errorMsg").textContent = "Passwords do not match!"; return false; }
    if (role === "user" && !branch) { msg("❌ Choose the cashier's branch."); return false; }
    const btn = event.submitter; if (btn) btn.disabled = true;
    msg("Creating account…", true);
    try {
      const { data, error } = await signupClient.auth.signUp({ email, password, options: { data: { full_name: name } } });
      if (error) throw error;
      if (!data.user || (data.user.identities && data.user.identities.length === 0)) {
        throw new Error("This email is already registered with another account.");
      }
      await signupClient.auth.signOut().catch(() => {});
      await rpc("admin_set_user", { p_user: data.user.id, p_role: role, p_active: true, p_full_name: name,
                                    p_branch: role === "user" ? Number(branch) : null });
      msg(data.session ? `✅ ${email} created as ${ROLE_LABEL[role]}. They can log in now.`
                       : `✅ ${email} created as ${ROLE_LABEL[role]}. They must click the confirmation link in their email first.`, true);
      $("createUserForm").reset(); syncRole();
      await load();
    } catch (e) { msg("❌ " + errText(e)); }
    finally { if (btn) btn.disabled = false; }
    return false;
  };

  function syncRole() { $("branchGroup").classList.toggle("hidden", $("role").value !== "user"); }

  async function loadAudit() {
    const { data, error } = await sb.from("audit_log").select("*").eq("business_id", Inv.business.id).order("at", { ascending: false }).limit(300);
    if (error) { $("auditBody").innerHTML = `<tr><td colspan="4">❌ ${esc(errText(error))}</td></tr>`; return; }
    const keep = ["receipt", "total", "amount", "method", "product", "name", "qty", "unit", "from", "to", "reason", "user", "role", "active", "debtor", "batch", "expiry", "value", "status"];
    $("auditBody").innerHTML = (data || []).map(a => `
      <tr><td>${esc(Inv.kDateTime(a.at))}</td><td>${esc(a.actor_email || "system")}</td><td>${esc(a.action)}</td>
      <td><small>${esc(Object.entries(a.details || {}).filter(([k]) => keep.includes(k)).map(([k, v]) => `${k}: ${typeof v === "object" ? JSON.stringify(v) : v}`).join(" · "))}</small></td></tr>`).join("")
      || `<tr><td colspan="4">No activity yet.</td></tr>`;
  }

  (async () => {
    await Inv.requireAuth(["owner", "admin", "super_admin"]);
    Inv.live(["staff", "settings"], () => { load(); if (Inv.isOwner()) loadAudit(); });
    $("role").innerHTML = rolesICanGive().map(r => `<option value="${r}">${esc(ROLE_LABEL[r])}</option>`).join("");
    $("branch").innerHTML = branchOptions(Inv.branchId);
    $("role").addEventListener("change", syncRole); syncRole();
    if (Inv.isOwner()) {
      $("auditSection").classList.remove("hidden");
      loadAudit();
      if (location.hash === "#activity") setTimeout(() => $("auditSection").scrollIntoView(), 300);
    }
    await load();
  })();
})();
