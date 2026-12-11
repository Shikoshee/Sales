/* Login page — Supabase Auth (passwords are never stored by Inventra) */
(function () {
  "use strict";
  const sb = Inv.sb;
  const $ = id => document.getElementById(id);
  const errorMsg = $("errorMsg");

  function show(msg, ok) {
    errorMsg.style.color = ok ? "green" : "red";
    errorMsg.textContent = msg;
  }

  async function goHome() {
    const p = await Inv.loadProfile();
    if (!p) return false;
    // Signed up but the business form was never completed (e.g. the confirmation link opened the wrong page):
    // finish registering instead of showing "not active".
    if (!p.business_id && p.role !== "super_admin") { location.replace("register.html"); return true; }
    if (!p.active) {
      await sb.auth.signOut();
      show("❌ Your account is not active yet. Ask your manager to activate it.");
      return false;
    }
    if (p.role === "super_admin") { location.replace(p.business_id ? "admin_dashboard.html" : "platform.html"); return true; }
    const st = p.business?.status;
    if (st !== "active") {
      await sb.auth.signOut();
      show(st === "pending" ? `⏳ "${p.business.name}" is waiting for approval. Try again once it has been approved.`
                            : `⛔ "${p.business?.name || "This business"}" is suspended. Contact the system administrator.`);
      return false;
    }
    location.replace(p.role === "user" ? "user_stock.html" : "Stock.html");
    return true;
  }

  // Message left by another page (e.g. deactivated account)
  const m = sessionStorage.getItem("inv_login_msg");
  if (m) { show("❌ " + m); sessionStorage.removeItem("inv_login_msg"); }

  let recovering = location.hash.includes("type=recovery");

  sb.auth.onAuthStateChange(event => {
    if (event === "PASSWORD_RECOVERY") { recovering = true; showResetForm(); }
  });

  // Already logged in → straight to the right page.
  document.addEventListener("DOMContentLoaded", async () => {
    if (recovering) { showResetForm(); return; }
    const { data: { session } } = await sb.auth.getSession();
    if (session) await goHome();
  });

  $("loginForm").addEventListener("submit", async e => {
    e.preventDefault();
    const btn = e.submitter || $("loginForm").querySelector("button[type=submit]");
    const email = $("email").value.trim().toLowerCase();
    const password = $("password").value;
    if (!navigator.onLine) { show("❌ You need an internet connection to log in."); return; }
    btn.disabled = true; show("Signing in…", true);
    try {
      const { error } = await sb.auth.signInWithPassword({ email, password });
      if (error) throw error;
      if (!(await goHome())) btn.disabled = false;
    } catch (err) {
      btn.disabled = false;
      show(/invalid/i.test(err.message) ? "❌ Wrong email or password." : "❌ " + Inv.errText(err));
    }
  });

  $("forgotLink").addEventListener("click", async e => {
    e.preventDefault();
    const email = $("email").value.trim().toLowerCase() || await prompt("Enter your account email:");
    if (!email) return;
    const redirectTo = location.origin + location.pathname;
    const { error } = await sb.auth.resetPasswordForEmail(String(email).trim().toLowerCase(), { redirectTo });
    if (error) show("❌ " + Inv.errText(error));
    else show("✅ If that email has an account, a reset link has been sent to it.", true);
  });

  function showResetForm() {
    $("loginForm").classList.add("hidden");
    $("resetForm").classList.remove("hidden");
    $("formTitle").textContent = "Set New Password";
  }

  $("resetForm").addEventListener("submit", async e => {
    e.preventDefault();
    const p1 = $("newPassword").value, p2 = $("newPassword2").value;
    if (p1.length < 8) { show("❌ Password must be at least 8 characters."); return; }
    if (p1 !== p2)     { show("❌ Passwords do not match."); return; }
    const { error } = await sb.auth.updateUser({ password: p1 });
    if (error) { show("❌ " + Inv.errText(error)); return; }
    history.replaceState(null, "", location.pathname);
    await alert("✅ Password changed successfully.");
    await goHome();
  });
})();
