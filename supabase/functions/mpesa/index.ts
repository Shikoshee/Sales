// REPLACED — do not deploy.
// This function has been replaced by supabase/functions/payhook/index.ts
// (Safaricom refuses callback URLs that contain the word "mpesa").
// If you already deployed a function called "mpesa", you can delete it in
// Supabase → Edge Functions once "payhook" is deployed.
Deno.serve(() => new Response(JSON.stringify({ error: "Use the payhook function" }), { status: 410, headers: { "Content-Type": "application/json" } }));
