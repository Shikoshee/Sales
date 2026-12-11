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

  let view = "";                                   // which tile is selected
  const mode = () => { try { return localStorage.getItem("inv_stock_mode") || "simple"; } catch (_) { return "simple"; } };

  function render() {
    const q = $("searchInput").value.trim().toLowerCase();
    const sort = $("sortOption").value;
    let list = products.filter(p => !q || p.name.toLowerCase().includes(q) || (p.sku || "").toLowerCase().includes(q) ||
      (p.company || "").toLowerCase().includes(q) || (p.category || "").toLowerCase().includes(q) ||
      (p.units || []).some(u => (u.barcode || "") === q));
    list = list.filter(p => Inv.stockMatches(p, view, false));
    if (sort === "quantity") list.sort((a, b) => a.quantity - b.quantity);
    if (sort === "expiry")   list.sort((a, b) => (a.next_expiry || "9999").localeCompare(b.next_expiry || "9999"));
    if (sort === "category") list.sort((a, b) => (a.category || "").localeCompare(b.category || "") || a.name.localeCompare(b.name));

    $("stockSummary").innerHTML = Inv.stockTiles(products, view, false);
    const value = products.reduce((a, p) => a + Number(p.quantity) * Number(p.avg_cost || 0), 0);
    $("stockValue").textContent = products.length ? `Stock value at buying price: ${money(value)}` : "";

    const simple = mode() === "simple";
    document.querySelectorAll("#viewMode button").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.mode === mode())));
    $("stockCards").classList.toggle("hidden", !simple);
    $("stockTableWrap").classList.toggle("hidden", simple);
    $("sellSelectedBtn").classList.toggle("hidden", simple);
    const empty = products.length ? "No products found."
      : "No products yet.";
    if (simple) {
      const multi = Inv.branches.filter(b => b.active).length > 1;
      $("stockCards").innerHTML = list.length ? list.map(p => Inv.stockCard(p, { manager: true, multiBranch: multi })).join("")
        : `<div class="empty-state big-empty"><i class="ti ti-box-off"></i><p>${empty}</p>${products.length ? "" : '<button class="btn btn-primary btn-lg" onclick="toggleForm()"><i class="ti ti-plus"></i>Add products</button>'}</div>`;
      return;
    }
    const tbody = document.querySelector("#stockTable tbody");
    if (!list.length) { tbody.innerHTML = `<tr><td colspan="10" class="no-data">${empty}</td></tr>`; return; }
    tbody.innerHTML = list.map(p => {
      const br = Inv.packBreakdown(p, p.quantity);
      return `
      <tr class="${isLow(p) ? "low-row" : ""}">
        <td><input type="checkbox" class="sell-check" value="${p.id}" aria-label="Select ${esc(p.name)}" ${Number(p.sellable) <= 0 ? "disabled title='Nothing sellable'" : ""}></td>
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
          <button class="btn btn-primary btn-sm" data-act="receive" data-id="${p.id}" title="Record goods delivered">Add stock</button>
          <button class="btn btn-secondary btn-sm" data-act="edit" data-id="${p.id}">Edit</button>
          <details class="more"><summary class="btn btn-secondary btn-sm" aria-label="More actions for ${esc(p.name)}">More</summary>
            <div class="more-menu">
              <button data-act="adjust" data-id="${p.id}">Count stock</button>
              <button data-act="batches" data-id="${p.id}">Batches and expiry</button>
              ${Inv.branches.filter(b => b.active).length > 1 ? `<button data-act="transfer" data-id="${p.id}">Transfer to a branch</button>` : ""}
              <button data-act="history" data-id="${p.id}">Stock history</button>
              <button data-act="delete" data-id="${p.id}" class="danger">Delete product</button>
            </div></details>
        </td>
      </tr>`;
    }).join("");
  }

  // ---------- add / edit product, add stock, count stock (see stock_ui.js) ----------
  // show the saved product straight away; the full list then updates in the background
  const productForm = p => Inv.productWizard(p, { products, onSaved: saved => {
    if (saved?.id) {
      const i = products.findIndex(x => x.id === saved.id);
      if (i >= 0) products[i] = { ...products[i], ...saved }; else products.unshift(saved);
      render();
    }
    load();
  } });
  const receive = p => Inv.addStockDialog(p, load);
  const adjust = p => Inv.countStockDialog(p, load);
  window.importProducts = () => Inv.importProducts(products, load);
  const sellOne = p => { sessionStorage.setItem("sellIds", JSON.stringify([p.id])); location.href = "Sell.html"; };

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

  // place an opened "More" menu next to its button, above everything else
  document.addEventListener("toggle", e => {
    const d = e.target;
    if (!(d instanceof HTMLDetailsElement) || !d.classList.contains("more") || !d.open) return;
    document.querySelectorAll("details.more[open]").forEach(o => { if (o !== d) o.open = false; });
    const r = d.querySelector("summary").getBoundingClientRect(), m = d.querySelector(".more-menu");
    m.classList.add("floating");
    const h = m.offsetHeight || 200, w = m.offsetWidth || 190;
    m.style.left = Math.max(8, Math.min(r.right - w, innerWidth - w - 8)) + "px";
    m.style.top = (r.bottom + 4 + h > innerHeight ? Math.max(8, r.top - h - 4) : r.bottom + 4) + "px";
  }, true);
  window.addEventListener("scroll", () => document.querySelectorAll("details.more[open]").forEach(d => d.open = false), true);

  document.addEventListener("click", e => {
    // close any open "More" menu when clicking elsewhere or choosing an item
    document.querySelectorAll("details.more[open]").forEach(d => { if (!d.contains(e.target) || e.target.closest(".more-menu button")) d.open = false; });
    const tile = e.target.closest("#stockSummary [data-view]");
    if (tile) { view = view === tile.dataset.view ? "" : tile.dataset.view; render(); return; }
    const m = e.target.closest("#viewMode button[data-mode]");
    if (m) { try { localStorage.setItem("inv_stock_mode", m.dataset.mode); } catch (_) {} render(); return; }
    const b = e.target.closest("#stockTable button[data-act], #stockCards button[data-act]");
    if (!b) return;
    const p = products.find(x => x.id === Number(b.dataset.id));
    if (!p) return;
    ({ edit: productForm, receive, adjust, batches, transfer, history, delete: remove, sell: sellOne })[b.dataset.act](p);
  });

  // "Add product": one by hand, or many from an Excel file
  window.toggleForm = () => {
    const pn = Inv.panel("Add products", `
      <div class="add-choice">
        <button type="button" class="choice" data-c="one"><i class="ti ti-square-plus" aria-hidden="true"></i><b>One product</b><span>Fill in a short form</span></button>
        <button type="button" class="choice" data-c="many"><i class="ti ti-file-spreadsheet" aria-hidden="true"></i><b>Many products</b><span>From an Excel file</span></button>
      </div>`);
    pn.el.querySelector(".inv-dialog").classList.add("choice-dialog");
    pn.el.querySelectorAll(".choice").forEach(b => b.onclick = () => {
      pn.close();
      b.dataset.c === "one" ? productForm(null) : Inv.importProducts(products, load);
    });
    setTimeout(() => pn.el.querySelector(".choice")?.focus(), 30);
  };
  window.filterProducts = render;
  // pressing Enter (for example after scanning a barcode) only searches, it never submits anything
  $("searchInput").addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); render(); } });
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
    Inv.live(["stock"], load);
    $("branchLabel").textContent = Inv.branchName(Inv.branchId);
    if (!Inv.branchId) { await alert("Open a branch first in Settings."); location.href = "settings.html"; return; }
    await load();
  })();
})();
