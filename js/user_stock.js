/* Stock view for cashiers — read only, buying prices are never sent to them. */
(function () {
  "use strict";
  const { sb, esc, money } = Inv;
  const $ = id => document.getElementById(id);
  let products = [];

  function render() {
    const q = $("searchInput").value.trim().toLowerCase();
    const sort = $("sortOption").value;
    const list = products.filter(p => p.name.toLowerCase().includes(q) || (p.category || "").toLowerCase().includes(q));
    if (sort === "alphabetical") list.sort((a, b) => a.name.localeCompare(b.name));
    if (sort === "quantity")     list.sort((a, b) => a.quantity - b.quantity);
    if (sort === "expiry")       list.sort((a, b) => (a.expiry_date || "9999").localeCompare(b.expiry_date || "9999"));
    const tbody = document.querySelector("#stockTable tbody");
    if (!list.length) { tbody.innerHTML = `<tr><td colspan="10">No products available.</td></tr>`; return; }
    tbody.innerHTML = list.map(p => `
      <tr>
        <td><input type="checkbox" class="sell-check" value="${p.id}" ${p.quantity <= 0 ? "disabled title='Out of stock'" : ""}></td>
        <td>${esc(p.name)}</td>
        <td>${p.wholesale_price == null ? "-" : money(p.wholesale_price)}</td>
        <td>${money(p.retail_price)}</td>
        <td>${esc(p.weight ?? "")} ${esc(p.weight_unit || "")}</td>
        <td>${esc(p.company || "")}</td>
        <td>${esc(p.category || "")}</td>
        <td>${esc(p.details || "")}</td>
        <td><strong>${p.quantity}</strong>${p.quantity <= 5 ? ' <span class="low-tag">low</span>' : ""}</td>
        <td>${esc(p.expiry_date || "-")}</td>
      </tr>`).join("");
  }

  async function load() {
    const { data, error } = await sb.from("product_list").select("*").order("name");
    if (error) {
      products = JSON.parse(localStorage.getItem("inv_products_cache") || "[]");
    } else {
      products = data || [];
      localStorage.setItem("inv_products_cache", JSON.stringify(products));
    }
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
    await Inv.requireAuth(["user", "admin", "super_admin"]);
    await load();
    // Stock changes whenever a sale is made — refresh on new sales.
    const refresh = Inv.debounce(load, 500);
    sb.channel("user-stock")
      .on("postgres_changes", { event: "*", schema: "public", table: "sales" }, refresh)
      .subscribe();
    setInterval(() => { if (navigator.onLine && !document.hidden) load(); }, 60000);
    window.addEventListener("online", load);
    document.addEventListener("inv:synced", refresh);
  })();
})();
