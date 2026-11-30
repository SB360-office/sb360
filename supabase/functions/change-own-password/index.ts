// SB 360: mark the authenticated employee's first-login password change as complete.
// Deploy as Supabase Edge Function: change-own-password
// Required secret: SUPABASE_SERVICE_ROLE_KEY (available in Supabase Edge Function secrets).
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  const respond = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });

  if (req.method !== "POST") return respond({ success: false, error: "Method not allowed" }, 405);

  const authHeader = req.headers.get("Authorization");
  if (!authHeader?.startsWith("Bearer ")) return respond({ success: false, error: "Please login first" }, 401);

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceKey) return respond({ success: false, error: "Server configuration is incomplete" }, 500);

  const admin = createClient(supabaseUrl, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const token = authHeader.slice("Bearer ".length);
  const { data: userData, error: userError } = await admin.auth.getUser(token);
  if (userError || !userData.user) return respond({ success: false, error: "Invalid or expired session" }, 401);

  // The client must change the password through Supabase Auth before calling this function.
  let body: { passwordChanged?: boolean };
  try {
    body = await req.json();
  } catch {
    return respond({ success: false, error: "Invalid request body" }, 400);
  }
  if (body.passwordChanged !== true) return respond({ success: false, error: "Password change confirmation required" }, 400);

  const { error: updateError } = await admin
    .from("profiles")
    .update({ must_change_password: false })
    .eq("id", userData.user.id);

  if (updateError) return respond({ success: false, error: "Could not update password-change status" }, 500);
  return respond({ success: true });
});
