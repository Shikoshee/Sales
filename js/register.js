/* Register a new business. The person who registers becomes its owner.
 * The business waits for approval by the system administrator. */
(function () {
  "use strict";
  const { sb, esc, rpc, errText, BUSINESS_TYPES } = Inv;
  const $ = id => document.getElementById(id);
  const PENDING = "inv_pending_business";

  function show(text, ok) { $("msg").style.color = ok ? "green" : "red"; $("msg").textContent = text; }
  function bizDetails() {
    return { name: $("bizName").value.trim(), business_type: $("bizType").value, phone: $("bizPhone").value.trim(),
             address: $("bizAddress").value.trim(), kra_pin: $("bizPin").value.trim(), branch_name: $("branchName").value.trim(),
             owner_name: $("ownerName").value.trim() };
  }

  async function finish(details) {
    const b = await rpc("register_business", { p: details });
    localStorage.removeItem(PENDING);
    $("regForm").classList.add("hidden");
    show(`✅ "${b.name}" has been registered and is waiting for approval. You will be able to log in once it is approved.`, true);
    await sb.auth.signOut();
  }

  $("regForm").addEventListener("submit", async e => {
    e.preventDefault();
    const d = bizDetails();
    if (!d.name) { show("❌ Enter the business name."); return; }
    const btn = e.submitter; if (btn) btn.disabled = true;
    try {
      const { data: { session } } = await sb.auth.getSession();
      if (session) { await finish(d); return; }
      const email = $("email").value.trim().toLowerCase(), password = $("password").value;
      if (!d.owner_name) throw new Error("Enter your full name.");
      if (password.length < 8) throw new Error("Password must be at least 8 characters.");
      if (password !== $("password2").value) throw new Error("Passwords do not match.");
      const { data, error } = await sb.auth.signUp({ email, password, options: {
        data: { full_name: d.owner_name }, emailRedirectTo: location.href.replace(/[^/]*$/, "index.html") } });
      if (error) throw error;
      if (data.user && data.user.identities && data.user.identities.length === 0) throw new Error("This email is already registered. Log in instead.");
      if (data.session) { await finish(d); return; }
      localStorage.setItem(PENDING, JSON.stringify(d));
      $("regForm").classList.add("hidden");
      show("📧 Check your email and click the confirmation link. Then log in — your business registration will be completed automatically.", true);
    } catch (ex) { show("❌ " + errText(ex)); }
    finally { if (btn) btn.disabled = false; }
  });

  (async () => {
    $("bizType").innerHTML = Object.entries(BUSINESS_TYPES).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join("");
    const saved = JSON.parse(localStorage.getItem(PENDING) || "null");
    const p = await Inv.loadProfile();
    if (p) {
      if (p.business_id || p.role === "super_admin") { location.replace(Inv.homeFor(p)); return; }
      $("accountFields").classList.add("hidden");
      $("accountFields").querySelectorAll("input").forEach(i => i.required = false);
      $("intro").textContent = `Signed in as ${p.email}. Tell us about your business to finish registering.`;
      if (p.full_name) $("ownerName").value = p.full_name;
      if (saved) {
        Object.entries({ bizName: "name", bizType: "business_type", bizPhone: "phone", bizAddress: "address", bizPin: "kra_pin",
                         branchName: "branch_name", ownerName: "owner_name" }).forEach(([id, k]) => { if (saved[k]) $(id).value = saved[k]; });
        try { await finish(saved); } catch (ex) { show("❌ " + errText(ex)); }
      }
    }
  })();
})();
