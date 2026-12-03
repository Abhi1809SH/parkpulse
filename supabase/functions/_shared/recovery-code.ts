const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function normalizePhone(input: unknown) {
  let digits = String(input ?? "").trim().replace(/\D/g, "");
  if (digits.startsWith("00")) digits = digits.slice(2);
  if (digits.length === 10) digits = "91" + digits;
  if (digits.length < 10 || digits.length > 15) throw new Error("INVALID_PHONE");
  return "+" + digits;
}

export function newRecoveryCode() {
  const random = crypto.getRandomValues(new Uint8Array(12));
  const chars = Array.from(random, (byte) => alphabet[byte & 31]).join("");
  return `${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
}

export async function sha256(value: string) {
  const bytes = new TextEncoder().encode(value.trim().toUpperCase());
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
