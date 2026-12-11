/* Stock page (managers) for the selected branch.
 * Every quantity change is recorded: Receive (goods in, with batch & expiry),
 * Adjust (stock take), Write-off (expired/damaged batch), Transfer (between
 * branches) and sales. Stock is held in a base unit and sold in any pack. */
(function () {
  "use strict";
  const { sb, esc, money, qty, rpc, errText } = Inv;
  const $ = id => document.getElementById(id);
  let products = [];

  const baseUnit = p => (p.units || []).find(u => u.is_base) || p.units?.[0];
  const isLow = p => Number(p.reorder_level) > 0 ? Number(p.quantity) <= Number(p.reorder_level) : Number(p.quantity) <= 5;
  function expiryState(p) {
    if (Number(p.expired_qty) > 0) return "expired";
    const d = Inv.daysUntil(p.next_expiry);
    return d == null ? "" : d <= 90 ? "expiring" : "";
  }

  async function load() {
    try { products = await Inv.getCatalog(Inv.branchId, fresh => { products = fresh; render(); }); }
    catch (e) { await alert("❌ Could not load products: " + errText(e)); products = []; }
    render();
  }

  function render() {
    const q = $("searchInput").value.trim().toLowerCase();
    const view = $("viewFilter").value, sort = $("sortOption").value;
    let list = products.filter(p => !q || p.name.toLowerCase().includes(q) || (p.sku || "").toLowerCase().includes(q) ||
      (p.company || "").toLowerCase().includes(q) || (p.category || "").toLowerCase().includes(q) ||
      (p.units || []).some(u => (u.barcode || "") === q));
    if (view === "low")      list = list.filter(isLow);
    if (view === "out")      list = list.filter(p => Number(p.sellable) <= 0);
    if (view === "expiring") list = list.filter(p => expiryState(p) === "expiring");
    if (view === "expired")  list = list.filter(p => Number(p.expired_qty) > 0);
    if (view === "rx")       list = list.filter(p => p.prescription_only);
    if (sort === "quantity") list.sort((a, b) => a.quantity - b.quantity);
    if (sort === "expiry")   list.sort((a, b) => (a.next_expiry || "9999").localeCompare(b.next_expiry || "9999"));
    if (sort === "category") list.sort((a, b) => (a.category || "").localeCompare(b.category || "") || a.name.localeCompare(b.name));

    const value = products.reduce((a, p) => a + Number(p.quantity) * Number(p.avg_cost || 0), 0);
    $("stockSummary").innerHTML = `
      <span class="chip">${products.length} products</span>
      <span class="chip">Stock value (cost): ${money(value)}</span>
      <span class="chip warn">${products.filter(isLow).length} low</span>
      <span class="chip warn">${products.filter(p => expiryState(p) === "expiring").length} expiring ≤ 90 days</span>
      <span class="chip bad">${products.filter(p => Number(p.expired_qty) > 0).length} with expired stock</span>`;

    const tbody = document.querySelector("#stockTable tbody");
    if (!list.length) { tbody.innerHTML = `<tr><td colspan="10">No products found.</td></tr>`; return; }
    tbody.innerHTML = list.map(p => {
      const br = Inv.packBreakdown(p, p.quantity);
      return `
      <tr class="${isLow(p) ? "low-row" : ""}">
        <td><input type="checkbox" class="sell-check" value="${p.id}" ${Number(p.sellable) <= 0 ? "disabled title='Nothing sellable'" : ""}></td>
        <td><b>${esc(p.name)}</b> ${p.weight ? `<small>${esc(qty(p.weight))}${esc(p.weight_unit || "")}</small>` : ""}
            ${p.prescription_only ? '<span class="rx">Rx</span>' : ""}
            <br><small>${esc([p.category, p.company].filter(Boolean).join(" · "))}</small></td>
        <td><small>${esc(p.sku || "")}${(p.units || []).filter(u => u.barcode).map(u => `<br>${esc(u.name)}: ${esc(u.barcode)}`).join("")}</small></td>
        <td class="units-cell">${(p.units || []).map(u => `<div>${esc(u.name)}${u.is_base ? "" : ` <small>(${esc(qty(u.factor))})</small>`}:
            ${money(u.retail_price)}${u.wholesale_price != null ? ` <small>W ${money(u.wholesale_price)}</small>` : ""}</div>`).join("")}</td>
        <td><small>${p.vat_category === "standard" ? "VAT" : p.vat_category === "zero" ? "Zero" : "Exempt"}</small></td>
        <td><b>${esc(qty(p.quantity))}</b> ${esc(p.base_unit)}${isLow(p) ? ' <span class="low-tag">low</span>' : ""}
            ${br ? `<br><small>${esc(br)}</small>` : ""}
            ${Number(p.expired_qty) > 0 ? `<br><small class="bad-text">${esc(qty(p.expired_qty))} expired</small>` : ""}</td>
        <td>${p.avg_cost != null ? money(p.avg_cost) + `<small>/${esc(p.base_unit)}</small>` : "-"}</td>
        <td>${esc(qty(p.reorder_level))}</td>
        <td class="${expiryState(p)}">${esc(p.next_expiry || (p.track_expiry ? "-" : ""))}</td>
        <td class="actions">
          <button class="btn btn-edit"   data-act="edit"     data-id="${p.id}">Edit</button>
          <button class="btn btn-add"    data-act="receive"  data-id="${p.id}">Receive</button>
          <button class="btn btn-adjust" data-act="adjust"   data-id="${p.id}">Adjust</button>
          <button class="btn btn-print-small" data-act="batches" data-id="${p.id}">Batches</button>
          ${Inv.branches.filter(b => b.active).length > 1 ? `<button class="btn btn-print-small" data-act="transfer" data-id="${p.id}">Transfer</button>` : ""}
          <button class="btn btn-print-small" data-act="history"  data-id="${p.id}">History</button>
          <button class="btn btn-delete" data-act="delete"   data-id="${p.id}">Delete</button>
        </td>
      </tr>`;
    }).join("");
  }

  // ---------- add / edit product ----------
  const BASE_UNITS = ["pcs", "tablet", "capsule", "kg", "g", "litre", "ml", "bottle", "packet", "sachet", "tube", "vial", "pair", "metre", "bag", "bar", "can"];

  function productForm(p) {
    const biz = Inv.business || {};
    const isNew = !p;
    p = p || { units: [{ name: biz.business_type === "chemist" ? "tablet" : "pcs", factor: 1, is_base: true, retail_price: "" }],
               base_unit: biz.business_type === "chemist" ? "tablet" : "pcs",
               vat_category: biz.vat_registered ? "standard" : "exempt",
               track_expiry: ["chemist", "agrovet"].includes(biz.business_type), reorder_level: 0 };
    const unitRow = (u, i) => `
      <tr data-uid="${u.id || ""}" class="${u.is_base ? "base-row" : ""}">
        <td>${u.is_base ? `<b>Base</b>` : `<input class="u-name" value="${esc(u.name)}" placeholder="e.g. Box, Strip, Crate, Bag">`}</td>
        <td>${u.is_base ? "1" : `<input class="u-factor" type="number" min="0" step="any" value="${esc(u.factor ?? "")}" placeholder="e.g. 10">`}</td>
        <td><input class="u-barcode" value="${esc(u.barcode || "")}" placeholder="scan"></td>
        <td><input class="u-retail" type="number" min="0" step="0.01" value="${esc(u.retail_price ?? "")}"></td>
        <td><input class="u-whole" type="number" min="0" step="0.01" value="${esc(u.wholesale_price ?? "")}" placeholder="optional"></td>
        <td>${u.is_base ? "" : `<button type="button" class="u-del" title="Remove">✕</button>`}</td>
      </tr>`;
    const html = `
      <form id="prodForm" class="inv-form prod-form">
        <div class="grid2">
          <div class="inv-field"><label>Product name *</label><input name="name" value="${esc(p.name || "")}" required maxlength="150"></div>
          <div class="inv-field"><label>Product code / SKU</label><input name="sku" value="${esc(p.sku || "")}" maxlength="60"></div>
          <div class="inv-field"><label>Category</label><input name="category" value="${esc(p.category || "")}" list="catList"></div>
          <div class="inv-field"><label>Brand / Company</label><input name="company" value="${esc(p.company || "")}"></div>
          <div class="inv-field"><label>Size (optional)</label>
            <div class="weight-group"><input name="weight" type="number" min="0" step="any" value="${esc(p.weight ?? "")}">
            <select name="weight_unit">${["", "g", "kg", "ml", "l", "mg", "pcs"].map(x => `<option ${x === (p.weight_unit || "") ? "selected" : ""}>${x}</option>`).join("")}</select></div></div>
          <div class="inv-field"><label>Details</label><input name="details" value="${esc(p.details || "")}"></div>
          <div class="inv-field"><label>Stock is counted in (base unit) *</label>
            <input name="base_unit" value="${esc(p.base_unit || "pcs")}" list="baseList" required></div>
          <div class="inv-field"><label>Reorder when stock falls to</label><input name="reorder_level" type="number" min="0" step="any" value="${esc(p.reorder_level ?? 0)}"></div>
          <div class="inv-field"><label>VAT</label><select name="vat_category">
            <option value="standard" ${p.vat_category === "standard" ? "selected" : ""}>Standard rate (${esc(qty(biz.standard_vat_rate || 16))}%)</option>
            <option value="zero" ${p.vat_category === "zero" ? "selected" : ""}>Zero-rated (0%)</option>
            <option value="exempt" ${p.vat_category === "exempt" ? "selected" : ""}>Exempt</option></select>
            ${biz.vat_registered ? "" : "<small>Your business is not VAT-registered, so no VAT is charged.</small>"}</div>
          <div class="inv-field checks">
            <label><input type="checkbox" name="allow_decimal" ${p.allow_decimal ? "checked" : ""}> Can sell part quantities (e.g. 0.5 kg)</label>
            <label><input type="checkbox" name="track_expiry" ${p.track_expiry ? "checked" : ""}> Track batches & expiry dates</label>
            <label><input type="checkbox" name="prescription_only" ${p.prescription_only ? "checked" : ""}> Prescription only (Rx)</label>
          </div>
        </div>
        <h4>Selling units, packs & prices</h4>
        <p class="hint">The base row is one ${esc(p.base_unit || "pcs")}. Add packs such as a Box of 100 tablets, a Strip of 10, a Crate of 24 or a Bag of 50 kg — each with its own price and barcode.</p>
        <table class="units-table"><thead><tr><th>Pack name</th><th>Contains (base units)</th><th>Barcode</th><th>Retail price</th><th>Wholesale price</th><th></th></tr></thead>
          <tbody>${p.units.sort((a, b) => b.is_base - a.is_base || a.factor - b.factor).map(unitRow).join("")}</tbody></table>
        <button type="button" id="addUnit" class="btn btn-print-small">+ Add pack size</button>
        <datalist id="baseList">${BASE_UNITS.map(x => `<option value="${x}">`).join("")}</datalist>
        <datalist id="catList">${[...new Set(products.map(x => x.category).filter(Boolean))].map(x => `<option value="${esc(x)}">`).join("")}</datalist>
        <p class="inv-form-error"></p>
        ${isNew ? `<p class="hint">After saving, use <b>Receive</b> to add the opening stock (with batch and expiry if needed).</p>` : ""}
        <div class="inv-actions"><button type="button" class="inv-cancel">Cancel</button><button type="submit" class="inv-ok">${isNew ? "Add Product" : "Save Changes"}</button></div>
      </form>`;
    const pn = Inv.panel(isNew ? "Add Product" : "Edit Product", html, { wide: true });
    const f = pn.el.querySelector("#prodForm");
    const tbody = f.querySelector(".units-table tbody");
    f.querySelector("#addUnit").onclick = () => tbody.insertAdjacentHTML("beforeend", unitRow({ name: "", factor: "" }));
    tbody.addEventListener("click", e => { if (e.target.classList.contains("u-del")) e.target.closest("tr").remove(); });
    f.querySelector(".inv-cancel").onclick = pn.close;
    f.onsubmit = async e => {
      e.preventDefault();
      const val = n => f.elements[n].value.trim();
      const units = [...tbody.querySelectorAll("tr")].map(tr => {
        const base = tr.classList.contains("base-row");
        return { id: tr.dataset.uid || null, is_base: base, name: base ? val("base_unit") : tr.querySelector(".u-name").value.trim(),
                 factor: base ? 1 : tr.querySelector(".u-factor").value.trim(), barcode: tr.querySelector(".u-barcode").value.trim(),
                 retail_price: tr.querySelector(".u-retail").value.trim(), wholesale_price: tr.querySelector(".u-whole").value.trim() || null };
      });
      const err = f.querySelector(".inv-form-error");
      if (!val("name")) { err.textContent = "Enter the product name."; return; }
      for (const u of units) {
        if (!u.is_base && (!u.name || !(Number(u.factor) > 0))) { err.textContent = "Each pack needs a name and how many base units it contains."; return; }
        if (u.retail_price === "" || !(Number(u.retail_price) >= 0)) { err.textContent = `Enter a retail price for ${u.name || "the base unit"}.`; return; }
      }
      const payload = {
        id: p.id || null, name: val("name"), sku: val("sku"), category: val("category"), company: val("company"),
        details: val("details"), weight: val("weight"), weight_unit: f.elements.weight_unit.value, base_unit: val("base_unit"),
        reorder_level: val("reorder_level") || "0", vat_category: f.elements.vat_category.value,
        allow_decimal: f.elements.allow_decimal.checked, track_expiry: f.elements.track_expiry.checked,
        prescription_only: f.elements.prescription_only.checked, units
      };
      try {
        await rpc("save_product", { p: payload });
        pn.close(); await load();
      } catch (ex) { err.textContent = Inv.isNetworkError(ex) ? "You are offline. Products can only be saved online." : errText(ex); }
    };
  }

  // ---------- stock actions ----------
  async function receive(p) {
    const units = p.units.map(u => ({ value: u.id, label: `${u.name}${u.is_base ? "" : ` (${qty(u.factor)} ${p.base_unit})`}` }));
    const big = [...p.units].sort((a, b) => b.factor - a.factor)[0];
    const lastCost = Number(p.last_cost || 0);
    const v = await Inv.form(`Receive stock — ${p.name}`, [
      { name: "info", type: "info", html: `Branch: <b>${esc(Inv.branchName(Inv.branchId))}</b> · Now: ${esc(qty(p.quantity))} ${esc(p.base_unit)}` },
      { name: "unit_id", label: "Received as", type: "select", options: units, value: big.id },
      { name: "qty", label: "Quantity received", type: "number", step: "any", min: "0", required: true },
      { name: "unit_cost", label: "Buying price per pack/unit received", type: "number", step: "0.01", min: "0", required: true,
        value: lastCost ? (lastCost * big.factor).toFixed(2) : "" },
      { name: "batch_no", label: "Batch / lot number", required: false },
      { name: "expiry_date", label: "Expiry date", type: "date", required: !!p.track_expiry },
      { name: "note", label: "Supplier / invoice number" },
    ], { submit: "Receive", validate: x => (Number(x.qty) > 0 ? null : "Enter the quantity received.") });
    if (!v) return;
    try {
      const r = await rpc("receive_stock", { p: { ...v, branch_id: Inv.branchId, product_id: p.id } });
      await alert(`✅ Received.\nStock now: ${qty(r.quantity)} ${r.base_unit}\nAverage cost: ${money(r.avg_cost)} per ${r.base_unit}`);
      await load();
    } catch (e) { await alert("❌ " + errText(e)); }
  }

  async function adjust(p) {
    const v = await Inv.form(`Stock take — ${p.name}`, [
      { name: "info", type: "info", html: `System quantity: <b>${esc(qty(p.quantity))} ${esc(p.base_unit)}</b>${Inv.packBreakdown(p, p.quantity) ? " (" + esc(Inv.packBreakdown(p, p.quantity)) + ")" : ""}` },
      { name: "qty", label: `Counted quantity (in ${p.base_unit})`, type: "number", step: p.allow_decimal ? "any" : "1", min: "0", value: qty(p.quantity), required: true },
      { name: "reason", label: "Reason", required: true, placeholder: "e.g. stock take, damaged, theft" },
    ], { submit: "Save Count" });
    if (!v) return;
    try { await rpc("adjust_stock", { p_branch: Inv.branchId, p_product: p.id, p_new_qty: Number(v.qty), p_reason: v.reason }); await load(); }
    catch (e) { await alert("❌ " + errText(e)); }
  }

  async function batches(p) {
    const { data, error } = await sb.from("stock_batches").select("*").eq("product_id", p.id).eq("branch_id", Inv.branchId)
      .gt("quantity", 0).order("expiry_date", { ascending: true, nullsFirst: false }).order("received_at");
    if (error) { await alert("❌ " + errText(error)); return; }
    const pn = Inv.panel(`Batches — ${p.name} (${Inv.branchName(Inv.branchId)})`, `
      <table class="audit-table"><thead><tr><th>Batch</th><th>Expiry</th><th>Qty (${esc(p.base_unit)})</th><th>Cost/${esc(p.base_unit)}</th><th>Received</th><th>Source</th><th></th></tr></thead>
      <tbody>${(data || []).map(b => {
        const d = Inv.daysUntil(b.expiry_date);
        return `<tr><td>${esc(b.batch_no || "-")}</td>
          <td class="${d != null && d < 0 ? "expired" : d != null && d <= 90 ? "expiring" : ""}">${esc(b.expiry_date || "-")}${d != null && d < 0 ? " (expired)" : ""}</td>
          <td>${esc(qty(b.quantity))}</td><td>${money(b.unit_cost)}</td><td>${esc(Inv.kDate(b.received_at))}</td><td><small>${esc(b.source || "")}</small></td>
          <td><button class="btn btn-delete" data-wo="${b.id}" data-q="${b.quantity}">Write off</button></td></tr>`;
      }).join("") || `<tr><td colspan="7">No stock at this branch.</td></tr>`}</tbody></table>
      <p class="hint">Sales always take the batch that expires first. Expired batches cannot be sold — write them off.</p>`, { wide: true });
    pn.el.addEventListener("click", async e => {
      const b = e.target.closest("[data-wo]"); if (!b) return;
      const v = await Inv.form("Write off batch", [
        { name: "qty", label: `Quantity to write off (max ${qty(b.dataset.q)})`, type: "number", step: "any", min: "0", value: qty(b.dataset.q), required: true },
        { name: "reason", label: "Reason", required: true, value: "Expired" }], { submit: "Write off" });
      if (!v) return;
      try { await rpc("write_off_batch", { p_batch: Number(b.dataset.wo), p_qty: Number(v.qty), p_reason: v.reason }); pn.close(); await load(); batches(products.find(x => x.id === p.id) || p); }
      catch (ex) { await alert("❌ " + errText(ex)); }
    });
  }

  async function transfer(p) {
    const others = Inv.branches.filter(b => b.active && b.id !== Inv.branchId);
    const v = await Inv.form(`Transfer — ${p.name}`, [
      { name: "info", type: "info", html: `From <b>${esc(Inv.branchName(Inv.branchId))}</b> · usable stock ${esc(qty(p.sellable))} ${esc(p.base_unit)}` },
      { name: "to", label: "To branch", type: "select", options: others.map(b => ({ value: b.id, label: b.name })) },
      { name: "unit_id", label: "Counted in", type: "select", options: p.units.map(u => ({ value: u.id, label: u.name + (u.is_base ? "" : ` (${qty(u.factor)} ${p.base_unit})`) })), value: baseUnit(p).id },
      { name: "qty", label: "Quantity", type: "number", step: "any", min: "0", required: true },
      { name: "note", label: "Note" },
    ], { submit: "Transfer" });
    if (!v) return;
    const u = p.units.find(x => x.id === Number(v.unit_id));
    try {
      await rpc("transfer_stock", { p_product: p.id, p_from: Inv.branchId, p_to: Number(v.to), p_qty: Math.round(Number(v.qty) * Number(u.factor) * 1000) / 1000, p_note: v.note });
      await alert("✅ Stock transferred."); await load();
    } catch (e) { await alert("❌ " + errText(e)); }
  }

  async function history(p) {
    const { data, error } = await sb.from("stock_movements").select("*").eq("product_id", p.id).eq("branch_id", Inv.branchId)
      .order("created_at", { ascending: false }).limit(100);
    if (error) { await alert("❌ " + errText(error)); return; }
    const label = { opening: "Opening", purchase: "Received", sale: "Sold", adjustment: "Stock take", void: "Sale voided",
                    import: "Imported", transfer_in: "Transfer in", transfer_out: "Transfer out", write_off: "Written off" };
    Inv.panel(`Stock history — ${p.name}`, `<table class="audit-table"><thead><tr><th>When</th><th>What</th><th>Change</th><th>After</th><th>Ref / note</th></tr></thead>
      <tbody>${(data || []).map(m => `<tr><td>${esc(Inv.kDateTime(m.created_at))}</td><td>${esc(label[m.kind] || m.kind)}</td>
        <td class="${m.change < 0 ? "bad-text" : ""}">${m.change > 0 ? "+" : ""}${esc(qty(m.change))}</td><td>${esc(qty(m.qty_after))}</td>
        <td><small>${esc([m.reference, m.note].filter(Boolean).join(" · "))}</small></td></tr>`).join("") || `<tr><td colspan="5">No movements yet.</td></tr>`}</tbody></table>`, { wide: true });
  }

  async function remove(p) {
    if (!(await confirm(`Are you sure you want to delete "${p.name}"?\n\nPast sales will still show it.`))) return;
    try { await rpc("archive_product", { p_product: p.id }); await load(); }
    catch (e) { await alert("❌ " + errText(e)); }
  }

  document.addEventListener("click", e => {
    const b = e.target.closest("#stockTable button[data-act]");
    if (!b) return;
    const p = products.find(x => x.id === Number(b.dataset.id));
    if (!p) return;
    ({ edit: productForm, receive, adjust, batches, transfer, history, delete: remove })[b.dataset.act](p);
  });

  window.toggleForm = () => productForm(null);
  window.filterProducts = render;
  window.sortProducts = render;
  window.proceedToSell = async function () {
    const ids = [...document.querySelectorAll(".sell-check:checked")].map(cb => Number(cb.value));
    if (!ids.length) { await alert("Select at least one product to sell!"); return; }
    sessionStorage.setItem("sellIds", JSON.stringify(ids));
    location.href = "Sell.html";
  };
  window.exportProducts = function () {
    Inv.downloadCSV(`stock_${Inv.branchName(Inv.branchId)}_${Inv.today()}.csv`, [
      ["Product", "SKU", "Category", "Brand", "Base unit", "Quantity", "Packs", "Avg cost", "Stock value", "Reorder level", "Next expiry", "Expired qty", "VAT", "Rx", "Units & prices"],
      ...products.map(p => [p.name, p.sku || "", p.category || "", p.company || "", p.base_unit, p.quantity, Inv.packBreakdown(p, p.quantity),
        p.avg_cost ?? "", (Number(p.quantity) * Number(p.avg_cost || 0)).toFixed(2), p.reorder_level, p.next_expiry || "", p.expired_qty,
        p.vat_category, p.prescription_only ? "yes" : "", (p.units || []).map(u => `${u.name}=${u.retail_price}`).join("; ")])
    ]);
  };

  (async () => {
    await Inv.requireAuth(["owner", "admin", "super_admin"]);
    $("branchLabel").textContent = Inv.branchName(Inv.branchId);
    if (!Inv.branchId) { await alert("Open a branch first in Settings."); location.href = "settings.html"; return; }
    await load();
    sb.channel("stock-live")
      .on("postgres_changes", { event: "*", schema: "public", table: "branch_stock", filter: `branch_id=eq.${Inv.branchId}` }, Inv.debounce(load, 600))
      .subscribe();
  })();
})();
