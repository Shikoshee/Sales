/* A small Excel (.xlsx) and CSV reader/writer, with no outside library.
 *  XLSXLite.read(arrayBuffer) → Promise<[{ name, rows: [[value, …], …] }]>   (dates come back as "YYYY-MM-DD")
 *  XLSXLite.readCSV(text)     → [[value, …], …]
 *  XLSXLite.write([{ name, rows, widths, headerRows }]) → Blob (.xlsx)
 * Reading needs DecompressionStream (Chrome 80+, Edge, Firefox 113+, Safari 16.4+). */
(function () {
  "use strict";

  // ---------------- zip ----------------
  const u16 = (b, o) => b[o] | (b[o + 1] << 8);
  const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;

  async function unzip(buf) {
    const b = new Uint8Array(buf);
    let eocd = -1;
    for (let i = b.length - 22; i >= Math.max(0, b.length - 70000); i--) if (u32(b, i) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new Error("This is not an Excel (.xlsx) file.");
    const count = u16(b, eocd + 10);
    let p = u32(b, eocd + 16);
    const files = {};
    const dec = new TextDecoder();
    for (let n = 0; n < count; n++) {
      if (u32(b, p) !== 0x02014b50) break;
      const method = u16(b, p + 10), csize = u32(b, p + 20), nlen = u16(b, p + 28), elen = u16(b, p + 30), clen = u16(b, p + 32);
      const local = u32(b, p + 42);
      const name = dec.decode(b.subarray(p + 46, p + 46 + nlen));
      const start = local + 30 + u16(b, local + 26) + u16(b, local + 28);
      files[name] = { method, data: b.subarray(start, start + csize) };
      p += 46 + nlen + elen + clen;
    }
    return {
      has: n => !!files[n],
      async text(n) {
        const f = files[n];
        if (!f) return null;
        if (f.method === 0) return dec.decode(f.data);
        if (f.method !== 8) throw new Error("This Excel file uses a format that can't be read. Save it again in Excel as .xlsx.");
        if (typeof DecompressionStream === "undefined") throw new Error("This browser can't open Excel files. Save the file as CSV, or use Chrome.");
        const stream = new Blob([f.data]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
        return await new Response(stream).text();
      },
    };
  }

  const CRC_TABLE = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  function crc32(d) { let c = 0xFFFFFFFF; for (let i = 0; i < d.length; i++) c = CRC_TABLE[(c ^ d[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }

  function zip(entries) {                       // entries: [{ name, text }] — stored, not compressed
    const enc = new TextEncoder(), parts = [], central = [];
    let offset = 0;
    for (const e of entries) {
      const name = enc.encode(e.name), data = enc.encode(e.text), crc = crc32(data);
      const h = new DataView(new ArrayBuffer(30));
      h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, 0, true);
      h.setUint32(14, crc, true); h.setUint32(18, data.length, true); h.setUint32(22, data.length, true); h.setUint16(26, name.length, true);
      parts.push(new Uint8Array(h.buffer), name, data);
      const c = new DataView(new ArrayBuffer(46));
      c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true);
      c.setUint32(16, crc, true); c.setUint32(20, data.length, true); c.setUint32(24, data.length, true);
      c.setUint16(28, name.length, true); c.setUint32(42, offset, true);
      central.push(new Uint8Array(c.buffer), name);
      offset += 30 + name.length + data.length;
    }
    const csize = central.reduce((a, x) => a + x.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, entries.length, true); end.setUint16(10, entries.length, true);
    end.setUint32(12, csize, true); end.setUint32(16, offset, true);
    return new Blob([...parts, ...central, new Uint8Array(end.buffer)], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  }

  // ---------------- reading ----------------
  const xml = t => new DOMParser().parseFromString(t, "application/xml");
  const kids = (el, tag) => [...el.getElementsByTagName("*")].filter(x => x.localName === tag);
  const colIndex = ref => { let n = 0; for (const ch of ref.replace(/\d+/g, "")) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1; };
  const BUILTIN_DATE = new Set([14, 15, 16, 17, 22, 27, 30, 36, 50, 57]);

  function serialToISO(v) {
    const ms = Math.round((Number(v) - 25569) * 86400000);            // Excel 1900 date system
    const d = new Date(ms);
    return isNaN(d) ? String(v) : d.toISOString().slice(0, 10);
  }

  async function read(buf) {
    const z = await unzip(buf);
    if (!z.has("xl/workbook.xml")) throw new Error("This is not an Excel (.xlsx) file.");
    const wb = xml(await z.text("xl/workbook.xml"));
    const rels = xml((await z.text("xl/_rels/workbook.xml.rels")) || "<r/>");
    const target = {};
    kids(rels, "Relationship").forEach(r => target[r.getAttribute("Id")] = r.getAttribute("Target"));
    const date1904 = kids(wb, "workbookPr")[0]?.getAttribute("date1904") === "1";

    const shared = [];
    const ss = await z.text("xl/sharedStrings.xml");
    if (ss) kids(xml(ss), "si").forEach(si => shared.push(kids(si, "t").map(t => t.textContent).join("")));

    // which cell styles are dates
    const dateStyle = [];
    const st = await z.text("xl/styles.xml");
    if (st) {
      const sx = xml(st), custom = {};
      kids(sx, "numFmt").forEach(f => custom[f.getAttribute("numFmtId")] = f.getAttribute("formatCode") || "");
      const xfs = kids(sx, "cellXfs")[0];
      if (xfs) [...xfs.children].forEach((xf, i) => {
        const id = Number(xf.getAttribute("numFmtId") || 0), code = (custom[id] || "").replace(/"[^"]*"|\[[^\]]*\]/g, "");
        dateStyle[i] = BUILTIN_DATE.has(id) || (custom[id] != null && /[dy]/i.test(code) && !/^[#0.,%\s]*$/.test(code));
      });
    }

    const sheets = [];
    for (const s of kids(wb, "sheet")) {
      const rid = s.getAttribute("r:id") || [...s.attributes].find(a => a.localName === "id")?.value;
      let path = target[rid] || "";
      path = path.startsWith("/") ? path.slice(1) : "xl/" + path.replace(/^\.\//, "");
      const text = await z.text(path);
      if (!text) continue;
      const rows = [];
      for (const row of kids(xml(text), "row")) {
        const r = Number(row.getAttribute("r")) - 1, out = [];
        for (const c of kids(row, "c")) {
          const ref = c.getAttribute("r"), t = c.getAttribute("t"), s2 = Number(c.getAttribute("s") || 0);
          const v = kids(c, "v")[0]?.textContent;
          let val;
          if (t === "s") val = shared[Number(v)] ?? "";
          else if (t === "inlineStr") val = kids(c, "t").map(x => x.textContent).join("");
          else if (t === "b") val = v === "1";
          else if (t === "str" || t === "e") val = v ?? "";
          else if (v == null || v === "") val = "";
          else val = dateStyle[s2] ? serialToISO(Number(v) + (date1904 ? 1462 : 0)) : Number(v);
          out[ref ? colIndex(ref) : out.length] = val;
        }
        rows[isNaN(r) ? rows.length : r] = Array.from(out, x => x ?? "");
      }
      sheets.push({ name: s.getAttribute("name"), rows: Array.from(rows, x => x || []) });
    }
    return sheets;
  }

  function readCSV(text) {
    text = text.replace(/^﻿/, "");
    const first = text.split(/\r?\n/)[0] || "";
    const sep = (first.match(/;/g) || []).length > (first.match(/,/g) || []).length ? ";" : (first.includes("\t") && !first.includes(",") ? "\t" : ",");
    const rows = []; let row = [], cell = "", q = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (q) { if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch; }
      else if (ch === '"') q = true;
      else if (ch === sep) { row.push(cell); cell = ""; }
      else if (ch === "\n" || ch === "\r") { if (ch === "\r" && text[i + 1] === "\n") i++; row.push(cell); rows.push(row); row = []; cell = ""; }
      else cell += ch;
    }
    if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
    return rows;
  }

  // ---------------- writing ----------------
  const esc = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
                            .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "");
  const colName = i => { let s = ""; i++; while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; };

  function sheetXML(sh) {
    const hdr = sh.headerRows ?? 1;
    const cols = (sh.widths || []).map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("");
    const body = sh.rows.map((r, ri) => `<row r="${ri + 1}">${r.map((v, ci) => {
      if (v === "" || v == null) return "";
      const ref = colName(ci) + (ri + 1), style = ri < hdr ? ' s="1"' : (sh.wrap ? ' s="2"' : "");
      return typeof v === "number" && isFinite(v) ? `<c r="${ref}"${style}><v>${v}</v></c>`
           : `<c r="${ref}" t="inlineStr"${style}><is><t xml:space="preserve">${esc(v)}</t></is></c>`;
    }).join("")}</row>`).join("");
    const freeze = hdr ? `<sheetViews><sheetView workbookViewId="0"><pane ySplit="${hdr}" topLeftCell="A${hdr + 1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>` : "";
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${freeze}${cols ? `<cols>${cols}</cols>` : ""}<sheetData>${body}</sheetData></worksheet>`;
  }

  function write(sheets) {
    const files = [
      { name: "[Content_Types].xml", text: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")}</Types>` },
      { name: "_rels/.rels", text: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
      { name: "xl/workbook.xml", text: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map((s, i) => `<sheet name="${esc(s.name).slice(0, 31)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>` },
      { name: "xl/_rels/workbook.xml.rels", text: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>` },
      { name: "xl/styles.xml", text: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF1F7A4D"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>` },
      ...sheets.map((s, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, text: sheetXML(s) })),
    ];
    return zip(files);
  }

  window.XLSXLite = { read, readCSV, write };
})();
