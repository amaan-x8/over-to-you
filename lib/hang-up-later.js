// Books a message that tells this site to hang up a call. A delivery service holds it and tries again if it isn't received,
// so a call ends on time even if the visitor closes the page or this server stops.
import { createHash, createHmac, timingSafeEqual } from "node:crypto";

/** Throws unless the message is safely booked. */
export function createHangUpLater({ token, service = "https://qstash.upstash.io", target, fetch = globalThis.fetch }) {
  return async ({ id, openaiId, ms }) => {
    const response = await fetch(`${service.replace(/\/$/, "")}/v2/publish/${target}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        "Upstash-Delay": `${Math.ceil(ms / 1000)}s`,
        "Upstash-Retries": "3",
        "Upstash-Retry-Delay": "5000",
        "Upstash-Timeout": "30s",
      },
      body: JSON.stringify({ id, openaiId }),
      signal: AbortSignal.timeout(6000),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok || !body.messageId) throw Object.assign(new Error("The hang-up couldn't be booked."), { status: response.status });
  };
}

/** True only for a message the delivery service signed, for this address, with this exact body. */
export function isSigned({ signature, body, target, keys, now = Date.now }) {
  const [head, claims, seal, extra] = String(signature ?? "").split(".");
  if (!seal || extra !== undefined) return false;
  const given = Buffer.from(seal, "base64url");
  const good = keys.filter(Boolean).some((key) => {
    const real = createHmac("sha256", key).update(`${head}.${claims}`).digest();
    return given.length === real.length && timingSafeEqual(given, real);
  });
  if (!good) return false;
  try {
    const { iss, sub, exp, nbf, body: hash } = JSON.parse(Buffer.from(claims, "base64url"));
    const time = now() / 1000;
    return iss === "Upstash" && sub === target && exp > time - 5 && nbf < time + 5 &&
      String(hash).replace(/=+$/, "") === createHash("sha256").update(body).digest("base64url");
  } catch {
    return false;
  }
}
