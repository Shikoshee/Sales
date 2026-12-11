// =====================================================================
// Inventra — "payhook" Edge Function (Supabase / Deno): M-Pesa for every
// business and branch.
//
// Named "payhook" (not "mpesa") because Safaricom refuses callback URLs
// that contain words such as M-PESA, Safaricom, exec, cmd, SQL or query.
//
// The app calls (POST JSON, with the user's login):
//   { action: "stk", phone, amount, branch_id }  send a payment prompt
//   { action: "status", request_id }             check a prompt
//   { action: "test", account_id }               check saved credentials (owner)
//   { action: "register_c2b", account_id }       turn on direct Till/Paybill payments (owner)
// Safaricom calls (no login, secret token in the path):
//   POST /payhook/stk/<request id>/<token>          prompt result
//   POST /payhook/c2b/<account id>/<token>          a customer paid the Till/Paybill directly
//   POST /payhook/c2b/<account id>/<token>/v        validation (always accepted)
//
// Deploy:  supabase functions deploy payhook --no-verify-jwt
// =====================================================================
import { createClient } from "npm:@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const admin = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } });
const FN_URL = `${SUPABASE_URL}/functions/v1/payhook`;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const ACCEPTED = () => json({ ResultCode: 0, ResultDesc: "Accepted" });
class HttpError extends Error { constructor(public status: number, msg: string) { super(msg); } }

const BASE = { sandbox: "https://sandbox.safaricom.co.ke", production: "https://api.safaricom.co.ke" } as const;

type Account = {
  id: string; business_id: number; branch_id: number | null; environment: "sandbox" | "production";
  shortcode_type: "paybill" | "till"; shortcode: string; till_number: string | null; account_reference: string | null;
  consumer_key: string; consumer_secret: string; passkey: string; active: boolean; c2b_token_hash: string | null;
};

// ---------- helpers ----------
async function sha256(s: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function randomToken() {
  return [...crypto.getRandomValues(new Uint8Array(24))].map((x) => x.toString(16).padStart(2, "0")).join("");
}
function normalisePhone(raw: string) {
  const d = String(raw || "").replace(/\D/g, "");
  let p = d;
  if (/^0[17]\d{8}$/.test(d)) p = "254" + d.slice(1);
  else if (/^[17]\d{8}$/.test(d)) p = "254" + d;
  if (!/^254[17]\d{8}$/.test(p)) throw new HttpError(400, "Enter a valid Safaricom number, e.g. 0712345678");
  return p;
}
function timestamp() {         // Kenyan time, YYYYMMDDHHmmss
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Nairobi", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
  }).formatToParts(new Date());
  const g = (t: string) => parts.find((p) => p.type === t)!.value;
  return `${g("year")}${g("month")}${g("day")}${g("hour") === "24" ? "00" : g("hour")}${g("minute")}${g("second")}`;
}
const tokenCache = new Map<string, { token: string; exp: number }>();
async function darajaToken(a: Account) {
  const key = `${a.environment}:${a.consumer_key}`;
  const hit = tokenCache.get(key);
  if (hit && hit.exp > Date.now()) return hit.token;
  const res = await fetch(`${BASE[a.environment]}/oauth/v1/generate?grant_type=client_credentials`, {
    headers: { Authorization: "Basic " + btoa(`${a.consumer_key}:${a.consumer_secret}`) },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.access_token) {
    throw new HttpError(502, "Safaricom rejected the consumer key/secret. Check the M-Pesa settings (and sandbox vs production).");
  }
  tokenCache.set(key, { token: body.access_token, exp: Date.now() + 50 * 60 * 1000 });
  return body.access_token as string;
}
const password = (a: Account, ts: string) => btoa(`${a.shortcode}${a.passkey}${ts}`);
const payerName = (b: Record<string, unknown>) =>
  [b.FirstName, b.MiddleName, b.LastName].map((x) => String(x || "").trim()).filter(Boolean).join(" ") || null;

// ---------- who is calling ----------
async function caller(req: Request) {
  const jwt = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (!jwt) throw new HttpError(401, "Please log in again");
  const { data, error } = await admin.auth.getUser(jwt);
  if (error || !data.user) throw new HttpError(401, "Please log in again");
  const { data: prof } = await admin.from("staff_profiles")
    .select("id, email, role, active, business_id, branch_id, business:businesses(id, name, status)")
    .eq("id", data.user.id).single();
  if (!prof || !prof.active || !prof.business_id) throw new HttpError(403, "Your account cannot take payments");
  // deno-lint-ignore no-explicit-any
  const biz: any = prof.business;
  if (biz?.status !== "active" && prof.role !== "super_admin") throw new HttpError(403, "This business is not active");
  return { ...prof, business: biz };
}
// A branch uses its own account if it has one, otherwise the business's "all branches" account.
async function accountForBranch(businessId: number, branchId: number | null): Promise<Account> {
  const { data } = await admin.from("mpesa_accounts").select("*").eq("business_id", businessId).eq("active", true);
  const list = (data || []) as Account[];
  const a = list.find((x) => branchId && x.branch_id === branchId) || list.find((x) => x.branch_id === null);
  if (!a) throw new HttpError(400, "M-Pesa is not set up for this branch (Settings → M-Pesa)");
  return a;
}
async function ownerAccount(req: Request, id: unknown) {
  const me = await caller(req);
  if (!["owner", "super_admin"].includes(me.role)) throw new HttpError(403, "Only the owner can do this");
  const { data } = await admin.from("mpesa_accounts").select("*").eq("id", String(id || "")).eq("business_id", me.business_id).maybeSingle();
  if (!data) throw new HttpError(404, "M-Pesa account not found");
  return data as Account;
}

// ---------- prompt (STK push) ----------
async function stk(req: Request, body: Record<string, unknown>) {
  const me = await caller(req);
  const branchId = Number(body.branch_id) || null;
  if (me.role === "user" && branchId !== me.branch_id) throw new HttpError(403, "You can only take payments for your own branch");
  if (branchId) {
    const { data: br } = await admin.from("branches").select("id").eq("id", branchId).eq("business_id", me.business_id).maybeSingle();
    if (!br) throw new HttpError(400, "Unknown branch");
  }
  const a = await accountForBranch(me.business_id, branchId);
  const phone = normalisePhone(String(body.phone || ""));
  const amount = Math.ceil(Number(body.amount));            // whole shillings only
  if (!(amount >= 1) || amount > 250000) throw new HttpError(400, "Amount must be between 1 and 250,000");
  const accountRef = String(a.account_reference || me.business.name || "Inventra").replace(/[^A-Za-z0-9 ]/g, "").slice(0, 12) || "Inventra";

  const token = randomToken();
  const { data: row, error } = await admin.from("mpesa_requests").insert({
    business_id: me.business_id, branch_id: branchId, account_id: a.id, requested_by: me.id, phone, amount,
    account_reference: accountRef, token_hash: await sha256(token), source: "stk",
  }).select("id").single();
  if (error) throw new HttpError(500, error.message);

  const ts = timestamp();
  const res = await fetch(`${BASE[a.environment]}/mpesa/stkpush/v1/processrequest`, {
    method: "POST",
    headers: { Authorization: `Bearer ${await darajaToken(a)}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      BusinessShortCode: a.shortcode, Password: password(a, ts), Timestamp: ts,
      TransactionType: a.shortcode_type === "till" ? "CustomerBuyGoodsOnline" : "CustomerPayBillOnline",
      Amount: amount, PartyA: phone, PartyB: a.shortcode_type === "till" ? a.till_number : a.shortcode,
      PhoneNumber: phone, CallBackURL: `${FN_URL}/stk/${row.id}/${token}`,
      AccountReference: accountRef, TransactionDesc: "Payment",
    }),
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok || String(out.ResponseCode) !== "0") {
    const msg = out.errorMessage || out.ResponseDescription || out.CustomerMessage || "Safaricom did not accept the request";
    await admin.from("mpesa_requests").update({ status: "failed", result_desc: msg, completed_at: new Date().toISOString() }).eq("id", row.id);
    throw new HttpError(502, msg);
  }
  await admin.from("mpesa_requests").update({ merchant_request_id: out.MerchantRequestID, checkout_request_id: out.CheckoutRequestID }).eq("id", row.id);
  return { request_id: row.id, amount, phone, message: out.CustomerMessage || "Prompt sent" };
}

async function status(req: Request, body: Record<string, unknown>) {
  const me = await caller(req);
  const { data: r } = await admin.from("mpesa_requests").select("*").eq("id", String(body.request_id || "")).maybeSingle();
  if (!r || r.business_id !== me.business_id) throw new HttpError(404, "Payment request not found");
  if (me.role === "user" && r.branch_id !== me.branch_id) throw new HttpError(404, "Payment request not found");

  if (r.status === "pending" && r.checkout_request_id && r.account_id && Date.now() - new Date(r.created_at).getTime() > 25000) {
    try {
      const { data: a } = await admin.from("mpesa_accounts").select("*").eq("id", r.account_id).single();
      const ts = timestamp();
      const res = await fetch(`${BASE[a.environment as "sandbox"]}/mpesa/stkpushquery/v1/query`, {
        method: "POST",
        headers: { Authorization: `Bearer ${await darajaToken(a as Account)}`, "Content-Type": "application/json" },
        body: JSON.stringify({ BusinessShortCode: a.shortcode, Password: password(a as Account, ts), Timestamp: ts, CheckoutRequestID: r.checkout_request_id }),
      });
      const q = await res.json().catch(() => ({}));
      const code = q.ResultCode !== undefined ? Number(q.ResultCode) : null;
      if (code !== null && code !== 0) {
        r.status = code === 1032 ? "cancelled" : code === 1037 ? "timeout" : "failed";
        r.result_code = code; r.result_desc = q.ResultDesc;
        await admin.from("mpesa_requests").update({ status: r.status, result_code: code, result_desc: q.ResultDesc,
          completed_at: new Date().toISOString() }).eq("id", r.id).eq("status", "pending");
      } else if (code === 0) {
        r.result_desc = "Paid — waiting for Safaricom's confirmation";
      }
    } catch (_) { /* keep waiting */ }
  }
  if (r.status === "pending" && Date.now() - new Date(r.created_at).getTime() > 180000) {
    r.status = "timeout"; r.result_desc = "No answer from the customer's phone";
    await admin.from("mpesa_requests").update({ status: "timeout", result_desc: r.result_desc, completed_at: new Date().toISOString() })
      .eq("id", r.id).eq("status", "pending");
  }
  return { request_id: r.id, status: r.status, result_desc: r.result_desc, mpesa_receipt: r.mpesa_receipt,
           paid_amount: r.paid_amount, amount: r.amount, phone: r.paid_phone || r.phone, payer_name: r.payer_name };
}

// ---------- owner tools ----------
async function test(req: Request, body: Record<string, unknown>) {
  const a = await ownerAccount(req, body.account_id);
  if (!a.consumer_key || !a.consumer_secret) throw new HttpError(400, "Save the consumer key and secret first");
  await darajaToken(a);
  return { ok: true, message: `Connected to Safaricom (${a.environment}).` };
}

async function registerC2B(req: Request, body: Record<string, unknown>) {
  const a = await ownerAccount(req, body.account_id);
  if (!a.shortcode || !a.consumer_key || !a.consumer_secret) throw new HttpError(400, "Save the shortcode, consumer key and secret first");
  const token = randomToken();
  const confirmation = `${FN_URL}/c2b/${a.id}/${token}`;
  const res = await fetch(`${BASE[a.environment]}/mpesa/c2b/v2/registerurl`, {
    method: "POST",
    headers: { Authorization: `Bearer ${await darajaToken(a)}`, "Content-Type": "application/json" },
    body: JSON.stringify({ ShortCode: a.shortcode, ResponseType: "Completed", ConfirmationURL: confirmation, ValidationURL: `${confirmation}/v` }),
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok || String(out.ResponseCode ?? "") !== "0") {
    const msg = out.errorMessage || out.ResponseDescription || "Safaricom did not accept the registration";
    await admin.from("mpesa_accounts").update({ c2b_status: "failed: " + msg }).eq("id", a.id);
    throw new HttpError(502, msg + (a.environment === "production"
      ? ". If this number was registered before, remove the old links in the Daraja portal (Self Services → URL Management) and try again."
      : ""));
  }
  await admin.from("mpesa_accounts").update({ c2b_token_hash: await sha256(token), c2b_status: "registered",
    c2b_registered_at: new Date().toISOString() }).eq("id", a.id);
  return { ok: true, message: "Direct payments are on. Payments to this " + (a.shortcode_type === "till" ? "Till" : "Paybill") + " will now appear at the till automatically." };
}

// ---------- Safaricom → us ----------
async function stkResult(id: string, token: string, req: Request) {
  const body = await req.json().catch(() => null);
  const cb = body?.Body?.stkCallback;
  const { data: r } = await admin.from("mpesa_requests").select("*").eq("id", id).maybeSingle();
  if (!r || !token || r.token_hash !== await sha256(token) || !cb || cb.CheckoutRequestID !== r.checkout_request_id) return ACCEPTED();
  if (r.status !== "pending" && r.status !== "timeout") return ACCEPTED();
  const code = Number(cb.ResultCode);
  // deno-lint-ignore no-explicit-any
  const item = (n: string) => (cb.CallbackMetadata?.Item || []).find((x: any) => x.Name === n)?.Value;
  if (code !== 0) {
    await admin.from("mpesa_requests").update({ status: code === 1032 ? "cancelled" : code === 1037 ? "timeout" : "failed",
      result_code: code, result_desc: cb.ResultDesc, completed_at: new Date().toISOString() }).eq("id", r.id);
    return ACCEPTED();
  }
  let receipt: string | null = String(item("MpesaReceiptNumber") || "").toUpperCase() || null;
  let desc = cb.ResultDesc;
  if (receipt) {
    // The same payment may already have arrived as a direct-payment notice: keep only one record.
    const { data: dup } = await admin.from("mpesa_requests").select("id, used_batch, payer_name")
      .eq("business_id", r.business_id).eq("mpesa_receipt", receipt).neq("id", r.id).maybeSingle();
    if (dup) {
      if (dup.used_batch) { receipt = null; desc = "Paid — already recorded"; }
      else { await admin.from("mpesa_requests").delete().eq("id", dup.id); r.payer_name = dup.payer_name; }
    }
  }
  await admin.from("mpesa_requests").update({
    status: "success", result_code: 0, result_desc: desc, mpesa_receipt: receipt, payer_name: r.payer_name || null,
    paid_amount: Number(item("Amount") || r.amount), paid_phone: item("PhoneNumber") ? String(item("PhoneNumber")) : r.phone,
    transaction_date: item("TransactionDate") ? String(item("TransactionDate")) : null, completed_at: new Date().toISOString(),
  }).eq("id", r.id);
  return ACCEPTED();
}

async function c2bResult(accountId: string, token: string, validation: boolean, req: Request) {
  if (validation) return json({ ResultCode: "0", ResultDesc: "Accepted" });
  const b = await req.json().catch(() => null);
  const { data: acc } = await admin.from("mpesa_accounts").select("*").eq("id", accountId).maybeSingle();
  if (!acc || !b || !acc.c2b_token_hash || acc.c2b_token_hash !== await sha256(token) || !b.TransID) return ACCEPTED();

  const receipt = String(b.TransID).toUpperCase();
  const { data: exists } = await admin.from("mpesa_requests").select("id, payer_name")
    .eq("business_id", acc.business_id).eq("mpesa_receipt", receipt).maybeSingle();
  if (exists) {               // a prompt payment we already know: just add the name
    if (!exists.payer_name) await admin.from("mpesa_requests").update({ payer_name: payerName(b) }).eq("id", exists.id);
    return ACCEPTED();
  }
  // Which branch? The account whose Till/Paybill number received it (a branch's own one first).
  const { data: all } = await admin.from("mpesa_accounts").select("id, branch_id, shortcode, till_number").eq("business_id", acc.business_id);
  const to = String(b.BusinessShortCode || "");
  // deno-lint-ignore no-explicit-any
  const list = (all || []) as any[];
  const target = list.find((x) => x.branch_id && (x.till_number === to || (!x.till_number && x.shortcode === to)))
    || list.find((x) => x.till_number === to || x.shortcode === to) || acc;
  const amount = Number(b.TransAmount) || 0;
  const { error } = await admin.from("mpesa_requests").insert({
    business_id: acc.business_id, branch_id: target.branch_id, account_id: target.id, source: "c2b", status: "success",
    phone: b.MSISDN ? String(b.MSISDN).slice(0, 64) : null, paid_phone: b.MSISDN ? String(b.MSISDN).slice(0, 64) : null,
    amount: amount > 0 ? amount : 0.01, paid_amount: amount, mpesa_receipt: receipt, payer_name: payerName(b),
    account_reference: b.BillRefNumber ? String(b.BillRefNumber).slice(0, 40) : null,
    transaction_date: b.TransTime ? String(b.TransTime) : null, result_code: 0,
    result_desc: `${b.TransactionType || "Payment"} to ${to}`, completed_at: new Date().toISOString(),
  });
  if (error && !/duplicate|unique/i.test(error.message)) console.error("c2b insert failed", error.message);
  return ACCEPTED();
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const url = new URL(req.url);
  const parts = url.pathname.split("/").filter(Boolean);           // [..., "payhook", kind, id, token, v?]
  const at = parts.indexOf("payhook");
  const [kind, id, token, extra] = at >= 0 ? parts.slice(at + 1) : [];
  try {
    if (kind === "stk") return await stkResult(id || "", token || "", req);
    if (kind === "c2b") return await c2bResult(id || "", token || "", extra === "v", req);
    if (req.method !== "POST") throw new HttpError(405, "Use POST");
    const body = await req.json().catch(() => ({}));
    switch (body.action) {
      case "stk":          return json(await stk(req, body));
      case "status":       return json(await status(req, body));
      case "test":         return json(await test(req, body));
      case "register_c2b": return json(await registerC2B(req, body));
      default:             throw new HttpError(400, "Unknown action");
    }
  } catch (e) {
    if (kind === "stk" || kind === "c2b") return ACCEPTED();      // never make Safaricom retry forever
    return json({ error: e instanceof Error ? e.message : String(e) }, e instanceof HttpError ? e.status : 500);
  }
});
