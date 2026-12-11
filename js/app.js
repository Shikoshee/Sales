/* =====================================================================
 * Inventra — shared code for every page
 *  - one Supabase client (login session is managed by Supabase Auth)
 *  - page guard: must be logged in, active, and have the right role
 *  - sidebar, logout, money/date helpers, HTML escaping
 *  - offline queue: a sale made with no internet is saved on this device
 *    and sent automatically when the connection returns. The server
 *    ignores a sale it has already received, so nothing is doubled.
 * All prices, totals and stock changes are calculated by the database
 * (see supabase/01_setup.sql); this file never decides them.
 * ===================================================================== */
(function () {
  "use strict";

  const SUPABASE_URL = "https://quhorqxtzhpuxeujgxfw.supabase.co";
  // Public "anon" key. It is safe in the browser ONLY because Row Level
  // Security is on (01_setup.sql): on its own it can read or change nothing.
  const SUPABASE_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InF1aG9ycXh0emhwdXhldWpneGZ3Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODAwNTI2NzgsImV4cCI6MjA5NTYyODY3OH0._bldtcFHB59obsAsxC7ctKn-EqoQqKnwLTXowo2ppF8";

  const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
  });

  const TZ = "Africa/Nairobi";
  const ROLE_LABEL = { super_admin: "Super Admin", admin: "Admin", user: "User" };

  const ADMIN_LINKS = [
    { href: "admin_dashboard.html", icon: "ti-home",          label: "Dashboard" },
    { href: "Stock.html",           icon: "ti-box",           label: "Stock"     },
    { href: "Sell.html",            icon: "ti-shopping-cart", label: "Sell"      },
    { href: "debts.html",           icon: "ti-coin",          label: "Debts"     },
    { href: "sales_report.html",    icon: "ti-chart-bar",     label: "Reports"   },
    { href: "manage_user.html",     icon: "ti-users",         label: "Users"     },
  ];
  const USER_LINKS = [
    { href: "user_dashboard.html",  icon: "ti-home",          label: "Dashboard"     },
    { href: "user_stock.html",      icon: "ti-box",           label: "View Stock"    },
    { href: "Sell.html",            icon: "ti-shopping-cart", label: "Sell Products" },
    { href: "sales_report.html",    icon: "ti-chart-bar",     label: "Sales Reports" },
    { href: "debts.html",           icon: "ti-coin",          label: "Debts"         },
  ];

  // ---------- small helpers ----------
  function esc(v) {
    return String(v ?? "").replace(/[&<>"'`]/g, c => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;", "`": "&#96;"
    }[c]));
  }
  // Money is handled in whole cents to avoid floating-point errors.
  function cents(v) { const n = Number(v); return Number.isFinite(n) ? Math.round(n * 100) : 0; }
  function fromCents(c) { return Math.round(c) / 100; }
  function money(v) {
    return new Intl.NumberFormat("en-KE", { style: "currency", currency: "KES" }).format(Number(v) || 0);
  }
  // Calendar date in Kenya time (YYYY-MM-DD), not UTC.
  function kDate(ts) {
    const d = ts instanceof Date ? ts : new Date(ts);
    return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
  }
  function kDateTime(ts) {
    return new Intl.DateTimeFormat("en-KE", { timeZone: TZ, dateStyle: "medium", timeStyle: "short" }).format(new Date(ts));
  }
  function today() { return kDate(new Date()); }
  // Start / end instants of a Kenya calendar day (Kenya is UTC+3 all year).
  function dayStart(d) { return new Date(d + "T00:00:00+03:00").toISOString(); }
  function dayEnd(d)   { return new Date(new Date(d + "T00:00:00+03:00").getTime() + 86400000).toISOString(); }
  function uuid() {
    if (crypto.randomUUID) return crypto.randomUUID();
    const b = crypto.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
    const h = [...b].map(x => x.toString(16).padStart(2, "0")).join("");
    return `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}`;
  }
  function isNetworkError(err) {
    const m = String(err?.message || err || "");
    return !navigator.onLine || /Failed to fetch|NetworkError|Load failed|network|fetch/i.test(m);
  }
  function errText(err) {
    return String(err?.message || err || "Something went wrong").replace(/^.*?ERROR:\s*/, "");
  }
  function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }

  async function rpc(name, args) {
    const { data, error } = await sb.rpc(name, args);
    if (error) throw new Error(error.message);
    return data;
  }

  // ---------- auth / page guard ----------
  let profile = null;

  async function loadProfile() {
    const { data: { session } } = await sb.auth.getSession();
    if (!session) return null;
    try {
      const { data, error } = await sb.from("staff_profiles").select("*").eq("id", session.user.id).single();
      if (error) throw error;
      localStorage.setItem("inv_profile", JSON.stringify(data));
      return data;
    } catch (e) {
      // Offline: use the last known profile for the screen only.
      // The server still checks the real role on every request.
      if (isNetworkError(e)) {
        const cached = JSON.parse(localStorage.getItem("inv_profile") || "null");
        if (cached && cached.id === session.user.id) return cached;
      }
      return null;
    }
  }

  function homeFor(role) { return role === "user" ? "user_dashboard.html" : "admin_dashboard.html"; }

  /** Call at the top of every protected page. roles: list of allowed roles. */
  async function requireAuth(roles) {
    document.documentElement.style.visibility = "hidden";
    profile = await loadProfile();
    if (!profile) { location.replace("index.html"); throw new Error("not logged in"); }
    if (!profile.active) {
      await sb.auth.signOut();
      sessionStorage.setItem("inv_login_msg", "Your account is not active. Ask the administrator to activate it.");
      location.replace("index.html"); throw new Error("inactive");
    }
    if (roles && !roles.includes(profile.role)) {
      location.replace(homeFor(profile.role)); throw new Error("wrong role");
    }
    document.documentElement.style.visibility = "";
    buildSidebar();
    flushQueue();
    return profile;
  }

  async function logout() {
    const pending = queue().filter(q => q.user === profile?.id).length;
    if (pending && !(await confirm(`${pending} sale(s) made offline have not been sent yet.\nThey will be sent next time you log in on this device.\n\nLog out anyway?`))) return;
    try { await sb.auth.signOut(); } catch (_) {}
    localStorage.removeItem("inv_profile");
    sessionStorage.clear();
    location.replace("index.html");
  }

  function buildSidebar() {
    const box = document.getElementById("sidebarLinks");
    if (!box || !profile) return;
    const links = profile.role === "user" ? USER_LINKS : ADMIN_LINKS;
    const current = decodeURIComponent(location.pathname.split("/").pop());
    box.innerHTML = links.map(l => `
      <a href="${l.href}" ${l.href === current ? 'class="active-link"' : ""}>
        <i class="ti ${l.icon}" aria-hidden="true"></i>
        <span class="nav-label">${esc(l.label)}</span>
      </a>`).join("");
    document.querySelectorAll(".logout-link").forEach(a => {
      a.setAttribute("href", "#");
      a.onclick = e => { e.preventDefault(); logout(); };
    });
  }

  window.toggleSidebar = function () {
    document.getElementById("sidebar")?.classList.toggle("active");
  };

  // ---------- offline queue ----------
  const QKEY = "inv_queue_v1", FKEY = "inv_queue_failed_v1";
  const queue  = () => JSON.parse(localStorage.getItem(QKEY) || "[]");
  const failed = () => JSON.parse(localStorage.getItem(FKEY) || "[]");
  const saveQ  = q => localStorage.setItem(QKEY, JSON.stringify(q));

  function enqueue(fn, args, label) {
    const q = queue();
    q.push({ id: uuid(), fn, args, label, user: profile?.id, at: new Date().toISOString() });
    saveQ(q);
    showQueueBadge();
  }

  let flushing = false;
  async function flushQueue() {
    if (flushing || !navigator.onLine || !profile) return;
    flushing = true;
    try {
      let q = queue();
      for (const item of [...q]) {
        if (item.user !== profile.id) continue;          // only send this user's own sales
        try {
          await rpc(item.fn, item.args);
          q = q.filter(x => x.id !== item.id); saveQ(q);
        } catch (e) {
          if (isNetworkError(e)) break;                     // still offline — try later
          q = q.filter(x => x.id !== item.id); saveQ(q);
          const f = failed(); f.push({ ...item, error: errText(e) });
          localStorage.setItem(FKEY, JSON.stringify(f));
          await alert(`❌ An offline sale could not be saved:\n${item.label || ""}\n\nReason: ${errText(e)}\n\nPlease redo this sale.`);
        }
      }
    } finally {
      flushing = false;
      showQueueBadge();
      document.dispatchEvent(new CustomEvent("inv:synced"));
    }
  }
  window.addEventListener("online", flushQueue);

  function showQueueBadge() {
    let el = document.getElementById("inv-queue-badge");
    const n = queue().filter(q => q.user === profile?.id).length;
    if (!n) { el?.remove(); return; }
    if (!el) {
      el = document.createElement("div");
      el.id = "inv-queue-badge";
      el.style.cssText = "position:fixed;right:16px;bottom:16px;z-index:9998;background:#f59e0b;color:#111;" +
        "padding:10px 14px;border-radius:12px;font:600 13px Segoe UI,Arial;box-shadow:0 6px 18px rgba(0,0,0,.2)";
      document.body.appendChild(el);
    }
    el.textContent = `⏳ ${n} offline sale${n > 1 ? "s" : ""} waiting to sync`;
  }

  // ---------- CSV export ----------
  function downloadCSV(filename, rows) {
    const csv = rows.map(r => r.map(v => {
      let s = String(v ?? "");
      if (/^[=+\-@]/.test(s)) s = "'" + s;               // stop Excel formula injection
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    }).join(",")).join("\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob(["﻿" + csv], { type: "text/csv" }));
    a.download = filename;
    a.click();
  }

  // Ask for a payment (amount, method, M-Pesa code). Returns null if cancelled.
  async function askPayment(maxCents, who) {
    const amt = await prompt(`${who}\nOutstanding balance: ${money(fromCents(maxCents))}\n\nAmount received (Ksh):`, fromCents(maxCents).toFixed(2));
    if (amt === null) return null;
    const c = cents(amt);
    if (!(c > 0)) { await alert("Enter an amount above 0."); return null; }
    if (c > maxCents) { await alert("Payment cannot be more than the balance."); return null; }
    let method = await prompt("How was it paid? Type Cash, Mpesa or Card:", "Cash");
    if (method === null) return null;
    method = { cash: "Cash", mpesa: "Mpesa", "m-pesa": "Mpesa", card: "Card" }[method.trim().toLowerCase()];
    if (!method) { await alert("Payment method must be Cash, Mpesa or Card."); return null; }
    let ref = null;
    if (method === "Mpesa") {
      ref = await prompt("M-Pesa transaction code (from the SMS):");
      if (ref === null) return null;
      ref = ref.trim().toUpperCase();
      if (!/^[A-Z0-9]{8,12}$/.test(ref)) { await alert("That doesn't look like an M-Pesa code."); return null; }
    }
    return { amount: fromCents(c), method, ref };
  }

  window.Inv = {
    sb, SUPABASE_URL, SUPABASE_ANON_KEY, TZ, ROLE_LABEL,
    esc, cents, fromCents, money, kDate, kDateTime, today, dayStart, dayEnd, uuid,
    isNetworkError, errText, debounce, rpc, requireAuth, logout, homeFor, loadProfile,
    enqueue, flushQueue, queue, downloadCSV, askPayment,
    get profile() { return profile; },
    isAdmin: () => ["admin", "super_admin"].includes(profile?.role),
    isSuper: () => profile?.role === "super_admin",
  };
})();
