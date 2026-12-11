/* User management.
 *  Admin       : create / activate / deactivate cashiers (role "user").
 *  Super admin : also creates and manages admins, and sees the activity log.
 *  Nobody can change the super admin from the app (only with SQL).
 * Accounts live in Supabase Auth: passwords are hashed by Supabase and
 * never stored or shown by Inventra. */
(function () {
  "use strict";
  const { sb, esc, rpc, errText, ROLE_LABEL } = Inv;
  const $ = id => document.getElementById(id);
  let users = [];

  // A second client that does NOT save its session, so creating an
  // account doesn't log the admin out.
  const signupClient = window.supabase.createClient(Inv.SUPABASE_URL, Inv.SUPABASE_ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false, storageKey: "inv-signup-tmp" }
  });

  function msg(text, ok) { $("msg").style.color = ok ? "green" : "red"; $("msg").textContent = text; }

  async function load() {
    const { data, error } = await sb.from("staff_profiles").select("*").order("role").order("created_at");
    if (error) { msg("❌ " + errText(error)); return; }
    users = data || [];
    render();
  }

  function canManage(u) {
    if (u.id === Inv.profile.id || u.role === "super_admin") return false;
    if (u.role === "admin") return Inv.isSuper();
    return true;
  }

  function render() {
    const tb = $("userTableBody");
    tb.innerHTML = users.map(u => `
      <tr class="${u.active ? "" : "inactive"}">
        <td><strong>${esc(u.full_name || "-")}</strong><br><small>${esc(u.email)}</small></td>
        <td>${esc(ROLE_LABEL[u.role] || u.role)}${u.role === "super_admin" ? " 🛡" : ""}</td>
        <td>${u.active ? '<span class="badge-ok">Active</span>' : '<span class="badge-off">Inactive</span>'}</td>
        <td>
          ${u.id === Inv.profile.id ? "<small>You</small>" : ""}
          ${u.role === "super_admin" && u.id !== Inv.profile.id ? "<small>System developer (protected)</small>" : ""}
          ${canManage(u) ? `
            <button class="action-btn edit-btn" data-act="toggle" data-id="${u.id}">${u.active ? "Deactivate" : "Activate"}</button>
            ${Inv.isSuper() ? `<button class="action-btn edit-btn" data-act="role" data-id="${u.id}">Make ${u.role === "admin" ? "User" : "Admin"}</button>` : ""}
            <button class="action-btn edit-btn" data-act="rename" data-id="${u.id}">Rename</button>
            <button class="action-btn delete-btn" data-act="reset" data-id="${u.id}">Send Password Reset</button>` : ""}
        </td>
      </tr>`).join("") || `<tr><td colspan="4">No users.</td></tr>`;
  }

  async function setUser(u, role, active, name) {
    try {
      await rpc("admin_set_user", { p_user: u.id, p_role: role, p_active: active, p_full_name: name ?? null });
      await load();
    } catch (e) { await alert("❌ " + errText(e)); }
  }

  $("userTableBody").addEventListener("click", async e => {
    const b = e.target.closest("button[data-act]");
    if (!b) return;
    const u = users.find(x => x.id === b.dataset.id);
    if (!u) return;
    if (b.dataset.act === "toggle") {
      if (u.active && !(await confirm(`Deactivate ${u.email}? They will not be able to use the system.`))) return;
      await setUser(u, u.role, !u.active);
    } else if (b.dataset.act === "role") {
      const to = u.role === "admin" ? "user" : "admin";
      if (!(await confirm(`Change ${u.email} to ${ROLE_LABEL[to]}?`))) return;
      await setUser(u, to, u.active);
    } else if (b.dataset.act === "rename") {
      const name = await prompt("Full name:", u.full_name || "");
      if (name) await setUser(u, u.role, u.active, name);
    } else if (b.dataset.act === "reset") {
      const redirectTo = location.href.replace(/[^/]*$/, "index.html");
      const { error } = await sb.auth.resetPasswordForEmail(u.email, { redirectTo });
      await alert(error ? "❌ " + errText(error) : `✅ A password reset link was emailed to ${u.email}.`);
    }
  });

  window.createUser = async function (event) {
    event.preventDefault();
    const name = $("fullName").value.trim();
    const email = $("email").value.trim().toLowerCase();
    const password = $("password").value;
    const role = $("role").value;
    $("errorMsg").textContent = "";
    if (password.length < 8) { $("errorMsg").textContent = "Password must be at least 8 characters."; return false; }
    if (password !== $("confirm_password").value) { $("errorMsg").textContent = "Passwords do not match!"; return false; }
    if (role === "admin" && !Inv.isSuper()) { msg("❌ Only the super admin can create admins."); return false; }

    const btn = event.submitter; if (btn) btn.disabled = true;
    msg("Creating account…", true);
    try {
      const { data, error } = await signupClient.auth.signUp({ email, password, options: { data: { full_name: name } } });
      if (error) throw error;
      if (!data.user || (data.user.identities && data.user.identities.length === 0)) {
        throw new Error("This email is already registered. Find it in the list below and activate it instead.");
      }
      await signupClient.auth.signOut().catch(() => {});
      await rpc("admin_set_user", { p_user: data.user.id, p_role: role, p_active: true, p_full_name: name });
      msg(data.session
        ? `✅ ${email} created as ${ROLE_LABEL[role]}. They can log in now.`
        : `✅ ${email} created as ${ROLE_LABEL[role]}. They must click the confirmation link sent to their email before logging in.`, true);
      $("createUserForm").reset();
      await load();
    } catch (e) {
      msg("❌ " + errText(e));
    } finally { if (btn) btn.disabled = false; }
    return false;
  };

  async function loadAudit() {
    const { data, error } = await sb.from("audit_log").select("*").order("at", { ascending: false }).limit(300);
    if (error) { $("auditBody").innerHTML = `<tr><td colspan="4">❌ ${esc(errText(error))}</td></tr>`; return; }
    $("auditBody").innerHTML = (data || []).map(a => `
      <tr><td>${esc(Inv.kDateTime(a.at))}</td><td>${esc(a.actor_email || "system")}</td><td>${esc(a.action)}</td>
      <td><small>${esc(summary(a.details))}</small></td></tr>`).join("") || `<tr><td colspan="4">No activity yet.</td></tr>`;
  }
  function summary(d) {
    if (!d) return "";
    const keep = ["receipt", "total", "amount", "method", "product", "name", "qty", "from", "to", "reason", "user", "role", "active", "debtor"];
    return Object.entries(d).filter(([k]) => keep.includes(k)).map(([k, v]) => `${k}: ${typeof v === "object" ? JSON.stringify(v) : v}`).join(" · ");
  }

  (async () => {
    await Inv.requireAuth(["admin", "super_admin"]);
    if (Inv.isSuper()) {
      $("role").insertAdjacentHTML("beforeend", `<option value="admin">Admin</option>`);
      $("auditSection").classList.remove("hidden");
      loadAudit();
      if (location.hash === "#activity") setTimeout(() => $("auditSection").scrollIntoView(), 300);
    }
    await load();
  })();
})();
