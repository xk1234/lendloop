const encoder = new TextEncoder();
const WINDOW_MS = 5 * 60_000;

async function hmac(value: string, secret: string) {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
  const digest = await crypto.subtle.sign("HMAC", key, encoder.encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function signed(operation: string, data: unknown, secret: string) {
  const payload = JSON.stringify({ operation, ...data as object });
  const timestamp = Date.now();
  return { timestamp, payload, signature: await hmac(`${timestamp}.${payload}`, secret) };
}

export async function readSigned(body: unknown, operation: string, secret: string) {
  const { timestamp, payload, signature } = body as Record<string, unknown>;
  if (typeof timestamp !== "number" || !Number.isSafeInteger(timestamp) || Math.abs(Date.now() - timestamp) > WINDOW_MS ||
      typeof payload !== "string" || payload.length > 16_384 || typeof signature !== "string" || !/^[0-9a-f]{64}$/.test(signature)) {
    throw new Error("Invalid signed request");
  }
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  const bytes = new Uint8Array((signature.match(/../g) ?? []).map((pair) => Number.parseInt(pair, 16)));
  if (!await crypto.subtle.verify("HMAC", key, bytes, encoder.encode(`${timestamp}.${payload}`))) throw new Error("Invalid signed request");
  const data = JSON.parse(payload);
  if (data.operation !== operation) throw new Error("Wrong operation");
  return data as Record<string, unknown>;
}
