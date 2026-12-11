/* Add many products at once from an Excel (.xlsx) or CSV file.
 * 1 Choose file  →  2 Check the rows  →  3 Save (in batches, through import_products on the server). */
(function () {
  "use strict";
  const { esc, money, qty } = Inv;

  // ---------- the columns ----------
  // key: field; head: text in the template; alias: other headings people use
  const COLS = [
    { key: "name",       head: "Product name",        w: 30, alias: ["name", "product", "item", "item name", "description", "product description"] },
    { key: "unit",       head: "Sold as",             w: 12, alias: ["unit", "base unit", "selling unit", "uom", "unit of measure"] },
    { key: "price",      head: "Selling price",       w: 13, alias: ["price", "retail price", "sale price", "selling price per unit", "sp"] },
    { key: "cost",       head: "Buying price",        w: 13, alias: ["cost", "cost price", "purchase price", "buying price per unit", "bp", "unit cost"] },
    { key: "qty",        head: "Quantity",            w: 10, alias: ["qty", "stock", "quantity in stock", "opening stock", "in stock", "balance"] },
    { key: "expiry",     head: "Expiry date",         w: 13, alias: ["expiry", "expiry date", "exp", "exp date", "expires", "best before"] },
    { key: "pack1",      head: "Pack",                w: 10, alias: ["pack name", "pack 1", "pack1", "packaging", "bigger pack"] },
    { key: "pack1n",     head: "Pieces in pack",      w: 14, alias: ["pack size", "pieces per pack", "units per pack", "in pack", "pack 1 size", "pieces in pack 1", "qty in pack"] },
    { key: "pack1p",     head: "Pack selling price",  w: 17, alias: ["pack price", "pack 1 price", "pack 1 selling price", "price per pack"] },
    { key: "pack2",      head: "Pack 2",              w: 10, alias: ["pack2", "second pack", "pack 2 name"] },
    { key: "pack2n",     head: "Pieces in pack 2",    w: 15, alias: ["pack 2 size", "pieces per pack 2", "units per pack 2"] },
    { key: "pack2p",     head: "Pack 2 selling price",w: 18, alias: ["pack 2 price", "price per pack 2"] },
    { key: "category",   head: "Category",            w: 16, alias: ["group", "department", "type"] },
    { key: "company",    head: "Brand",               w: 14, alias: ["company", "manufacturer", "supplier brand", "make"] },
    { key: "barcode",    head: "Barcode",             w: 16, alias: ["bar code", "ean", "upc"] },
    { key: "sku",        head: "Product code",        w: 13, alias: ["code", "sku", "item code", "product id"] },
    { key: "reorder",    head: "Reorder level",       w: 13, alias: ["reorder", "minimum stock", "min stock", "reorder point"] },
    { key: "wholesale",  head: "Wholesale price",     w: 15, alias: ["wholesale", "trade price"] },
    { key: "vat",        head: "VAT",                 w: 10, alias: ["vat category", "tax", "vat type"] },
    { key: "rx",         head: "Prescription only",   w: 17, alias: ["prescription", "rx", "pom"] },
  ];
  const norm = s => String(s ?? "").toLowerCase().replace(/\*/g, "").replace(/\(.*?\)/g, "").replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();

  const UNIT_WORDS = {
    pcs: ["pc", "pcs", "piece", "pieces", "item", "items", "each", "ea", "unit", "units", "no", "nos", "number"],
    tablet: ["tab", "tabs", "tablet", "tablets"], capsule: ["cap", "caps", "capsule", "capsules"],
    kg: ["kg", "kgs", "kilo", "kilos", "kilogram", "kilograms"], g: ["g", "gm", "gms", "gram", "grams"],
    litre: ["l", "ltr", "ltrs", "litre", "litres", "liter", "liters"], ml: ["ml", "mls", "millilitre", "milliliter"],
    metre: ["m", "metre", "metres", "meter", "meters", "mtr"], bottle: ["bottle", "bottles", "btl"], packet: ["packet", "packets", "pkt", "pkts"],
    sachet: ["sachet", "sachets"], tube: ["tube", "tubes"], vial: ["vial", "vials"], bag: ["bag", "bags"], can: ["can", "cans"],
    tin: ["tin", "tins"], pair: ["pair", "pairs"], roll: ["roll", "rolls"], bar: ["bar", "bars"],
  };
  const UNIT_OF = {};
  Object.entries(UNIT_WORDS).forEach(([k, ws]) => ws.forEach(w => UNIT_OF[w] = k));
  const DECIMAL_UNITS = ["kg", "g", "litre", "ml", "metre"];
  function unitOf(v) {
    const s = norm(v);
    if (!s) return "pcs";
    return UNIT_OF[s] || s.replace(/s$/, "");
  }
  const packLabel = v => { const s = String(v ?? "").trim(); return s ? s.charAt(0).toUpperCase() + s.slice(1) : ""; };

  function num(v) {
    if (v === "" || v == null) return null;
    if (typeof v === "number") return isFinite(v) ? v : NaN;
    const s = String(v).replace(/ksh|kes|sh/ig, "").replace(/[,\s]/g, "");
    if (s === "" || s === "-") return null;
    return /^-?\d*\.?\d+$/.test(s) ? Number(s) : NaN;
  }
  function dateOf(v) {
    if (v === "" || v == null) return null;
    if (typeof v === "number") {                                       // a date typed as a number in a CSV
      if (v > 20000 && v < 80000) return new Date(Math.round((v - 25569) * 86400000)).toISOString().slice(0, 10);
      return "bad";
    }
    let s = String(v).trim(), m;
    if ((m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/))) return iso(+m[1], +m[2], +m[3]);
    if ((m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/))) return iso(m[3].length === 2 ? 2000 + +m[3] : +m[3], +m[2], +m[1]);  // day first
    if ((m = s.match(/^(\d{1,2})[-/.](\d{4})$/))) return iso(+m[2], +m[1], 0);                          // 01/2028 → end of month
    const MON = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
    if ((m = s.toLowerCase().match(/^(\d{1,2})?[\s-]*([a-z]{3})[a-z]*[\s,-]*(\d{2,4})$/))) {
      const mo = MON.indexOf(m[2]) + 1, y = m[3].length === 2 ? 2000 + +m[3] : +m[3];
      if (mo) return iso(y, mo, m[1] ? +m[1] : 0);
    }
    return "bad";
  }
  function iso(y, mo, d) {                       // d = 0 means the last day of the month
    if (mo < 1 || mo > 12 || y < 2000 || y > 2100) return "bad";
    if (!d) return new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10);
    const dt = new Date(Date.UTC(y, mo - 1, d));
    return dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d ? dt.toISOString().slice(0, 10) : "bad";
  }
  const yes = v => /^(y|yes|true|1|rx|x|✓)$/i.test(String(v ?? "").trim());

  // ---------- template ----------
  // A ready Excel file (dropdowns, notes on each heading, an Example sheet and short help) kept with the app.
  function template() {
    const a = document.createElement("a");
    a.href = "./templates/Inventra-products-template.xlsx";
    a.download = "Inventra products template.xlsx";
    document.body.appendChild(a); a.click(); a.remove();
  }
  function save(blob, name) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }

  // ---------- reading the file into rows ----------
  async function readFile(file) {
    const isCSV = /\.(csv|txt)$/i.test(file.name) || file.type === "text/csv";
    if (/\.xls$/i.test(file.name)) throw new Error("Old Excel (.xls) files can't be read. In Excel choose File → Save As → Excel Workbook (.xlsx), then try again.");
    let rows;
    if (isCSV) rows = XLSXLite.readCSV(await file.text());
    else {
      const sheets = await XLSXLite.read(await file.arrayBuffer());
      // the "Products" sheet if there is one; never the template's Example or help sheets
      const hasData = s => s.rows.slice(1).some(r => r.some(v => String(v ?? "").trim() !== ""));
      const usable = sheets.filter(s => !/example|sample|how to|help|instruction/i.test(s.name));
      const sheet = usable.find(s => /^\s*products?\s*$/i.test(s.name)) || usable.find(hasData) || usable[0] || sheets[0];
      rows = sheet ? sheet.rows : [];
    }
    // the heading row: the first row (of the first 10) that has a "name" column
    let hi = -1, map = null;
    for (let i = 0; i < Math.min(10, rows.length) && hi < 0; i++) {
      const m = {};
      (rows[i] || []).forEach((h, ci) => {
        const n = norm(h);
        if (!n) return;
        const c = COLS.find(c => norm(c.head) === n) || COLS.find(c => c.alias.includes(n));
        if (c && m[c.key] == null) m[c.key] = ci;
      });
      if (m.name != null && (m.price != null || m.qty != null)) { hi = i; map = m; }
    }
    if (hi < 0) throw new Error("Could not find the column headings. The first row needs at least “Product name” and “Selling price”. Download the template to see the layout.");
    const headings = rows[hi];
    const data = [];
    for (let i = hi + 1; i < rows.length; i++) {
      const r = rows[i] || [];
      if (!r.some(v => String(v ?? "").trim() !== "")) continue;            // empty line
      const get = k => map[k] == null ? "" : r[map[k]];
      data.push({ line: i + 1, raw: r, get });
    }
    return { headings, data, map };
  }

  /** Turn one line of the file into what the server needs, and list anything wrong with it. */
  function checkRow(d, seen, existing) {
    const g = k => { const v = d.get(k); return typeof v === "string" ? v.trim() : v; };
    const p = [], row = { row: d.line };
    row.name = String(g("name") ?? "").trim().replace(/\s+/g, " ");
    row.base_unit = unitOf(g("unit"));
    const price = num(g("price")), cost = num(g("cost")), q = num(g("qty"));
    if (!row.name) p.push("Product name missing");
    if (price == null) p.push("Selling price missing"); else if (isNaN(price) || price < 0) p.push("Selling price is not a number");
    if (cost != null && (isNaN(cost) || cost < 0)) p.push("Buying price is not a number");
    if (q != null && (isNaN(q) || q < 0)) p.push("Quantity is not a number");
    row.price = price != null && !isNaN(price) ? String(price) : "";
    row.cost = cost != null && !isNaN(cost) ? String(cost) : "";
    row.qty = q != null && !isNaN(q) ? String(q) : "";
    if (q > 0 && cost == null) p.push("Buying price missing");
    if (q > 0 && !DECIMAL_UNITS.includes(row.base_unit) && Math.abs(q - Math.round(q)) > 1e-9) p.push(`Quantity must be whole ${row.base_unit}`);
    const ex = dateOf(g("expiry"));
    if (ex === "bad") p.push("Expiry date not understood (use 31/12/2027)");
    else if (ex && ex < Inv.today()) p.push("Already expired");
    else if (ex) row.expiry_date = ex;

    row.packs = [];
    for (const [nk, ck, pk] of [["pack1", "pack1n", "pack1p"], ["pack2", "pack2n", "pack2p"]]) {
      const name = packLabel(g(nk)), n = num(g(ck)), pp = num(g(pk));
      if (!name && n == null && pp == null) continue;
      if (!name) { p.push("Pack name missing"); continue; }
      if (n == null || isNaN(n) || n <= 1) { p.push(`Pieces in ${name} missing`); continue; }
      if (pp != null && (isNaN(pp) || pp < 0)) { p.push(`${name} price is not a number`); continue; }
      if (row.packs.some(x => x.name.toLowerCase() === name.toLowerCase())) { p.push(`${name} is listed twice`); continue; }
      row.packs.push({ name, factor: String(n), price: String(pp ?? Math.round(n * (price || 0) * 100) / 100), auto: pp == null });
    }
    const w = num(g("wholesale"));
    if (w != null && !isNaN(w)) row.wholesale_price = String(w);
    const ro = num(g("reorder"));
    if (ro != null && !isNaN(ro) && ro >= 0) row.reorder_level = String(ro);
    ["category", "company", "barcode", "sku"].forEach(k => { const v = String(g(k) ?? "").trim(); if (v) row[k] = typeof d.get(k) === "number" && k === "barcode" ? String(BigInt(Math.round(d.get(k)))) : v; });
    const vat = norm(g("vat"));
    if (vat) {
      const v = /^(std|standard|16|vatable|yes|y)/.test(vat) ? "standard" : /^(zero|0|zero rated)/.test(vat) ? "zero" : /^(exempt|ex|e|no|n)/.test(vat) ? "exempt" : null;
      if (v) row.vat_category = v; else p.push("VAT must be standard, zero or exempt");
    }
    if (String(g("rx") ?? "").trim()) row.prescription_only = yes(g("rx"));
    if (DECIMAL_UNITS.includes(row.base_unit)) row.allow_decimal = true;

    const key = row.name.toLowerCase();
    if (row.name && seen.has(key)) p.push(`Same name as row ${seen.get(key)}`);
    else if (row.name) seen.set(key, d.line);
    if (row.barcode && seen.has("bc:" + row.barcode)) p.push(`Same barcode as row ${seen.get("bc:" + row.barcode)}`);
    else if (row.barcode) seen.set("bc:" + row.barcode, d.line);

    const exists = !p.length && (existing.names.has(key) || (row.sku && existing.skus.has(row.sku.toLowerCase())) || (row.barcode && existing.barcodes.has(row.barcode)));
    return { line: d.line, raw: d.raw, row, problems: p, exists };
  }

  // ---------- the dialog ----------
  function open(products, onDone) {
    const existing = {
      names: new Set(products.map(x => x.name.trim().toLowerCase())),
      skus: new Set(products.map(x => (x.sku || "").toLowerCase()).filter(Boolean)),
      barcodes: new Set(products.flatMap(x => (x.units || []).map(u => u.barcode)).filter(Boolean)),
    };
    const pn = Inv.panel("Add many products", `<div class="imp"><div class="imp-body"></div></div>`, { wide: true });
    pn.el.querySelector(".inv-dialog").classList.add("imp-dialog");
    const body = pn.el.querySelector(".imp-body");
    let file = null, parsed = null, checked = [], mode = "skip", view = "all";

    function stepChoose(err) {
      body.innerHTML = `
        <div class="imp-steps">
          <div class="imp-step">
            <span class="imp-num">1</span>
            <div><b>Get the template</b><span>Type your products in it and save.</span></div>
            <button type="button" class="btn btn-secondary btn-lg" id="impTpl"><i class="ti ti-download"></i>Download template</button>
          </div>
          <div class="imp-step">
            <span class="imp-num">2</span>
            <div><b>Choose the filled file</b><span>.xlsx or .csv</span></div>
          </div>
        </div>
        <label class="drop" tabindex="0">
          <input type="file" accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv" hidden>
          <i class="ti ti-file-upload" aria-hidden="true"></i>
          <b>Choose Excel file</b>
          <span>or drop it here</span>
        </label>
        ${err ? `<p class="wz-error">${esc(err)}</p>` : ""}`;
      const drop = body.querySelector(".drop"), input = drop.querySelector("input");
      input.onchange = () => input.files[0] && load(input.files[0]);
      drop.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); input.click(); } });
      ["dragenter", "dragover"].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add("over"); }));
      ["dragleave", "drop"].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove("over"); }));
      drop.addEventListener("drop", e => e.dataTransfer.files[0] && load(e.dataTransfer.files[0]));
      body.querySelector("#impTpl").onclick = template;
    }

    async function load(f) {
      file = f;
      body.innerHTML = `<div class="empty-state">Reading ${esc(f.name)}…</div>`;
      try {
        parsed = await readFile(f);
        if (!parsed.data.length) throw new Error("No products found. Type them on the “Products” sheet under the headings, save, and try again.");
        if (parsed.data.length > 5000) throw new Error("The file has more than 5,000 products. Split it into smaller files.");
        const seen = new Map();
        checked = parsed.data.map(d => checkRow(d, seen, existing));
        view = checked.some(c => c.problems.length) ? "problems" : "all";
        stepCheck();
      } catch (e) { stepChoose(e.message || String(e)); }
    }

    function stepCheck() {
      const ok = checked.filter(c => !c.problems.length), bad = checked.filter(c => c.problems.length), ex = ok.filter(c => c.exists);
      const willSave = mode === "skip" ? ok.length - ex.length : ok.length;
      const list = view === "problems" ? bad : view === "exists" ? ex : checked;
      const shown = list.slice(0, 300);
      body.innerHTML = `
        <div class="imp-file"><i class="ti ti-file-spreadsheet"></i><b>${esc(file.name)}</b> <span>${checked.length} rows</span>
          <button type="button" class="btn btn-ghost btn-sm" id="impOther">Choose another file</button></div>
        <div class="stiles">
          <button type="button" class="stile ${view === "all" ? "on" : ""}" data-v="all"><i class="ti ti-circle-check" style="color:var(--green)"></i><b>${ok.length - ex.length}</b><span>New</span></button>
          ${ex.length ? `<button type="button" class="stile t-soon ${view === "exists" ? "on" : ""}" data-v="exists"><i class="ti ti-refresh"></i><b>${ex.length}</b><span>Already in list</span></button>` : ""}
          ${bad.length ? `<button type="button" class="stile t-out ${view === "problems" ? "on" : ""}" data-v="problems"><i class="ti ti-alert-triangle"></i><b>${bad.length}</b><span>Problems</span></button>` : ""}
        </div>
        ${ex.length ? `<div class="imp-mode"><span>Already in list:</span>
          <div class="seg" role="group">
            <button type="button" data-mode="skip" aria-pressed="${mode === "skip"}">Skip them</button>
            <button type="button" data-mode="update" aria-pressed="${mode === "update"}">Update prices and add quantity</button></div></div>` : ""}
        ${bad.length ? `<p class="hint">Rows with problems will be skipped.</p>` : ""}
        ${checked.some(c => Number(c.row.qty) > 0) ? `<p class="imp-where">Stock goes to <b>${esc(Inv.branchName(Inv.branchId))}</b></p>` : ""}
        <div class="table-wrap imp-table"><table>
          <thead><tr><th>Row</th><th>Product</th><th>Sold as</th><th>Selling price</th><th>Buying price</th><th>Quantity</th><th>Packs</th><th>Expiry</th><th></th></tr></thead>
          <tbody>${shown.map(c => `<tr class="${c.problems.length ? "bad" : c.exists ? "exists" : ""}">
            <td>${c.line}</td><td><b>${esc(c.row.name || "—")}</b>${c.row.category ? `<br><small>${esc(c.row.category)}</small>` : ""}</td>
            <td>${esc(c.row.base_unit)}</td><td>${c.row.price !== "" ? money(c.row.price) : "—"}</td><td>${c.row.cost !== "" ? money(c.row.cost) : "—"}</td>
            <td>${c.row.qty !== "" ? esc(qty(c.row.qty)) : "—"}</td>
            <td>${c.row.packs.map(p => `${esc(p.name)} ${esc(qty(p.factor))} · ${money(p.price)}`).join("<br>") || "—"}</td>
            <td class="nowrap">${esc(c.row.expiry_date ? c.row.expiry_date.split("-").reverse().join("/") : "—")}</td>
            <td>${c.problems.length ? `<span class="imp-bad">${c.problems.map(esc).join("<br>")}</span>` : c.exists ? `<span class="imp-ex">${mode === "skip" ? "Skip" : "Update"}</span>` : `<span class="imp-ok">Ready</span>`}</td></tr>`).join("")
            || `<tr><td colspan="9" class="no-data">Nothing here.</td></tr>`}</tbody></table></div>
        ${list.length > shown.length ? `<p class="hint">Showing the first 300 of ${list.length}.</p>` : ""}
        <div class="wz-nav">
          <button type="button" class="btn btn-secondary btn-lg" id="impCancel">Cancel</button>
          <button type="button" class="btn btn-primary btn-lg" id="impGo" ${willSave ? "" : "disabled"}><i class="ti ti-upload"></i>Import ${willSave} product${willSave === 1 ? "" : "s"}</button>
        </div>`;
      body.querySelector("#impOther").onclick = () => stepChoose();
      body.querySelector("#impCancel").onclick = pn.close;
      body.querySelectorAll(".stile[data-v]").forEach(b => b.onclick = () => { view = b.dataset.v; stepCheck(); });
      body.querySelectorAll(".imp-mode [data-mode]").forEach(b => b.onclick = () => { mode = b.dataset.mode; stepCheck(); });
      body.querySelector("#impGo").onclick = () => run(ok.filter(c => mode === "update" || !c.exists));
    }

    async function run(todo) {
      const results = new Map();                         // line → {status, message}
      const total = todo.length;
      let stopped = null;
      const draw = done => {
        body.innerHTML = `<div class="imp-progress">
          <p class="q big">Saving ${done} of ${total}…</p>
          <div class="bar"><span style="width:${Math.round(done / total * 100)}%"></span></div>
          <p class="hint">Keep this window open.</p></div>`;
      };
      draw(0);
      const SIZE = 50;
      for (let i = 0; i < todo.length; i += SIZE) {
        const batch = todo.slice(i, i + SIZE);
        try {
          const res = await Inv.rpc("import_products", { p: { branch_id: Inv.branchId, mode, rows: batch.map(c => c.row) } });
          (res || []).forEach(r => results.set(Number(r.row), r));
        } catch (e) {
          stopped = Inv.isNetworkError(e) ? "The internet connection was lost." : Inv.errText(e);
          break;
        }
        draw(Math.min(i + SIZE, total));
      }
      finish(todo, results, stopped);
    }

    function finish(todo, results, stopped) {
      const by = s => [...results.values()].filter(r => r.status === s).length;
      const failed = todo.filter(c => results.get(c.line)?.status === "error");
      const notSent = todo.filter(c => !results.has(c.line));
      const fileProblems = checked.filter(c => c.problems.length);
      const problemRows = [...fileProblems.map(c => [c, c.problems.join("; ")]), ...failed.map(c => [c, results.get(c.line).message])];
      body.innerHTML = `
        <div class="imp-done">
          <i class="ti ${stopped ? "ti-alert-triangle" : "ti-circle-check"}" aria-hidden="true"></i>
          <p class="q big">${stopped ? "Import stopped" : "Import finished"}</p>
          ${stopped ? `<p class="wz-error">${esc(stopped)}</p>` : ""}
          <ul class="imp-sum">
            ${by("added") ? `<li class="ok"><b>${by("added")}</b> added</li>` : ""}
            ${by("updated") ? `<li class="ok"><b>${by("updated")}</b> updated</li>` : ""}
            ${by("skipped") ? `<li><b>${by("skipped")}</b> skipped (already in list)</li>` : ""}
            ${problemRows.length ? `<li class="bad"><b>${problemRows.length}</b> not saved</li>` : ""}
            ${notSent.length ? `<li class="bad"><b>${notSent.length}</b> not sent yet</li>` : ""}
          </ul>
          ${failed.length ? `<div class="table-wrap imp-table small"><table><thead><tr><th>Row</th><th>Product</th><th>Problem</th></tr></thead><tbody>
            ${failed.slice(0, 50).map(c => `<tr class="bad"><td>${c.line}</td><td>${esc(c.row.name)}</td><td>${esc(results.get(c.line).message)}</td></tr>`).join("")}</tbody></table></div>` : ""}
        </div>
        <div class="wz-nav">
          ${problemRows.length ? `<button type="button" class="btn btn-secondary" id="impErr"><i class="ti ti-download"></i>Download rows not saved</button>` : "<span></span>"}
          <div style="display:flex;gap:8px">
            ${notSent.length ? `<button type="button" class="btn btn-secondary btn-lg" id="impRetry"><i class="ti ti-refresh"></i>Try again</button>` : ""}
            <button type="button" class="btn btn-primary btn-lg" id="impDone">Done</button></div>
        </div>`;
      body.querySelector("#impDone").onclick = pn.close;
      body.querySelector("#impRetry")?.addEventListener("click", () => run(notSent));
      body.querySelector("#impErr")?.addEventListener("click", () => {
        const head = [...(parsed.headings || []).map(h => String(h ?? "")), "Problem"];
        const rows = problemRows.sort((a, b) => a[0].line - b[0].line).map(([c, msg]) => {
          const r = Array.from({ length: head.length - 1 }, (_, i) => c.raw[i] ?? "");
          return [...r, msg];
        });
        save(XLSXLite.write([{ name: "Not saved", rows: [head, ...rows], widths: head.map((_, i) => i === head.length - 1 ? 45 : 16) }]),
             "Inventra products not saved.xlsx");
      });
      onDone?.();
    }

    stepChoose();
  }

  Inv.importProducts = open;
  Inv.importTemplate = template;
})();
