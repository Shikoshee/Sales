/* Business settings and branches (owner edits; managers can view). */
(function () {
  "use strict";
  const { esc, rpc, errText, BUSINESS_TYPES } = Inv;
  const $ = id => document.getElementById(id);

  function fillBusiness() {
    const b = Inv.business;
    $("bizType").innerHTML = Object.entries(BUSINESS_TYPES).map(([k, v]) => `<option value="${k}" ${k === b.business_type ? "selected" : ""}>${esc(v)}</option>`).join("");
    $("bizName").value = b.name || ""; $("bizPhone").value = b.phone || ""; $("bizEmail").value = b.email || "";
    $("bizAddress").value = b.address || ""; $("bizPin").value = b.kra_pin || ""; $("bizFooter").value = b.receipt_footer || "";
    $("bizVat").checked = !!b.vat_registered; $("bizVatRate").value = b.standard_vat_rate ?? 16;
    $("vatRateRow").classList.toggle("hidden", !$("bizVat").checked);
    if (!Inv.isOwner()) document.querySelectorAll("#bizForm input,#bizForm select,#bizForm textarea,#bizForm button").forEach(el => el.disabled = true);
  }
  $("bizVat").addEventListener("change", () => $("vatRateRow").classList.toggle("hidden", !$("bizVat").checked));

  $("bizForm").addEventListener("submit", async e => {
    e.preventDefault();
    try {
      await rpc("save_business", { p: {
        name: $("bizName").value, business_type: $("bizType").value, phone: $("bizPhone").value, email: $("bizEmail").value,
        address: $("bizAddress").value, kra_pin: $("bizPin").value, receipt_footer: $("bizFooter").value,
        vat_registered: $("bizVat").checked, standard_vat_rate: $("bizVatRate").value } });
      await Inv.refreshContext(); fillBusiness();
      Inv.toast("✅ Saved");
    } catch (ex) { await alert("❌ " + errText(ex)); }
  });

  function renderBranches() {
    $("branchBody").innerHTML = Inv.branches.map(b => `
      <tr class="${b.active ? "" : "inactive"}"><td><b>${esc(b.name)}</b></td><td>${esc(b.location || "")}</td><td>${esc(b.phone || "")}</td>
        <td>${b.active ? '<span class="badge-ok">Open</span>' : '<span class="badge-off">Closed</span>'}</td>
        <td>${Inv.isOwner() ? `<button class="action-btn edit-btn" data-id="${b.id}">Edit</button>` : ""}</td></tr>`).join("");
  }
  async function editBranch(b) {
    const v = await Inv.form(b ? `Edit branch — ${b.name}` : "Add branch", [
      { name: "name", label: "Branch name", value: b?.name || "", required: true },
      { name: "location", label: "Location", value: b?.location || "" },
      { name: "phone", label: "Phone", value: b?.phone || "" },
      ...(b ? [{ name: "active", label: "Branch is open", type: "checkbox", value: b.active }] : []),
    ]);
    if (!v) return;
    try { await rpc("save_branch", { p: { id: b?.id || null, ...v, active: b ? v.active : true } }); await Inv.refreshContext(); renderBranches(); loadMpesa(); }
    catch (e) { await alert("❌ " + errText(e)); }
  }
  $("branchBody").addEventListener("click", e => {
    const b = e.target.closest("button[data-id]"); if (!b) return;
    editBranch(Inv.branches.find(x => x.id === Number(b.dataset.id)));
  });
  window.addBranch = () => editBranch(null);

  // ---------- M-Pesa accounts (one for all branches and/or one per branch) ----------
  let mp = { accounts: [], require_confirmed: false };
  const mpLabel = a => a.branch_id ? Inv.branchName(a.branch_id) : "All branches";
  async function loadMpesa() {
    if (!Inv.isAdmin()) { $("mpesaSection").classList.add("hidden"); return; }
    try { mp = (await rpc("get_mpesa_accounts")) || {}; } catch (e) { $("mpState").textContent = "❌ " + errText(e); return; }
    mp.accounts = Array.isArray(mp.accounts) ? mp.accounts : [];
    $("mpRequire").checked = !!mp.require_confirmed;
    $("mpBody").innerHTML = mp.accounts.map(a => `
      <tr><td><b>${esc(mpLabel(a))}</b></td>
        <td>${a.shortcode_type === "till" ? `Till ${esc(a.till_number || "-")}<br><small>store ${esc(a.shortcode || "-")}</small>` : `Paybill ${esc(a.shortcode || "-")}`}</td>
        <td>${a.environment === "production" ? "Production" : "Sandbox (test)"}</td>
        <td>${a.active ? '<span class="badge-ok">ON</span>' : '<span class="badge-off">OFF</span>'}</td>
        <td>${a.c2b_status === "registered" ? `<span class="badge-ok">ON</span><br><small>since ${esc(Inv.kDate(a.c2b_registered_at))}</small>`
             : a.c2b_status ? `<small class="bad-text">${esc(a.c2b_status)}</small>` : '<span class="badge-off">OFF</span>'}</td>
        <td class="actions">${Inv.isOwner() ? `
          <button class="action-btn edit-btn" data-mp="edit" data-id="${a.id}">Edit</button>
          <button class="action-btn edit-btn" data-mp="test" data-id="${a.id}">Test</button>
          <button class="action-btn edit-btn" data-mp="c2b" data-id="${a.id}">${a.c2b_status === "registered" ? "Re-register" : "Turn on"} direct payments</button>
          <button class="action-btn delete-btn" data-mp="del" data-id="${a.id}">Delete</button>` : ""}</td></tr>`).join("")
      || `<tr><td colspan="6">No M-Pesa account yet. ${Inv.isOwner() ? "Click “Add M-Pesa account”." : "Ask the owner to add one."}</td></tr>`;
    $("mpAdd").classList.toggle("hidden", !Inv.isOwner());
    $("mpRequire").disabled = !Inv.isOwner();
  }

  async function editAccount(a) {
    const used = new Set(mp.accounts.filter(x => x.id !== a?.id).map(x => String(x.branch_id ?? "")));
    const options = [{ value: "", label: "All branches (default)" }, ...Inv.branches.filter(b => b.active).map(b => ({ value: String(b.id), label: b.name }))]
      .filter(o => !used.has(o.value));
    if (!options.length) { await alert("Every branch already has an account. Edit an existing one."); return; }
    const v = await Inv.form(a ? `M-Pesa account — ${mpLabel(a)}` : "Add M-Pesa account", [
      { name: "branch_id", label: "Used by", type: "select", options, value: a ? String(a.branch_id ?? "") : options[0].value },
      { name: "environment", label: "Mode", type: "select", value: a?.environment || "sandbox",
        options: [{ value: "sandbox", label: "Sandbox (testing)" }, { value: "production", label: "Production (real money)" }] },
      { name: "shortcode_type", label: "Account type", type: "select", value: a?.shortcode_type || "paybill",
        options: [{ value: "paybill", label: "Paybill" }, { value: "till", label: "Till (Buy Goods)" }] },
      { name: "shortcode", label: "Paybill number / Store (head-office) number for a Till", value: a?.shortcode || "", required: true },
      { name: "till_number", label: "Till number", value: a?.till_number || "", show: x => x.shortcode_type === "till", required: true },
      { name: "account_reference", label: "Account reference (max 12 letters)", value: a?.account_reference || "" },
      { name: "consumer_key", label: "Consumer key", placeholder: a?.consumer_key_set ? `saved (${a.consumer_key_hint}) — leave blank to keep` : "", required: !a?.consumer_key_set },
      { name: "consumer_secret", label: "Consumer secret", type: "password", placeholder: a?.consumer_secret_set ? "saved — leave blank to keep" : "", required: !a?.consumer_secret_set },
      { name: "passkey", label: "Passkey", type: "password", placeholder: a?.passkey_set ? "saved — leave blank to keep" : "", required: !a?.passkey_set },
      { name: "active", label: "Payment prompts are ON for this account", type: "checkbox", value: a ? a.active : true },
    ], { wide: true, submit: "Save Account",
         validate: x => (!/^\d{5,8}$/.test(x.shortcode) ? "The shortcode must be 5 to 8 digits."
                        : x.shortcode_type === "till" && !/^\d{5,8}$/.test(x.till_number) ? "The till number must be 5 to 8 digits." : null) });
    if (!v) return;
    try { mp = await rpc("save_mpesa_account", { p: { ...v, id: a?.id || null } }); await loadMpesa();
          $("mpState").textContent = "✅ Saved. Click “Test”, then “Turn on direct payments”."; }
    catch (e) { await alert("❌ " + errText(e)); }
  }

  $("mpAdd").addEventListener("click", () => editAccount(null));
  $("mpBody").addEventListener("click", async e => {
    const b = e.target.closest("button[data-mp]"); if (!b) return;
    const a = mp.accounts.find(x => x.id === b.dataset.id); if (!a) return;
    if (b.dataset.mp === "edit") return editAccount(a);
    if (b.dataset.mp === "del") {
      if (!(await confirm(`Delete the M-Pesa account used by ${mpLabel(a)}?`))) return;
      try { mp = await rpc("delete_mpesa_account", { p_id: a.id }); await loadMpesa(); } catch (ex) { await alert("❌ " + errText(ex)); }
      return;
    }
    $("mpState").textContent = "Contacting Safaricom…";
    try {
      const r = await Inv.mpesaCall({ action: b.dataset.mp === "test" ? "test" : "register_c2b", account_id: a.id });
      $("mpState").textContent = "✅ " + r.message;
    } catch (ex) { $("mpState").textContent = "❌ " + errText(ex); }
    loadMpesa();
  });
  $("mpRequire").addEventListener("change", async e => {
    try { await rpc("set_mpesa_require_confirmed", { p_on: e.target.checked }); $("mpState").textContent = "✅ Saved."; }
    catch (ex) { e.target.checked = !e.target.checked; await alert("❌ " + errText(ex)); }
  });

  (async () => {
    await Inv.requireAuth(["owner", "admin", "super_admin"]);
    fillBusiness(); renderBranches(); loadMpesa();
    // changes made here or by someone else show at once (the form is left alone while you are typing in it)
    Inv.live(["settings"], () => {
      if (!$("bizForm").contains(document.activeElement)) fillBusiness();
      renderBranches(); loadMpesa();
    });
    $("addBranchBtn").classList.toggle("hidden", !Inv.isOwner());
    $("statusNote").textContent = `Status: ${Inv.business.status} · Business ID ${Inv.business.id}`;
  })();
})();
