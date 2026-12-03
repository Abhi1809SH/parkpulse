import { newRecoveryCode, normalizePhone, sha256 } from "../_shared/recovery-code.ts";

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const casePattern = /^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$/;

type RotateArguments = {
  p_actor_id: string;
  p_phone: string;
  p_new_code_hash: string;
  p_verification_reference: string;
  p_request_id: string;
};

type Dependencies = {
  appOrigin: string;
  allowedUserId: string;
  authenticatedUser: (token: string) => Promise<string | null>;
  isAdmin: (userId: string) => Promise<boolean>;
  rotate: (args: RotateArguments) => Promise<string>;
};

export function createAdminRecoveryHandler(deps: Dependencies) {
  const allowedUserId = deps.allowedUserId.trim().toLowerCase();
  return async (req: Request) => {
    const origin = req.headers.get("origin");
    const headers = new Headers({
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      "Vary": "Origin",
      "Access-Control-Allow-Headers": "authorization, apikey, content-type",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    });
    if (origin === deps.appOrigin) headers.set("Access-Control-Allow-Origin", origin);
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers });

    if (origin && origin !== deps.appOrigin) return json({ error: "FORBIDDEN_ORIGIN" }, 403);
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });
    if (req.method !== "GET" && req.method !== "POST") {
      return json({ error: "METHOD_NOT_ALLOWED" }, 405);
    }

    try {
      const authorization = req.headers.get("authorization") ?? "";
      const token = /^Bearer\s+(\S+)$/i.exec(authorization)?.[1];
      if (!token) return json({ error: "AUTH_REQUIRED" }, 401);
      const userId = (await deps.authenticatedUser(token))?.toLowerCase();
      if (!userId) return json({ error: "AUTH_REQUIRED" }, 401);
      if (!uuidPattern.test(allowedUserId) || userId !== allowedUserId || !(await deps.isAdmin(userId))) {
        return json({ error: "FORBIDDEN" }, 403);
      }

      if (req.method === "GET") return json({ allowed: true });
      const body = await req.json().catch(() => null);
      if (!body || typeof body !== "object" || Array.isArray(body) ||
          typeof body.phone !== "string" || !/^[+0-9() .-]{10,32}$/.test(body.phone) ||
          body.identity_verified !== true ||
          typeof body.verification_reference !== "string" ||
          !casePattern.test(body.verification_reference.trim()) ||
          typeof body.request_id !== "string" || !uuidPattern.test(body.request_id)) {
        return json({ error: "INVALID_REQUEST" }, 400);
      }

      let phone: string;
      try {
        phone = normalizePhone(body.phone);
      } catch {
        return json({ error: "INVALID_REQUEST" }, 400);
      }
      const code = newRecoveryCode();
      const result = await deps.rotate({
        p_actor_id: userId,
        p_phone: phone,
        p_new_code_hash: await sha256(code),
        p_verification_reference: body.verification_reference.trim(),
        p_request_id: body.request_id,
      });

      switch (result) {
        case "ok":
          return json({ recovery_code: code });
        case "not_found":
          return json({ error: "RECOVERY_ACCOUNT_NOT_FOUND" }, 404);
        case "in_progress":
          return json({ error: "RECOVERY_IN_PROGRESS" }, 409);
        case "already_used":
          return json({ error: "REQUEST_ALREADY_USED" }, 409);
        case "forbidden":
          return json({ error: "FORBIDDEN" }, 403);
        default:
          return json({ error: "ROTATION_FAILED" }, 500);
      }
    } catch {
      return json({ error: "ROTATION_FAILED" }, 500);
    }
  };
}
