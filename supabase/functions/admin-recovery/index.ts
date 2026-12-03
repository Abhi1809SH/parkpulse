import { createClient } from "npm:@supabase/supabase-js@2.106.0";
import { createAdminRecoveryHandler } from "./handler.ts";

const url = Deno.env.get("SUPABASE_URL")!;
const authOptions = { persistSession: false, autoRefreshToken: false };
const auth = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, { auth: authOptions });
const admin = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: authOptions });

Deno.serve(createAdminRecoveryHandler({
  appOrigin: Deno.env.get("PARKPULSE_APP_ORIGIN") ?? "https://abhi1809sh.github.io",
  allowedUserId: Deno.env.get("PARKPULSE_RECOVERY_ADMIN_ID") ?? "",
  async authenticatedUser(token) {
    const { data, error } = await auth.auth.getUser(token);
    return error ? null : data.user?.id ?? null;
  },
  async isAdmin(userId) {
    const { data, error } = await admin.from("profiles").select("role").eq("id", userId).maybeSingle();
    if (error) throw new Error("ADMIN_LOOKUP_FAILED");
    return data?.role === "admin";
  },
  async rotate(args) {
    const { data, error } = await admin.rpc("parkpulse_admin_rotate_recovery", args);
    if (error) throw new Error("ROTATION_FAILED");
    return data;
  },
}));
