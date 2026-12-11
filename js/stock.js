/* Stock page (admins). Quantities only change through recorded movements:
 * opening stock, Receive (goods in), Adjust (stock take), or sales. */
(function () {
  "use strict";
  const { sb, esc, money, rpc, errText } = Inv;
  const $ = id => document.getElementById(id);
  let products = [];
  let editingId = null;
  let view = [];

  const FIELDS = ["productName","buyingPrice","wholesalePrice","retailPrice","weight","weightUnit",
                  "company","category","details","quantity","expiryDate"];

  function expiryClass(d) {
    if (!d) return "";
    const days = (new Date(d + "T00:00:00+03:00") - Date.now()) / 86400000;
    return days < 0 ? "expired" : days <= 30 ? "expiring" : "";
  }

  function renderTable() {
    const q = $("searchInput").value.trim().toLowerCase();
    const sort = $("sortOption").value;
    view = products.filter(p => p.name.toLowerCase().includes(q) ||
                                (p.company || "").toLowerCase().includes(q) ||
                                (p.category || "").toLowerCase().includes(q));
    if (sort === "alphabetical") view.sort((a, b) => a.name.localeCompare(b.name));
    if (sort === "quantity")     view.sort((a, b) => a.quantity - b.quantity);
    if (sort === "expiry")       view.sort((a, b) => (a.expiry_date || "9999").localeCompare(b.expiry_date || "9999"));

    const tbody = document.querySelector("#stockTable tbody");
    if (!view.length) { tbody.innerHTML = `<tr><td colspan="12">No products found.</td></tr>`; return; }
    tbody.innerHTML = view.map(p => `
      <tr class="${p.quantity <= 5 ? "low-row" : ""}">
        <td><input type="checkbox" class="sell-check" value="${p.id}" ${p.quantity <= 0 ? "disabled title='Out of stock'" : ""}></td>
        <td>${esc(p.name)}</td>
        <td>${money(p.buying_price)}</td>
        <td>${p.wholesale_price == null ? "-" : money(p.wholesale_price)}</td>
        <td>${money(p.retail_price)}</td>
        <td>${esc(p.weight ?? "")} ${esc(p.weight_unit || "")}</td>
        <td>${esc(p.company || "")}</td>
        <td>${esc(p.category || "")}</td>
        <td>${esc(p.details || "")}</td>
        <td><strong>${p.quantity}</strong>${p.quantity <= 5 ? ' <span class="low-tag">low</span>' : ""}</td>
        <td class="${expiryClass(p.expiry_date)}">${esc(p.expiry_date || "-")}</td>
        <td class="actions">
          <button class="btn btn-edit"    data-act="edit"    data-id="${p.id}">Edit</button>
          <button class="btn btn-add"     data-act="receive" data-id="${p.id}">Receive</button>
          <button class="btn btn-adjust"  data-act="adjust"  data-id="${p.id}">Adjust</button>
          <button class="btn btn-delete"  data-act="delete"  data-id="${p.id}">Delete</button>
        </td>
      </tr>`).join("");
  }

  async function loadProducts() {
    const { data, error } = await sb.from("products").select("*").eq("active", true).order("name");
    if (error) {
      const cached = JSON.parse(localStorage.getItem("inv_products_cache") || "[]");
      products = cached; renderTable();
      if (!Inv.isNetworkError(error)) await alert("❌ Could not load products: " + errText(error));
      return;
    }
    products = data || [];
    localStorage.setItem("inv_products_cache", JSON.stringify(products.map(({ buying_price, ...p }) => p)));
    renderTable();
  }

  function formValues() {
    const v = id => $(id).value.trim();
    return {
      id: editingId, name: v("productName"), buying_price: v("buyingPrice"), wholesale_price: v("wholesalePrice"),
      retail_price: v("retailPrice"), weight: v("weight"), weight_unit: $("weightUnit").value,
      company: v("company"), category: v("category"), details: v("details"),
      quantity: v("quantity"), expiry_date: v("expiryDate")
    };
  }

  window.addProduct = async function () {
    const p = formValues();
    const missing = [];
    if (!p.name) missing.push("Product Name");
    if (p.buying_price === "") missing.push("Buying Price");
    if (p.retail_price === "") missing.push("Retail Price");
    if (!editingId && p.quantity === "") missing.push("Opening Quantity");
    if (missing.length) { await alert("Please fill in:\n\n" + missing.join("\n")); return; }

    const buy = Number(p.buying_price), whole = p.wholesale_price === "" ? null : Number(p.wholesale_price),
          retail = Number(p.retail_price), qty = Number(p.quantity || 0);
    if ([buy, retail].some(n => !Number.isFinite(n) || n < 0) || (whole !== null && (!Number.isFinite(whole) || whole < 0))) {
      await alert("❌ Prices must be numbers, 0 or more."); return;
    }
    if (!editingId && (!Number.isInteger(qty) || qty < 0)) { await alert("❌ Opening quantity must be a whole number."); return; }
    const warn = [];
    if (retail < buy) warn.push(`Retail price (${money(retail)}) is below buying price (${money(buy)}).`);
    if (whole !== null && whole < buy) warn.push(`Wholesale price (${money(whole)}) is below buying price.`);
    if (whole !== null && whole > retail) warn.push(`Wholesale price is higher than retail price.`);
    if (warn.length && !(await confirm("⚠ Please check:\n\n" + warn.join("\n") + "\n\nSave anyway?"))) return;

    try {
      await rpc("save_product", { p });
      await alert(editingId ? "✅ Product updated." : "✅ Product added.");
      clearForm();
      await loadProducts();
    } catch (e) {
      await alert(Inv.isNetworkError(e) ? "📶 You are offline. Products can only be saved online." : "❌ " + errText(e));
    }
  };

  function clearForm() {
    FIELDS.forEach(id => { $(id).value = ""; });
    editingId = null;
    $("quantity").disabled = false;
    $("quantity").placeholder = "Opening Quantity";
    $("saveBtn").textContent = "Add Product";
    $("formContainer").classList.add("hidden");
  }
  window.clearForm = clearForm;

  function editProduct(p) {
    editingId = p.id;
    $("productName").value = p.name;
    $("buyingPrice").value = p.buying_price;
    $("wholesalePrice").value = p.wholesale_price ?? "";
    $("retailPrice").value = p.retail_price;
    $("weight").value = p.weight ?? "";
    $("weightUnit").value = p.weight_unit || "";
    $("company").value = p.company || "";
    $("category").value = p.category || "";
    $("details").value = p.details || "";
    $("quantity").value = p.quantity;
    $("quantity").disabled = true;
    $("quantity").title = "Use Receive or Adjust to change the quantity";
    $("expiryDate").value = p.expiry_date || "";
    $("saveBtn").textContent = "Save Changes";
    $("formContainer").classList.remove("hidden");
    $("formContainer").scrollIntoView({ behavior: "smooth" });
  }

  async function receiveStock(p) {
    const qty = await prompt(`Receive stock: ${p.name}\nCurrent quantity: ${p.quantity}\n\nHow many units received?`);
    if (qty === null) return;
    const n = Number(qty);
    if (!Number.isInteger(n) || n <= 0) { await alert("❌ Enter a whole number above 0."); return; }
    const cost = await prompt(`Buying price per unit for this delivery (Ksh):`, p.buying_price);
    if (cost === null) return;
    const c = Number(cost);
    if (!Number.isFinite(c) || c < 0) { await alert("❌ Enter a valid price."); return; }
    const note = await prompt("Supplier / invoice number (optional):", "");
    try {
      const r = await rpc("receive_stock", { p_product: p.id, p_qty: n, p_unit_cost: c, p_note: note || null });
      await alert(`✅ Stock received.\nNew quantity: ${r.quantity}\nAverage buying price: ${money(r.buying_price)}`);
      await loadProducts();
    } catch (e) { await alert("❌ " + errText(e)); }
  }

  async function adjustStock(p) {
    const qty = await prompt(`Stock take: ${p.name}\nSystem quantity: ${p.quantity}\n\nEnter the quantity you counted:`, p.quantity);
    if (qty === null) return;
    const n = Number(qty);
    if (!Number.isInteger(n) || n < 0) { await alert("❌ Enter a whole number, 0 or more."); return; }
    if (n === p.quantity) return;
    const reason = await prompt(`Change ${p.quantity} → ${n} (${n - p.quantity > 0 ? "+" : ""}${n - p.quantity}).\nReason (e.g. stock take, damaged, expired):`);
    if (!reason) { if (reason !== null) await alert("❌ A reason is required."); return; }
    try {
      await rpc("adjust_stock", { p_product: p.id, p_new_qty: n, p_reason: reason });
      await alert("✅ Stock adjusted.");
      await loadProducts();
    } catch (e) { await alert("❌ " + errText(e)); }
  }

  async function deleteProduct(p) {
    if (!(await confirm(`Are you sure you want to delete "${p.name}"?\n\nPast sales will still show it.`))) return;
    try { await rpc("archive_product", { p_product: p.id }); await loadProducts(); }
    catch (e) { await alert("❌ " + errText(e)); }
  }

  document.addEventListener("click", e => {
    const b = e.target.closest("button[data-act]");
    if (!b) return;
    const p = products.find(x => x.id === Number(b.dataset.id));
    if (!p) return;
    ({ edit: editProduct, receive: receiveStock, adjust: adjustStock, delete: deleteProduct })[b.dataset.act](p);
  });

  window.toggleForm = () => {
    if (editingId) clearForm();
    $("formContainer").classList.toggle("hidden");
  };
  window.filterProducts = renderTable;
  window.sortProducts = renderTable;

  window.proceedToSell = async function () {
    const ids = [...document.querySelectorAll(".sell-check:checked")].map(cb => Number(cb.value));
    if (!ids.length) { await alert("Select at least one product to sell!"); return; }
    sessionStorage.setItem("sellIds", JSON.stringify(ids));
    location.href = "Sell.html";
  };

  window.exportProducts = function () {
    Inv.downloadCSV(`products_${Inv.today()}.csv`, [
      ["Product", "Buying Price", "Wholesale Price", "Retail Price", "Weight", "Unit", "Company", "Category", "Details", "Quantity", "Expiry", "Stock Value (cost)"],
      ...products.map(p => [p.name, p.buying_price, p.wholesale_price ?? "", p.retail_price, p.weight ?? "", p.weight_unit || "",
        p.company || "", p.category || "", p.details || "", p.quantity, p.expiry_date || "", (Number(p.buying_price) * p.quantity).toFixed(2)])
    ]);
  };

  (async () => {
    await Inv.requireAuth(["admin", "super_admin"]);
    await loadProducts();
    sb.channel("stock-products")
      .on("postgres_changes", { event: "*", schema: "public", table: "products" }, Inv.debounce(loadProducts, 400))
      .subscribe();
    window.addEventListener("online", loadProducts);
  })();
})();
