import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

export const hashCode = (code) => createHash("sha256").update(code).digest("hex");

/** Reads the off switch and invites fresh each time, so a change works at once. No file means everything is off. */
export function createFileAccess(path) {
  return () => {
    try {
      const { live, invites } = JSON.parse(readFileSync(path, "utf8"));
      return { live: live === true, invites: Array.isArray(invites) ? invites : [] };
    } catch {
      return { live: false, invites: [] };
    }
  };
}

/** The invite for a code, or null. Only a fingerprint of each code is ever saved. */
export function findInvite({ invites }, code) {
  if (typeof code !== "string" || code.length < 16 || code.length > 100) return null;
  const hash = hashCode(code);
  return invites.find((i) => i.hash === hash) ?? null;
}
