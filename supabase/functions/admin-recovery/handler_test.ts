import assert from "node:assert/strict";
import { sha256 } from "../_shared/recovery-code.ts";
import { createAdminRecoveryHandler } from "./handler.ts";

const origin = "https://example.test";
const owner = "00000000-0000-4000-8000-000000000001";
const otherAdmin = "00000000-0000-4000-8000-000000000002";
const requestId = "00000000-0000-4000-8000-000000000003";
const body = {
  phone: "99999 00001",
  identity_verified: true,
  verification_reference: "TEST-42",
  request_id: requestId,
};

function request(method: string, token?: string, payload?: object, fromOrigin = origin) {
  const headers = new Headers({ Origin: fromOrigin, "Content-Type": "application/json" });
  if (token) headers.set("Authorization", `Bearer ${token}`);
  return new Request("https://api.example.test/functions/v1/admin-recovery", {
    method,
    headers,
    body: payload ? JSON.stringify(payload) : undefined,
  });
}

function fixture(options: { allowedUserId?: string; isAdmin?: boolean; result?: string } = {}) {
  const calls: Record<string, string>[] = [];
  const handler = createAdminRecoveryHandler({
    appOrigin: origin,
    allowedUserId: options.allowedUserId ?? owner,
    authenticatedUser: (token) => Promise.resolve(token === "owner" ? owner : token === "other-admin" ? otherAdmin : null),
    isAdmin: () => Promise.resolve(options.isAdmin ?? true),
    rotate: (args) => {
      calls.push(args);
      return Promise.resolve(options.result ?? "ok");
    },
  });
  return { handler, calls };
}

Deno.test("only the configured current admin can view or use recovery access", async () => {
  const { handler, calls } = fixture();
  assert.equal((await handler(request("GET"))).status, 401);
  assert.equal((await handler(request("POST", "invalid-token", body))).status, 401);
  assert.equal((await handler(request("GET", "other-admin"))).status, 403);
  assert.equal((await handler(request("POST", "other-admin", body))).status, 403);
  assert.equal((await fixture({ allowedUserId: "" }).handler(request("GET", "owner"))).status, 403);
  assert.equal((await fixture({ isAdmin: false }).handler(request("POST", "owner", body))).status, 403);
  assert.equal((await handler(request("POST", "owner", body, "https://other.example.test"))).status, 403);
  assert.deepEqual(await (await handler(request("GET", "owner"))).json(), { allowed: true });
  assert.deepEqual(calls, []);
});

Deno.test("rotation requires verification; stores only a hash and returns a one-time no-store response", async () => {
  const { handler, calls } = fixture();
  assert.equal((await handler(request("POST", "owner", { ...body, identity_verified: false }))).status, 400);
  assert.equal((await handler(request("POST", "owner", { ...body, verification_reference: "" }))).status, 400);
  assert.equal((await handler(request("POST", "owner", { ...body, phone: "not a phone" }))).status, 400);
  assert.deepEqual(calls, []);

  const response = await handler(request("POST", "owner", body));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  const payload = await response.json();
  assert.match(payload.recovery_code, /^[A-HJ-NP-Z2-9]{4}(-[A-HJ-NP-Z2-9]{4}){2}$/);
  assert.deepEqual(calls, [{
    p_actor_id: owner,
    p_phone: "+919999900001",
    p_new_code_hash: await sha256(payload.recovery_code),
    p_verification_reference: "TEST-42",
    p_request_id: requestId,
  }]);
});

Deno.test("a replay, unavailable account or active recovery never returns a replacement code", async () => {
  for (const [result, status, error] of [
    ["already_used", 409, "REQUEST_ALREADY_USED"],
    ["not_found", 404, "RECOVERY_ACCOUNT_NOT_FOUND"],
    ["in_progress", 409, "RECOVERY_IN_PROGRESS"],
    ["forbidden", 403, "FORBIDDEN"],
  ] as const) {
    const response = await fixture({ result }).handler(request("POST", "owner", body));
    assert.equal(response.status, status);
    assert.deepEqual(await response.json(), { error });
  }
});
