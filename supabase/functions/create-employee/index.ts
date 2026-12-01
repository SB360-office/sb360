import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const reply = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return reply({ error: "Method not allowed" }, 405);

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader?.startsWith("Bearer ")) {
      return reply({ error: "Please login as Admin first" }, 401);
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!supabaseUrl || !serviceKey) {
      return reply({ error: "Server configuration missing" }, 500);
    }

    const adminClient = createClient(supabaseUrl, serviceKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const token = authHeader.slice("Bearer ".length);
    const { data: authData, error: authError } = await adminClient.auth.getUser(token);
    if (authError || !authData.user) return reply({ error: "Invalid login session" }, 401);

    const { data: adminProfile, error: profileError } = await adminClient
      .from("profiles")
      .select("role")
      .eq("id", authData.user.id)
      .single();

    if (profileError || adminProfile?.role !== "admin") {
      return reply({ error: "Admin permission required" }, 403);
    }

    let body: { full_name?: unknown; username?: unknown; password?: unknown };
    try {
      body = await req.json();
    } catch {
      return reply({ error: "Invalid request body" }, 400);
    }

    const fullName = String(body.full_name ?? "").trim();
    const username = String(body.username ?? "").trim().toLowerCase();
    const password = String(body.password ?? "");

    if (!fullName || fullName.length > 100) {
      return reply({ error: "Enter a valid employee name" }, 400);
    }
    if (!/^[a-z0-9]{4,30}$/.test(username)) {
      return reply({ error: "Login ID must contain 4 to 30 letters or numbers" }, 400);
    }
    if (password.length < 8 || password.length > 72) {
      return reply({ error: "Password must be 8 to 72 characters" }, 400);
    }

    // Internal-only identity for Supabase Auth. Employees use username + password in the app.
    const email = `${username}@users.sb360.invalid`;

    // First look for an existing SB 360 profile. This prevents duplicate Auth users.
    const { data: existingProfile, error: lookupError } = await adminClient
      .from("profiles")
      .select("id, username")
      .eq("username", username)
      .maybeSingle();

    if (lookupError) {
      return reply({ error: "Could not check existing employee profile: " + lookupError.message }, 500);
    }

    let employeeId: string;
    let action: "created" | "updated";

    if (existingProfile?.id) {
      // Existing employee: keep the same Auth user ID and reset password from Admin.
      const { data: updatedAuth, error: updateAuthError } = await adminClient.auth.admin.updateUserById(
        existingProfile.id,
        {
          password,
          email,
          user_metadata: { full_name: fullName },
        },
      );

      if (updateAuthError || !updatedAuth.user) {
        return reply({
          error: "Existing employee was found, but its login could not be updated: " +
            (updateAuthError?.message || "Unknown Auth error"),
        }, 400);
      }

      employeeId = updatedAuth.user.id;
      action = "updated";
    } else {
      // If an Auth user exists without a profile, reuse it rather than attempting a duplicate create.
      let existingAuthUser: { id: string } | null = null;
      for (let page = 1; page <= 20; page++) {
        const { data: usersPage, error: listError } = await adminClient.auth.admin.listUsers({
          page,
          perPage: 100,
        });
        if (listError) return reply({ error: "Could not check existing login: " + listError.message }, 500);
        const match = usersPage.users.find((u) => (u.email || "").toLowerCase() === email);
        if (match) {
          existingAuthUser = { id: match.id };
          break;
        }
        if (usersPage.users.length < 100) break;
      }

      if (existingAuthUser) {
        const { data: updatedAuth, error: updateAuthError } = await adminClient.auth.admin.updateUserById(
          existingAuthUser.id,
          { password, email, user_metadata: { full_name: fullName } },
        );
        if (updateAuthError || !updatedAuth.user) {
          return reply({ error: "Existing login could not be updated: " + (updateAuthError?.message || "Unknown Auth error") }, 400);
        }
        employeeId = updatedAuth.user.id;
        action = "updated";
      } else {
        const { data: created, error: createError } = await adminClient.auth.admin.createUser({
          email,
          password,
          email_confirm: true,
          user_metadata: { full_name: fullName },
        });
        if (createError || !created.user) {
          return reply({ error: createError?.message || "Employee creation failed" }, 400);
        }
        employeeId = created.user.id;
        action = "created";
      }
    }

    // Upsert ensures a profile exists for both newly-created and previously-existing Auth users.
    const { error: upsertError } = await adminClient.from("profiles").upsert({
      id: employeeId,
      full_name: fullName,
      email,
      username,
      role: "employee",
      must_change_password: true,
    }, { onConflict: "id" });

    if (upsertError) {
      // Only roll back a newly-created Auth user. Never delete an existing employee on update failure.
      if (action === "created") await adminClient.auth.admin.deleteUser(employeeId);
      return reply({
        error: "Profile could not be saved. " +
          (action === "created" ? "New login was rolled back. " : "Existing login was kept. ") +
          upsertError.message,
      }, 500);
    }

    return reply({
      success: true,
      action,
      message: action === "created"
        ? "Employee login created successfully"
        : "Existing employee login updated successfully",
      employee: {
        id: employeeId,
        full_name: fullName,
        username: username.toUpperCase(),
        must_change_password: true,
      },
    });
  } catch (error) {
    return reply({
      error: error instanceof Error ? error.message : "Unexpected server error",
    }, 500);
  }
});
