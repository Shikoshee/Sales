/* Simple stock screens shared by the manager and cashier stock pages:
 *  - stock cards that say in plain words (and with a coloured sign) whether there is enough
 *  - a step-by-step "Add product" helper with pictures, big buttons and few words
 *  - friendly "Add stock" and "Count stock" dialogs that count in boxes, strips, pieces …
 * Everything still goes through the same secure database functions (save_product,
 * receive_stock, adjust_stock), so the rules and calculations are unchanged. */
(function () {
  "use strict";
  const { esc, money, qty } = Inv;

  // ---------- words and pictures for units ----------
  const UNIT_ICON = {
    tablet: "ti-pill", capsule: "ti-capsule", bottle: "ti-bottle", tube: "ti-brush", sachet: "ti-ticket", vial: "ti-vaccine-bottle",
    pcs: "ti-square-rounded", piece: "ti-square-rounded", kg: "ti-scale", g: "ti-scale", litre: "ti-droplet", ml: "ti-droplet",
    packet: "ti-package", bag: "ti-shopping-bag", bar: "ti-rectangle", can: "ti-cylinder", tin: "ti-cylinder", pair: "ti-shoe",
    metre: "ti-ruler", box: "ti-box", strip: "ti-layout-rows", crate: "ti-grid-dots", carton: "ti-package", dozen: "ti-egg",
    bale: "ti-stack-2", tray: "ti-layout-grid", jerrycan: "ti-bucket", roll: "ti-toilet-paper", sack: "ti-shopping-bag", card: "ti-cards",
  };
  const UNIT_LABEL = { pcs: "Piece", kg: "Kilo", g: "Gram", ml: "ml", litre: "Litre", metre: "Metre" };
  const DECIMAL_UNITS = ["kg", "g", "litre", "ml", "metre"];
  const iconFor = n => UNIT_ICON[String(n || "").toLowerCase()] || "ti-box";
  const label = n => UNIT_LABEL[String(n || "").toLowerCase()] || (String(n || "").charAt(0).toUpperCase() + String(n || "").slice(1));
  // "Box" → "Boxes", "Tablet" → "Tablets"; short measures (ml, g) stay as they are
  function plural(n, count) {
    const l = label(n);
    if (Number(count) === 1 || !/[a-z]$/i.test(l) || /^(ml|g|mg|l|kg)$/i.test(l) || /\d/.test(l)) return l;
    if (/(s|x|z|ch|sh)$/i.test(l)) return l + "es";
    if (/[^aeiou]y$/i.test(l)) return l.slice(0, -1) + "ies";
    return l + "s";
  }

  const SMALL_UNITS = {
    chemist: ["tablet", "capsule", "bottle", "tube", "sachet", "vial", "pcs", "ml"],
    agrovet: ["pcs", "kg", "litre", "packet", "bottle", "sachet", "bag", "can"],
    hardware: ["pcs", "kg", "metre", "bag", "litre", "tin", "pair", "roll"],
  };
  const PACKS = {
    chemist: ["box", "strip", "packet", "carton", "bottle", "card"],
    agrovet: ["bag", "carton", "packet", "crate", "box", "jerrycan"],
    hardware: ["box", "carton", "bag", "roll", "packet", "bale"],
  };
  const DEFAULT_SMALL = ["pcs", "packet", "kg", "litre", "bottle", "bar", "can", "bag"];
  const DEFAULT_PACKS = ["box", "carton", "crate", "dozen", "packet", "bale", "tray", "bag"];
  const bizType = () => Inv.business?.business_type || "general";

  // ---------- status of a product, in plain words ----------
  function status(p, forCashier) {
    const have = Number(forCashier ? p.sellable : p.quantity), reorder = Number(p.reorder_level) || 0;
    const days = Inv.daysUntil(p.next_expiry);
    if (have <= 0 && Number(p.expired_qty) <= 0) return { key: "out", icon: "ti-circle-x", word: "Finished", tip: "" };
    if (Number(p.expired_qty) > 0) return { key: "expired", icon: "ti-alert-octagon", word: "Expired items", tip: forCashier ? "Tell the manager" : "" };
    if (have <= (reorder > 0 ? reorder : 5)) return { key: "low", icon: "ti-alert-triangle", word: "Running low", tip: "" };
    if (days != null && days <= 90) return { key: "soon", icon: "ti-clock-exclamation", word: "Expires soon", tip: prettyDate(p.next_expiry) };
    return { key: "ok", icon: "ti-circle-check", word: "Enough", tip: "" };
  }
  function prettyDate(d) {
    if (!d) return "";
    try { return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(d + "T00:00:00Z")); }
    catch (_) { return d; }
  }
  // "2 Box, 3 Strip and 5 Tablet" — or just "235 Tablet" when there are no packs
  function haveWords(p, amount) {
    const n = Number(amount);
    if (!(n > 0)) return "None";
    const br = Inv.packBreakdown(p, n);
    return br ? br.split(" + ").map(s => s.replace(/^(\S+) (.*)$/, (_, a, b) => `${a} ${plural(b, a)}`)).join(", ") : `${qty(n)} ${plural(p.base_unit, n)}`;
  }

  /** One product as a simple card. opts: {manager, multiBranch} */
  function card(p, opts = {}) {
    const st = status(p, !opts.manager), amount = opts.manager ? p.quantity : p.sellable;
    const units = [...(p.units || [])].sort((a, b) => a.factor - b.factor);
    const canSell = Number(p.sellable) > 0;
    return `
    <article class="pcard st-${st.key}" data-id="${p.id}">
      <div class="pcard-sign" aria-hidden="true"><i class="ti ${st.icon}"></i></div>
      <div class="pcard-main">
        <h3>${esc(p.name)}${p.prescription_only ? ' <span class="rx" title="Needs a prescription">Rx</span>' : ""}</h3>
        ${p.category || p.company ? `<div class="pcard-sub">${esc([p.category, p.company].filter(Boolean).join(" · "))}</div>` : ""}
        <div class="pcard-have"><span class="pcard-have-label">In stock:</span> <b>${esc(haveWords(p, amount))}</b>
          ${Inv.packBreakdown(p, amount) ? `<small>(${esc(qty(amount))} ${esc(plural(p.base_unit, amount))})</small>` : ""}</div>
        <div class="pcard-state"><b>${esc(st.word)}</b>${st.tip ? ` <span>${esc(st.tip)}</span>` : ""}</div>
        <div class="pcard-prices">${units.map(u => `<span class="price-pill"><i class="ti ${iconFor(u.name)}" aria-hidden="true"></i>
          1 ${esc(label(u.name))}${u.is_base ? "" : ` <small>(${esc(qty(u.factor))})</small>`} <b>${money(u.retail_price)}</b></span>`).join("")}</div>
      </div>
      <div class="pcard-actions">
        ${opts.manager ? `
          <button class="btn btn-primary" data-act="receive" data-id="${p.id}"><i class="ti ti-plus"></i>Add stock</button>
          <button class="btn btn-secondary" data-act="adjust" data-id="${p.id}"><i class="ti ti-list-check"></i>Count</button>
          <button class="btn btn-secondary" data-act="edit" data-id="${p.id}"><i class="ti ti-pencil"></i>Edit</button>
          <details class="more"><summary class="btn btn-ghost" aria-label="More for ${esc(p.name)}"><i class="ti ti-dots"></i>More</summary>
            <div class="more-menu">
              ${canSell ? `<button data-act="sell" data-id="${p.id}">Sell this</button>` : ""}
              <button data-act="batches" data-id="${p.id}">Batches and expiry dates</button>
              ${opts.multiBranch ? `<button data-act="transfer" data-id="${p.id}">Send to another branch</button>` : ""}
              <button data-act="history" data-id="${p.id}">What happened to this stock</button>
              <button data-act="delete" data-id="${p.id}" class="danger">Delete product</button>
            </div></details>`
        : `<button class="btn btn-primary" data-act="sell" data-id="${p.id}" ${canSell ? "" : "disabled"}><i class="ti ti-shopping-cart"></i>Sell</button>`}
      </div>
    </article>`;
  }

  /** The big filter tiles above the list. Returns html; tiles carry data-view. */
  function summaryTiles(products, current, forCashier) {
    const count = k => products.filter(p => status(p, forCashier).key === k).length;
    const tiles = [
      { view: "", icon: "ti-box", word: "All products", n: products.length, cls: "" },
      { view: "low", icon: "ti-alert-triangle", word: "Running low", n: count("low"), cls: "t-low" },
      { view: "out", icon: "ti-circle-x", word: "Finished", n: count("out"), cls: "t-out" },
      { view: "expiring", icon: "ti-clock-exclamation", word: "Expires soon", n: count("soon"), cls: "t-soon" },
      { view: "expired", icon: "ti-alert-octagon", word: "Expired items", n: count("expired"), cls: "t-expired" },
    ];
    return tiles.filter(t => t.view === "" || t.n > 0 || t.view === "low").map(t => `
      <button type="button" class="stile ${t.cls} ${current === t.view ? "on" : ""}" data-view="${t.view}" aria-pressed="${current === t.view}">
        <i class="ti ${t.icon}" aria-hidden="true"></i><b>${t.n}</b><span>${esc(t.word)}</span></button>`).join("");
  }
  /** Same groups as the tiles, for filtering. */
  function matchesView(p, view, forCashier) {
    if (!view) return true;
    const k = status(p, forCashier).key;
    return view === "low" ? k === "low" : view === "out" ? k === "out" : view === "expiring" ? k === "soon"
         : view === "expired" ? Number(p.expired_qty) > 0 : view === "rx" ? !!p.prescription_only : true;
  }

  // ---------- small building blocks ----------
  const tiles = (name, list, current, extra = "") => `<div class="pick-tiles" role="radiogroup" data-pick="${name}">
    ${list.map(v => `<button type="button" class="pick ${v === current ? "on" : ""}" role="radio" aria-checked="${v === current}" data-v="${esc(v)}">
      <i class="ti ${iconFor(v)}" aria-hidden="true"></i><span>${esc(label(v))}</span></button>`).join("")}${extra}</div>`;
  const stepper = (cls, value, step = 1) => `<div class="stepper">
      <button type="button" class="st-minus" aria-label="Less">−</button>
      <input type="number" class="${cls}" min="0" step="${step === "any" ? "any" : step}" inputmode="decimal" value="${esc(value ?? "")}">
      <button type="button" class="st-plus" aria-label="More">+</button></div>`;
  const moneyBox = (cls, value, ph = "0") => `<div class="money-box"><span>${esc(Inv.business?.currency === "KES" || !Inv.business?.currency ? "Ksh" : Inv.business.currency)}</span>
      <input type="number" class="${cls}" min="0" step="0.01" inputmode="decimal" value="${esc(value ?? "")}" placeholder="${esc(ph)}"></div>`;
  const yesNo = (name, yes) => `<div class="yes-no" data-yn="${name}">
      <button type="button" class="yn ${yes === true ? "on" : ""}" data-v="yes"><i class="ti ti-check"></i>Yes</button>
      <button type="button" class="yn ${yes === false ? "on" : ""}" data-v="no"><i class="ti ti-x"></i>No</button></div>`;

  function wireCommon(root) {
    root.addEventListener("click", e => {
      const s = e.target.closest(".st-minus, .st-plus");
      if (s) {
        const inp = s.parentElement.querySelector("input");
        const stepAny = inp.step === "any";
        const cur = Number(inp.value) || 0, d = stepAny && cur % 1 !== 0 ? 0.5 : 1;
        inp.value = Math.max(0, Math.round((cur + (s.classList.contains("st-plus") ? d : -d)) * 1000) / 1000);
        inp.dispatchEvent(new Event("input", { bubbles: true }));
        return;
      }
      const t = e.target.closest(".pick");
      if (t) {
        const g = t.closest(".pick-tiles");
        g.querySelectorAll(".pick").forEach(b => { b.classList.toggle("on", b === t); b.setAttribute("aria-checked", String(b === t)); });
        g.dispatchEvent(new CustomEvent("pick", { bubbles: true, detail: t.dataset.v }));
        return;
      }
      const y = e.target.closest(".yn");
      if (y) {
        const g = y.closest(".yes-no");
        g.querySelectorAll(".yn").forEach(b => b.classList.toggle("on", b === y));
        g.dispatchEvent(new CustomEvent("yn", { bubbles: true, detail: y.dataset.v === "yes" }));
      }
    });
  }
  const picked = g => g?.querySelector(".pick.on")?.dataset.v || "";
  const ynVal = g => { const b = g?.querySelector(".yn.on"); return b ? b.dataset.v === "yes" : null; };

  // ---------- Add / edit product: ONE short screen ----------
  // Name, what it is sold as, selling price, buying price, how many you have. That's all.
  // Packs (Box, Strip …) and the rest are optional and stay folded away until asked for.
  /** opts: {products (for groups), onSaved(product)} */
  function productWizard(p, opts = {}) {
    const isNew = !p, biz = Inv.business || {}, type = bizType();
    const small = SMALL_UNITS[type] || DEFAULT_SMALL, packList = PACKS[type] || DEFAULT_PACKS;
    const base = p ? (p.units || []).find(u => u.is_base) || {} : {};
    const packs = p ? (p.units || []).filter(u => !u.is_base).sort((a, b) => a.factor - b.factor) : [];
    const baseName = p?.base_unit || small[0];
    // once a product has stock, what it is counted in stays fixed, so quantities keep their meaning
    const baseLocked = !isNew && Number(p.quantity) > 0;
    const smallTiles = baseLocked ? [baseName] : small.includes(baseName) ? small : [...small, baseName];
    const cats = [...new Set((opts.products || []).map(x => x.category).filter(Boolean))].sort();
    const expiryNeeded = ["chemist", "agrovet"].includes(type);
    let packSeq = 0;

    const packRow = (u = {}) => `<div class="pack-row" data-uid="${u.id || ""}" data-k="k${++packSeq}">
        <div><label class="qlabel">Pack</label>
          <select class="pack-name big-select">
            ${[...new Set([...packList.map(label), ...(u.name ? [u.name] : [])])].map(n => `<option ${n === u.name ? "selected" : ""}>${esc(n)}</option>`).join("")}
            <option value="__other">Other…</option></select>
          <input class="pack-other big-select hidden" placeholder="Pack name" maxlength="40"></div>
        <div><label class="qlabel"><span class="bnp">${esc(plural(baseName, 2))}</span> in 1 <span class="pn">${esc(u.name || label(packList[0]))}</span></label>
          <input type="number" class="pack-factor big-select" min="2" step="any" inputmode="decimal" value="${esc(u.factor != null ? qty(u.factor) : "")}"></div>
        <div><label class="qlabel">Selling price <small>(1 <span class="pn">${esc(u.name || label(packList[0]))}</span>)</small></label>
          ${moneyBox("pack-price", u.retail_price)}</div>
        <button type="button" class="pack-del" aria-label="Remove pack" title="Remove pack"><i class="ti ti-trash"></i><span>Remove</span></button>
        <input type="hidden" class="pack-whole" value="${esc(u.wholesale_price ?? "")}">
        <input type="hidden" class="pack-barcode" value="${esc(u.barcode || "")}">
      </div>`;

    const html = `<form class="qform" novalidate>
      <label class="qlabel" for="wzName">Product name</label>
      <input class="big-input" id="wzName" value="${esc(p?.name || "")}" maxlength="150" autocomplete="off">

      <div class="qlabel">Sold as</div>
      ${tiles("base", smallTiles, baseName)}

      <div class="qrow">
        <div><label class="qlabel" for="wzPrice">Selling price <small>(1 <span class="bn">${esc(label(baseName))}</span>)</small></label>
          ${moneyBox("base-price", base.retail_price).replace('class="base-price"', 'class="base-price" id="wzPrice"')}</div>
        ${isNew ? `<div><label class="qlabel" for="wzCost">Buying price <small>(1 <span class="bn">${esc(label(baseName))}</span>)</small></label>
          ${moneyBox("open-cost", "").replace('class="open-cost"', 'class="open-cost" id="wzCost"')}</div>` : ""}
      </div>

      ${isNew ? `<div class="qrow">
        <div><label class="qlabel">Quantity <small>(<span class="bnp">${esc(plural(baseName, 2))}</span>)</small></label>
          ${stepper("open-qty", "", "any")}<div class="hint" id="wzQtyHint"></div></div>
        <div id="wzExpiry"><label class="qlabel" for="wzExpDate">Expiry date</label>
          <input type="date" class="big-input" id="wzExpDate"></div>
      </div>` : ""}

      <div id="wzPacks">${packs.map(packRow).join("")}</div>
      <button type="button" class="btn btn-secondary" id="wzAddPack"><i class="ti ti-box"></i>Add pack (Box, Strip…)</button>

      <details class="wz-more">
        <summary><i class="ti ti-adjustments"></i>More options</summary>
        <div class="form-grid">
          <div class="field full"><label>Barcode</label><input id="wzBarcode" value="${esc(base.barcode || "")}" autocomplete="off"></div>
          <div class="field"><label>Category</label><input id="wxCategory" value="${esc(p?.category || "")}" list="wxCatList"></div>
          <div class="field"><label>Brand</label><input id="wxCompany" value="${esc(p?.company || "")}"></div>
          <div class="field"><label>Product code</label><input id="wxSku" value="${esc(p?.sku || "")}" maxlength="60"></div>
          <div class="field"><label>Size</label><div style="display:flex;gap:6px"><input id="wxWeight" type="number" min="0" step="any" value="${esc(p?.weight ?? "")}">
            <select id="wxWeightUnit">${["", "mg", "g", "kg", "ml", "l", "pcs"].map(x => `<option ${x === (p?.weight_unit || "") ? "selected" : ""}>${x}</option>`).join("")}</select></div></div>
          <div class="field"><label>Reorder level</label><input id="wxReorder" type="number" min="0" step="any" value="${esc(p?.reorder_level ?? 0)}"></div>
          <div class="field"><label>VAT</label><select id="wxVat">
            <option value="standard" ${(p?.vat_category || (biz.vat_registered ? "standard" : "exempt")) === "standard" ? "selected" : ""}>Standard rate (${esc(qty(biz.standard_vat_rate || 16))}%)</option>
            <option value="zero" ${p?.vat_category === "zero" ? "selected" : ""}>Zero-rated (0%)</option>
            <option value="exempt" ${(p?.vat_category || (biz.vat_registered ? "standard" : "exempt")) === "exempt" ? "selected" : ""}>Exempt</option></select></div>
          <div class="field full"><label>Details</label><input id="wxDetails" value="${esc(p?.details || "")}"></div>
          <div class="field full check-list">
            <label><input type="checkbox" id="wxDecimal" ${p ? (p.allow_decimal ? "checked" : "") : (DECIMAL_UNITS.includes(baseName) ? "checked" : "")}> Sell part amounts (½ kg)</label>
            <label><input type="checkbox" id="wxExpiry" ${p ? (p.track_expiry ? "checked" : "") : (expiryNeeded ? "checked" : "")}> Has expiry date</label>
            ${type === "chemist" || p?.prescription_only ? `<label><input type="checkbox" id="wxRx" ${p?.prescription_only ? "checked" : ""}> Prescription only (Rx)</label>` : ""}
            <label class="${baseLocked ? "hidden" : ""}"><input type="checkbox" id="wxOtherUnit"> Other unit</label>
            <input id="wzBaseOther" class="hidden" placeholder="Unit name" maxlength="30">
          </div>
        </div>
        <div id="wxUnits"></div>
        <datalist id="wxCatList">${cats.map(c => `<option value="${esc(c)}">`).join("")}</datalist>
      </details>

      <p class="wz-error" role="alert"></p>
      <div class="wz-nav one"><button type="submit" class="btn btn-primary btn-lg" id="wzSave"><i class="ti ti-check"></i>${isNew ? "Save product" : "Save changes"}</button></div>
    </form>`;

    const pn = Inv.panel(isNew ? "Add a product" : `Edit — ${p.name}`, html, { wide: true });
    const f = pn.el.querySelector("form"), $ = s => f.querySelector(s), $$ = s => [...f.querySelectorAll(s)];
    pn.el.querySelector(".inv-dialog").classList.add("wz-dialog");
    wireCommon(f);

    const baseUnitName = () => $("#wxOtherUnit").checked && $("#wzBaseOther").value.trim() ? $("#wzBaseOther").value.trim().toLowerCase() : picked($('[data-pick="base"]'));
    const packName = r => { const v = r.querySelector(".pack-name").value; return label(v === "__other" ? r.querySelector(".pack-other").value.trim() : v); };
    function units() {
      const wb = f.querySelector('[data-w="base"]');
      const list = [{ id: base.id || null, is_base: true, name: baseUnitName(), factor: 1, barcode: $("#wzBarcode").value.trim(),
                      retail_price: $(".base-price").value.trim(), wholesale_price: wb ? wb.value.trim() : (base.wholesale_price ?? null) }];
      $$(".pack-row").forEach(r => list.push({
        id: r.dataset.uid || null, is_base: false, key: r.dataset.k, name: packName(r), factor: r.querySelector(".pack-factor").value.trim(),
        retail_price: r.querySelector(".pack-price").value.trim(),
        barcode: (f.querySelector(`[data-pb="${r.dataset.k}"]`)?.value ?? r.querySelector(".pack-barcode").value).trim(),
        wholesale_price: (f.querySelector(`[data-w="${r.dataset.k}"]`)?.value ?? r.querySelector(".pack-whole").value).trim() }));
      return list.map(u => ({ ...u, wholesale_price: u.wholesale_price === "" ? null : u.wholesale_price }));
    }

    function refresh() {
      const b = baseUnitName() || "item";
      $$(".bn").forEach(s => s.textContent = label(b));
      $$(".bnp").forEach(s => s.textContent = plural(b, 2));
      $("#wzBaseOther").classList.toggle("hidden", !$("#wxOtherUnit").checked);
      const bp = Number($(".base-price").value);
      $$(".pack-row").forEach(r => {
        r.querySelectorAll(".pn").forEach(s => s.textContent = packName(r) || "pack");
        r.querySelector(".pack-other").classList.toggle("hidden", r.querySelector(".pack-name").value !== "__other");
        const price = r.querySelector(".pack-price");
        const fac = Number(r.querySelector(".pack-factor").value);
        // fill the pack price for them (unit price × how many inside); they can change it
        if (fac > 0 && bp > 0 && (price.value === "" || price.dataset.auto === "1")) { price.value = (fac * bp).toFixed(2); price.dataset.auto = "1"; }
      });
      $("#wzAddPack").innerHTML = `<i class="ti ti-box"></i>${$$(".pack-row").length ? "Add another pack" : "Add pack (Box, Strip…)"}`;
      if (isNew) {
        const q = Number($(".open-qty").value), cost = Number($(".open-cost").value);
        $("#wzQtyHint").textContent = q > 0 && cost > 0 ? `Total: ${money(q * cost)}` : "";
      }
      // wholesale prices and pack barcodes, under "More options"
      const wx = $("#wxUnits"), us = units();
      const keepW = {}; wx.querySelectorAll("[data-w]").forEach(i => keepW[i.dataset.w] = i.value);
      const keepB = {}; wx.querySelectorAll("[data-pb]").forEach(i => keepB[i.dataset.pb] = i.value);
      wx.innerHTML = `<p class="qlabel">Wholesale price${us.length > 1 ? " and pack barcode" : ""}</p>
        <table class="audit-table"><tbody>
        ${us.map(u => { const k = u.is_base ? "base" : u.key;
          return `<tr><td>1 ${esc(label(u.name) || "pack")}</td>
            <td><input type="number" min="0" step="0.01" data-w="${k}" value="${esc(keepW[k] ?? u.wholesale_price ?? "")}" placeholder="Wholesale"></td>
            <td>${u.is_base ? "" : `<input data-pb="${k}" value="${esc(keepB[k] ?? u.barcode ?? "")}" placeholder="Barcode">`}</td></tr>`; }).join("")}</tbody></table>`;
    }

    function problem() {
      const name = $("#wzName").value.trim(), b = baseUnitName();
      if (!name) return ["Enter product name.", $("#wzName")];
      if (!b) return ["Enter unit.", $("#wzBaseOther")];
      if ($(".base-price").value === "" || !(Number($(".base-price").value) >= 0)) return ["Enter selling price.", $(".base-price")];
      for (const r of $$(".pack-row")) {
        if (!packName(r)) return ["Enter pack name.", r.querySelector(".pack-other")];
        if (!(Number(r.querySelector(".pack-factor").value) > 1)) return [`Enter ${plural(b, 2)} in 1 ${packName(r)}.`, r.querySelector(".pack-factor")];
        if (r.querySelector(".pack-price").value === "") return [`Enter selling price for ${packName(r)}.`, r.querySelector(".pack-price")];
      }
      if (isNew) {
        const q = Number($(".open-qty").value);
        if (q > 0) {
          if (!$("#wxDecimal").checked && q % 1 !== 0) return ["Quantity must be a whole number.", $(".open-qty")];
          if ($(".open-cost").value === "") return ["Enter buying price.", $(".open-cost")];
          if (expiryNeeded && $("#wxExpiry").checked && !$("#wzExpDate").value) return ["Enter expiry date.", $("#wzExpDate")];
        }
      }
      return null;
    }

    f.addEventListener("input", e => { if (e.target.classList.contains("pack-price")) e.target.dataset.auto = "0"; refresh(); });
    f.addEventListener("change", refresh);
    f.addEventListener("pick", e => { if (isNew && e.target.dataset.pick === "base") $("#wxDecimal").checked = DECIMAL_UNITS.includes(e.detail); $("#wxOtherUnit").checked = false; refresh(); });
    f.addEventListener("click", e => {
      if (e.target.closest("#wzAddPack")) {
        $("#wzPacks").insertAdjacentHTML("beforeend", packRow());
        refresh(); $$(".pack-factor").pop().focus();
      }
      const del = e.target.closest(".pack-del");
      if (del) { del.closest(".pack-row").remove(); refresh(); }
    });
    ["#wzName", "#wzBarcode"].forEach(s => $(s).addEventListener("keydown", e => { if (e.key === "Enter") e.preventDefault(); }));   // scanners press Enter
    setTimeout(() => $("#wzName").focus(), 30);

    f.onsubmit = async e => {
      e.preventDefault();
      const r = problem(), err = $(".wz-error");
      err.textContent = r ? r[0] : "";
      if (r) { if (r[1]?.closest("details")) r[1].closest("details").open = true; r[1]?.scrollIntoView({ block: "center" }); r[1]?.focus(); return; }
      const us = units(), date = isNew ? $("#wzExpDate").value : "";
      const payload = {
        id: p?.id || null, name: $("#wzName").value.trim(), sku: $("#wxSku").value.trim(), category: $("#wxCategory").value.trim(),
        company: $("#wxCompany").value.trim(), details: $("#wxDetails").value.trim(), weight: $("#wxWeight").value, weight_unit: $("#wxWeightUnit").value,
        base_unit: us[0].name, reorder_level: $("#wxReorder").value || "0", vat_category: $("#wxVat").value,
        allow_decimal: $("#wxDecimal").checked, track_expiry: $("#wxExpiry").checked || !!date, prescription_only: !!$("#wxRx")?.checked,
        units: us.map(u => ({ id: u.id, is_base: u.is_base, name: u.name, factor: u.factor, barcode: u.barcode || "", retail_price: u.retail_price, wholesale_price: u.wholesale_price })),
      };
      const btn = $("#wzSave"); btn.disabled = true;
      try {
        const saved = await Inv.rpc("save_product", { p: payload });
        const q = isNew ? Number($(".open-qty").value) : 0;
        if (q > 0) {
          const bu = (saved.units || []).find(u => u.is_base);
          try {
            await Inv.rpc("receive_stock", { p: { branch_id: Inv.branchId, product_id: saved.id, unit_id: bu.id, qty: q,
              unit_cost: $(".open-cost").value, expiry_date: date, note: "Opening stock" } });
          } catch (ex) {
            pn.close(); opts.onSaved?.(saved);
            await alert(`✅ Product saved.\n❌ Stock not added: ${Inv.errText(ex)}\nUse "Add stock".`);
            return;
          }
        }
        pn.close(); opts.onSaved?.(saved);
        Inv.toast(isNew ? "✅ Product saved" : "✅ Changes saved");
      } catch (ex) {
        err.textContent = Inv.isNetworkError(ex) ? "No internet. Try again." : Inv.errText(ex);
      } finally { btn.disabled = false; }
    };
    refresh();
    return pn;
  }

  // ---------- Add stock (goods received) ----------
  function addStock(p, onDone) {
    const us = [...p.units].sort((a, b) => a.factor - b.factor);
    const biggest = us[us.length - 1];
    const lastCost = Number(p.last_cost || 0);
    const html = `<form class="wizard is-edit" novalidate>
      <div class="now-have"><i class="ti ti-building-warehouse"></i><span>In stock: <b>${esc(haveWords(p, p.quantity))}</b></span></div>
      <p class="q">Unit</p>
      ${tiles("unit", us.map(u => u.name), biggest.name)}
      <p class="q">Quantity <small>(<span class="unp">${esc(plural(biggest.name, 2))}</span>)</small></p>
      ${stepper("rq", "", p.allow_decimal ? "any" : 1)}
      <p class="q">Buying price <small>(1 <span class="un">${esc(label(biggest.name))}</span>)</small></p>
      ${moneyBox("rc", lastCost ? (lastCost * Number(biggest.factor)).toFixed(2) : "")}
      <p class="hint rtotal"></p>
      ${p.track_expiry ? `<p class="q">Expiry date</p><input type="date" class="big-input" id="rExp">` : ""}
      <details class="wz-more"><summary><i class="ti ti-adjustments"></i>More</summary>
        <div class="form-grid"><div class="field"><label>Batch number</label><input id="rBatch"></div>
        <div class="field"><label>Supplier</label><input id="rNote"></div>
        ${p.track_expiry ? "" : `<div class="field"><label>Expiry date</label><input type="date" id="rExp"></div>`}</div></details>
      <p class="wz-error" role="alert"></p>
      <div class="wz-nav"><button type="button" class="btn btn-secondary btn-lg inv-cancel">Cancel</button>
        <button type="submit" class="btn btn-primary btn-lg"><i class="ti ti-plus"></i>Add to stock</button></div></form>`;
    const pn = Inv.panel(`Add stock — ${p.name}`, html, { wide: false });
    const f = pn.el.querySelector("form"), $ = s => f.querySelector(s);
    wireCommon(f);
    const unit = () => us.find(u => u.name === picked($('[data-pick="unit"]'))) || biggest;
    const upd = () => {
      const u = unit();
      f.querySelectorAll(".un").forEach(s => s.textContent = label(u.name));
      f.querySelectorAll(".unp").forEach(s => s.textContent = plural(u.name, 2));
      const q = Number($(".rq").value), c = Number($(".rc").value);
      $(".rtotal").textContent = q > 0 && c >= 0 && $(".rc").value !== "" ? `Total: ${money(q * c)} · New stock: ${haveWords(p, Number(p.quantity) + q * Number(u.factor))}` : "";
    };
    f.addEventListener("input", upd);
    f.addEventListener("pick", () => { const u = unit(); if (lastCost) $(".rc").value = (lastCost * Number(u.factor)).toFixed(2); upd(); });
    f.querySelector(".inv-cancel").onclick = pn.close;
    setTimeout(() => $(".rq").focus(), 30);
    f.onsubmit = async e => {
      e.preventDefault();
      const err = $(".wz-error"), u = unit(), q = Number($(".rq").value);
      if (!(q > 0)) { err.textContent = "Enter quantity."; return $(".rq").focus(); }
      if ($(".rc").value === "") { err.textContent = "Enter buying price."; return $(".rc").focus(); }
      if (p.track_expiry && !$("#rExp").value) { err.textContent = "Enter expiry date."; return $("#rExp").focus(); }
      try {
        const r = await Inv.rpc("receive_stock", { p: { branch_id: Inv.branchId, product_id: p.id, unit_id: u.id, qty: q, unit_cost: $(".rc").value,
          batch_no: $("#rBatch").value.trim(), expiry_date: $("#rExp")?.value || "", note: $("#rNote").value.trim() } });
        pn.close();
        Inv.toast?.(`✅ Added. You now have ${haveWords({ ...p, quantity: r.quantity }, r.quantity)}`);
        onDone?.();
      } catch (ex) { err.textContent = Inv.errText(ex); }
    };
  }

  // ---------- Count stock (stock take), counting boxes, strips and pieces separately ----------
  function countStock(p, onDone) {
    const us = [...p.units].sort((a, b) => b.factor - a.factor);
    // start from what the system thinks is there, split into packs
    let left = Number(p.quantity); const start = {};
    us.forEach(u => { const f = Number(u.factor); const n = u.is_base ? left : Math.floor(left / f + 1e-9); start[u.id] = Math.max(0, Math.round(n * 1000) / 1000); left = Math.round((left - n * f) * 1000) / 1000; });
    const html = `<form class="wizard is-edit" novalidate>
      <div class="now-have"><i class="ti ti-info-circle"></i><span>System: <b>${esc(haveWords(p, p.quantity))}</b></span></div>
      ${us.map(u => `<div class="count-row"><span class="count-label"><i class="ti ${iconFor(u.name)}"></i>${esc(label(u.name))}${u.is_base ? "" : ` <small>(${esc(qty(u.factor))} ${esc(plural(p.base_unit, u.factor))})</small>`}</span>
        ${stepper("cq", start[u.id], u.is_base && p.allow_decimal ? "any" : 1).replace('class="cq"', `class="cq" data-f="${u.factor}"`)}</div>`).join("")}
      <p class="hint ctotal"></p>
      <p class="q">Reason</p>
      <div class="chip-pick" id="cReason">${["Stock count", "Damaged", "Lost or stolen", "Used in the shop", "Other"].map((r, i) => `<button type="button" class="cpick ${i === 0 ? "on" : ""}">${r}</button>`).join("")}</div>
      <input id="cOther" class="hidden" placeholder="Reason" maxlength="120">
      <p class="wz-error" role="alert"></p>
      <div class="wz-nav"><button type="button" class="btn btn-secondary btn-lg inv-cancel">Cancel</button>
        <button type="submit" class="btn btn-primary btn-lg"><i class="ti ti-check"></i>Save count</button></div></form>`;
    const pn = Inv.panel(`Count stock — ${p.name}`, html);
    const f = pn.el.querySelector("form"), $ = s => f.querySelector(s);
    wireCommon(f);
    const total = () => Math.round([...f.querySelectorAll(".cq")].reduce((a, i) => a + (Number(i.value) || 0) * Number(i.dataset.f), 0) * 1000) / 1000;
    const upd = () => {
      const t = total(), d = Math.round((t - Number(p.quantity)) * 1000) / 1000;
      $(".ctotal").innerHTML = `Counted: <b>${esc(qty(t))} ${esc(plural(p.base_unit, t))}</b>. ` +
        (d === 0 ? "Same as the system." : d > 0 ? `<span class="good-text">${esc(qty(d))} more</span> than the system.` : `<span class="bad-text">${esc(qty(-d))} fewer</span> than the system.`);
    };
    f.addEventListener("input", upd); upd();
    f.addEventListener("click", e => {
      const c = e.target.closest(".cpick"); if (!c) return;
      f.querySelectorAll(".cpick").forEach(b => b.classList.toggle("on", b === c));
      $("#cOther").classList.toggle("hidden", c.textContent !== "Other");
    });
    f.querySelector(".inv-cancel").onclick = pn.close;
    f.onsubmit = async e => {
      e.preventDefault();
      const r = f.querySelector(".cpick.on")?.textContent;
      const reason = r === "Other" ? $("#cOther").value.trim() : r;
      if (!reason) { $(".wz-error").textContent = "Enter reason."; return; }
      try {
        await Inv.rpc("adjust_stock", { p_branch: Inv.branchId, p_product: p.id, p_new_qty: total(), p_reason: reason });
        pn.close(); Inv.toast?.("✅ Count saved"); onDone?.();
      } catch (ex) { $(".wz-error").textContent = Inv.errText(ex); }
    };
  }

  // small message at the bottom of the screen
  if (!Inv.toast) Inv.toast = function (msg) {
    const t = document.createElement("div");
    t.className = "inv-toast"; t.setAttribute("role", "status"); t.textContent = msg;
    document.body.appendChild(t);
    setTimeout(() => t.classList.add("out"), 3200); setTimeout(() => t.remove(), 3700);
  };

  Object.assign(Inv, { stockCard: card, stockTiles: summaryTiles, stockMatches: matchesView, stockStatus: status,
                       productWizard, addStockDialog: addStock, countStockDialog: countStock, unitLabel: label });
})();
