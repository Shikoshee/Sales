/* Stock view for cashiers (their own branch) — read only, no buying prices. */
(function () {
  "use strict";
  const { sb } = Inv;
  const $ = id => document.getElementById(id);
  let products = [];

  let view = "";

  function render() {
    const q = $("searchInput").value.trim().toLowerCase();
    const sort = $("sortOption").value;
    const list = products.filter(p => (!q || p.name.toLowerCase().includes(q) || (p.category || "").toLowerCase().includes(q) ||
      (p.sku || "").toLowerCase().includes(q) || (p.units || []).some(u => u.barcode === q)) && Inv.stockMatches(p, view, true));
    if (sort === "quantity") list.sort((a, b) => a.sellable - b.sellable);
    if (sort === "expiry")   list.sort((a, b) => (a.next_expiry || "9999").localeCompare(b.next_expiry || "9999"));
    if (sort === "category") list.sort((a, b) => (a.category || "").localeCompare(b.category || "") || a.name.localeCompare(b.name));
    $("stockSummary").innerHTML = Inv.stockTiles(products, view, true);
    $("stockCards").innerHTML = list.length ? list.map(p => Inv.stockCard(p, { manager: false })).join("")
      : `<div class="empty-state big-empty"><i class="ti ti-box-off"></i><p>${products.length ? "No products found." : "No products yet."}</p></div>`;
  }

  document.addEventListener("click", e => {
    const tile = e.target.closest("#stockSummary [data-view]");
    if (tile) { view = view === tile.dataset.view ? "" : tile.dataset.view; render(); return; }
    const b = e.target.closest('#stockCards button[data-act="sell"]');
    if (b) { sessionStorage.setItem("sellIds", JSON.stringify([Number(b.dataset.id)])); location.href = "Sell.html"; }
  });

  async function load() {
    try { products = await Inv.getCatalog(Inv.branchId, fresh => { products = fresh; render(); }); } catch (_) { products = []; }
    render();
  }

  window.filterProducts = render;
  window.sortProducts = render;
  (async () => {
    await Inv.requireAuth(["user", "owner", "admin", "super_admin"]);
    Inv.live(["stock"], load);
    $("branchLabel").textContent = Inv.branchName(Inv.branchId);
    await load();
    document.addEventListener("inv:synced", () => load());
  })();
})();
