// A small shared database, reached over the web, so every copy of the site sees the same counts.
const TRIES = 12;
// Saves only if nobody changed the value since it was read, so two requests can't slip through together.
const SAVE = "local now = redis.call('GET', KEYS[1]) or '' if now ~= ARGV[1] then return 0 end redis.call('SET', KEYS[1], ARGV[2]) return 1";

export function createRedis({ url, token, fetch = globalThis.fetch }) {
  return async (...command) => {
    const response = await fetch(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(command),
      signal: AbortSignal.timeout(4000),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok || body.error || !("result" in body)) throw new Error("The database didn't answer.");
    return body.result;
  };
}

/** Keeps the counts under one key. Throws if the database can't be reached. */
export function createRedisStore(redis, key = "usage") {
  return {
    async update(change) {
      for (let i = 0; i < TRIES; i += 1) {
        const before = (await redis("GET", key)) ?? "";
        const state = before ? JSON.parse(before) : {};
        const result = change(state);
        const after = JSON.stringify(state);
        if (after === before || (await redis("EVAL", SAVE, 1, key, before, after)) === 1) return result;
        await new Promise((done) => setTimeout(done, 20 + Math.random() * 60 * (i + 1)));
      }
      throw new Error("The database is too busy.");
    },
  };
}

/** The off switch and invites, read fresh each time. Nothing saved means everything is off. */
export function createRedisAccess(redis, key = "access") {
  return async () => {
    const { live, invites } = JSON.parse((await redis("GET", key)) ?? "{}");
    return { live: live === true, invites: Array.isArray(invites) ? invites : [] };
  };
}
