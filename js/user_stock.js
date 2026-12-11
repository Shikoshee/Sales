/* Stock view for cashiers (their own branch) — read only, no buying prices. */
(function () {
  "use strict";
  const { sb, esc, money, qty } = Inv;
  const $ = id => document.getElementById(id);
  let products = [];

  function render() {
    const q = $("searchInput").value.trim().toLowerCase();
    const sort = $("sortOption").value;
    const list = products.filter(p => !q || p.name.toLowerCase().includes(q) || (p.category || "").toLowerCase().includes(q) ||
      (p.sku || "").toLowerCase().includes(q) || (p.units || []).some(u => u.barcode === q));
    if (sort === "alphabetical") list.sort((a, b) => a.name.localeCompare(b.name));
    if (sort === "quantity")     list.sort((a, b) => a.quantity - b.quantity);
    if (sort === "expiry")       list.sort((a, b) => (a.next_expiry || "9999").localeCompare(b.next_expiry || "9999"));
    const tbody = document.querySelector("#stockTable tbody");
    if (!list.length) { tbody.innerHTML = `<tr><td colspan="7">No products available.</td></tr>`; return; }
    tbody.innerHTML = list.map(p => {
      const br = Inv.packBreakdown(p, p.sellable);
      return `
      <tr>
        <td><input type="checkbox" class="sell-check" value="${p.id}" ${Number(p.sellable) <= 0 ? "disabled title='Out of stock'" : ""}></td>
        <td><b>${esc(p.name)}</b> ${p.weight ? `<small>${esc(qty(p.weight))}${esc(p.weight_unit || "")}</small>` : ""}
            ${p.prescription_only ? '<span class="rx">Rx</span>' : ""}<br><small>${esc([p.category, p.company].filter(Boolean).join(" · "))}</small></td>
        <td><small>${esc(p.sku || "")}</small></td>
        <td class="units-cell">${(p.units || []).map(u => `<div>${esc(u.name)}${u.is_base ? "" : ` <small>(${esc(qty(u.factor))})</small>`}:
            ${money(u.retail_price)}${u.wholesale_price != null ? ` <small>W ${money(u.wholesale_price)}</small>` : ""}</div>`).join("")}</td>
        <td><b>${esc(qty(p.sellable))}</b> ${esc(p.base_unit)}${Number(p.quantity) <= Math.max(Number(p.reorder_level), 0) ? ' <span class="low-tag">low</span>' : ""}
            ${br ? `<br><small>${esc(br)}</small>` : ""}</td>
        <td>${esc(p.next_expiry || "-")}</td>
        <td>${Number(p.expired_qty) > 0 ? `<small class="bad-text">${esc(qty(p.expired_qty))} expired — tell the manager</small>` : ""}</td>
      </tr>`;
    }).join("");
  }

  async function load() {
    try { products = await Inv.getCatalog(Inv.branchId, fresh => { products = fresh; render(); }); } catch (_) { products = []; }
    render();
  }

  window.filterProducts = render;
  window.sortProducts = render;
  window.proceedToSell = async function () {
    const ids = [...document.querySelectorAll(".sell-check:checked")].map(cb => Number(cb.value));
    if (!ids.length) { await alert("Select at least one product to sell!"); return; }
    sessionStorage.setItem("sellIds", JSON.stringify(ids));
    location.href = "Sell.html";
  };

  (async () => {
    await Inv.requireAuth(["user", "owner", "admin", "super_admin"]);
    $("branchLabel").textContent = Inv.branchName(Inv.branchId);
    await load();
    const refresh = Inv.debounce(load, 600);
    sb.channel("user-stock")
      .on("postgres_changes", { event: "*", schema: "public", table: "branch_stock", filter: `branch_id=eq.${Inv.branchId}` }, refresh)
      .subscribe();
    window.addEventListener("online", load);
    document.addEventListener("inv:synced", refresh);
  })();
})();
