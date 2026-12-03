import { createClient } from "npm:@supabase/supabase-js@2.106.0";

import { newRecoveryCode, normalizePhone, sha256 } from "../_shared/recovery-code.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const url = Deno.env.get("SUPABASE_URL")!;
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
const admin = createClient(url, serviceKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const publicClient = createClient(url, anonKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...cors,
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });
}

function loginEmail(phone: string) {
  return `p${phone.slice(1)}@login.parkpulse.invalid`;
}

function validPassword(password: unknown) {
  const p = String(password ?? "");
  return p.length >= 8 && p.length <= 72;
}

async function sessionFor(email: string, password: string) {
  const { data, error } = await publicClient.auth.signInWithPassword({ email, password });
  if (error || !data.session) return null;
  return {
    access_token: data.session.access_token,
    refresh_token: data.session.refresh_token,
  };
}

type RecoveryBeginResult = {
  status: "ok" | "invalid" | "locked" | "in_progress";
  user_id?: string;
};

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "METHOD_NOT_ALLOWED" }, 405);

  try {
    const body = await req.json().catch(() => ({}));
    const action = String(body.action ?? "");
    const phone = normalizePhone(body.phone);
    const email = loginEmail(phone);

    if (action === "signup") {
      const name = String(body.name ?? "").trim().replace(/\s+/g, " ");
      const password = String(body.password ?? "");
      if (name.length < 2 || name.length > 80) {
        return json({ error: "INVALID_NAME" }, 400);
      }
      if (!validPassword(password)) return json({ error: "WEAK_PASSWORD" }, 400);

      const { data: existing } = await admin
        .from("profiles")
        .select("id")
        .eq("phone", phone)
        .maybeSingle();
      if (existing) return json({ error: "PHONE_ALREADY_REGISTERED" }, 409);

      const { data: created, error: createError } = await admin.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
        user_metadata: { display_name: name, phone },
      });
      if (createError || !created.user) {
        const msg = String(createError?.message ?? "");
        if (/already|registered|exists/i.test(msg)) {
          return json({ error: "PHONE_ALREADY_REGISTERED" }, 409);
        }
        console.error("Phone signup user creation failed");
        return json({ error: "SIGNUP_FAILED" }, 400);
      }

      const code = newRecoveryCode();
      const codeHash = await sha256(code);
      const { error: recError } = await admin.from("account_recovery").insert({
        user_id: created.user.id,
        phone,
        code_hash: codeHash,
      });
      if (recError) {
        console.error("Phone signup could not store the recovery record");
        await admin.auth.admin.deleteUser(created.user.id);
        return json({ error: "SIGNUP_FAILED" }, 500);
      }

      const session = await sessionFor(email, password);
      if (!session) return json({ error: "LOGIN_FAILED" }, 500);
      return json({ ok: true, session, recovery_code: code });
    }

    if (action === "login") {
      const password = String(body.password ?? "");
      if (!validPassword(password)) return json({ error: "INVALID_CREDENTIALS" }, 401);
      const session = await sessionFor(email, password);
      if (!session) return json({ error: "INVALID_CREDENTIALS" }, 401);
      return json({ ok: true, session });
    }

    if (action === "recover") {
      const recoveryCode = String(body.recovery_code ?? "").trim().toUpperCase();
      const newPassword = String(body.new_password ?? "");
      if (!validPassword(newPassword)) return json({ error: "WEAK_PASSWORD" }, 400);

      const claimId = crypto.randomUUID();
      const { data: beginData, error: beginError } = await admin.rpc(
        "parkpulse_begin_phone_recovery",
        {
          p_phone: phone,
          p_code_hash: await sha256(recoveryCode),
          p_claim_id: claimId,
        },
      );

      if (beginError || !beginData || typeof beginData !== "object") {
        console.error("Phone recovery begin failed");
        return json({ error: "RECOVERY_FAILED" }, 500);
      }

      const recovery = beginData as RecoveryBeginResult;
      if (recovery.status === "invalid") return json({ error: "INVALID_RECOVERY" }, 400);
      if (recovery.status === "locked") return json({ error: "RECOVERY_LOCKED" }, 429);
      if (recovery.status === "in_progress") {
        return json({ error: "RECOVERY_IN_PROGRESS" }, 409);
      }

      const userId = recovery.status === "ok" && typeof recovery.user_id === "string"
        ? recovery.user_id
        : "";
      if (!userId) {
        console.error("Phone recovery begin returned an invalid result");
        return json({ error: "RECOVERY_FAILED" }, 500);
      }

      const { error: updateError } = await admin.auth.admin.updateUserById(userId, {
        password: newPassword,
      });
      if (updateError) {
        const authStatus = Number(updateError.status);
        if ([400, 401, 403, 404, 422, 429].includes(authStatus)) {
          await admin.rpc("parkpulse_finish_phone_recovery", {
            p_user_id: userId,
            p_claim_id: claimId,
            p_new_code_hash: null,
          });
        }
        console.error("Phone recovery password update failed", {
          status: Number.isFinite(authStatus) ? authStatus : undefined,
        });
        return json({ error: "RECOVERY_FAILED" }, 500);
      }

      const nextCode = newRecoveryCode();
      const { data: finished, error: finishError } = await admin.rpc(
        "parkpulse_finish_phone_recovery",
        {
          p_user_id: userId,
          p_claim_id: claimId,
          p_new_code_hash: await sha256(nextCode),
        },
      );
      if (finishError || finished !== true) {
        console.error("Phone recovery finish was not confirmed");
        return json({ error: "RECOVERY_FAILED" }, 500);
      }

      const session = await sessionFor(email, newPassword);
      if (!session) return json({ error: "LOGIN_FAILED" }, 500);
      return json({ ok: true, session, recovery_code: nextCode });
    }

    return json({ error: "INVALID_ACTION" }, 400);
  } catch (e) {
    const msg = String(e instanceof Error ? e.message : e);
    if (msg === "INVALID_PHONE") return json({ error: "INVALID_PHONE" }, 400);
    console.error("Phone authentication request failed");
    return json({ error: "REQUEST_FAILED" }, 500);
  }
});
