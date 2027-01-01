import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { execFileSync } from "node:child_process";
import { hashCode } from "../lib/access.js";
import { createCallHandlers } from "../lib/call-handler.js";
import { createHangUpLater, isSigned } from "../lib/hang-up-later.js";
import { LIMITS } from "../lib/limits.js";
import { MESSAGES, createLiveCalls } from "../lib/live-calls.js";
import { resetCounts } from "../scripts/access.js";
import { createRedis, createRedisAccess, createRedisStore } from "../lib/redis.js";

const PAGE = "https://site.test", TARGET = `${PAGE}/api/hangup`, CODE = "made-up-code-for-hosted-tests", KEY = "sig_test";
const OFF = "Live calls are off right now. You can still play the sample calls.";
const sign = (body, { key = KEY, claims = {} } = {}) => {
  const time = Math.floor(Date.now() / 1000), part = (v) => Buffer.from(JSON.stringify(v)).toString("base64url");
  const text = `${part({ alg: "HS256", typ: "JWT" })}.${part({ iss: "Upstash", sub: TARGET, exp: time + 300, nbf: time, body: createHash("sha256").update(body).digest("base64url") + "=", ...claims })}`;
  return `${text}.${createHmac("sha256", key).update(text).digest("base64url")}`;
};

/** A made-up database, delivery service and OpenAI. copies() makes another copy of the server that shares them. */
function setup({ daily = 20 } = {}) {
  const t = { data: new Map([["access", JSON.stringify({ live: true, invites: [{ id: "a", hash: hashCode(CODE), daily, on: true }] })]]), broken: {}, booked: [], started: 0, hungUp: [] };
  const database = async (url, init) => {
    await new Promise((done) => setTimeout(done, Math.random() * 3));
    if (t.broken.database) throw new Error("unreachable");
    const [name, ...args] = JSON.parse(init.body);
    if (name === "GET") return Response.json({ result: t.data.get(args[0]) ?? null });
    const [, , key, before, after] = args;
    if (t.broken.saving) return Response.json({ error: "READONLY" }, { status: 400 });
    if ((t.data.get(key) ?? "") !== before) return Response.json({ result: 0 });
    t.data.set(key, after);
    return Response.json({ result: 1 });
  };
  const delivery = async (url, init) => {
    if (t.broken.delivery) return Response.json({ error: "quota" }, { status: 429 });
    t.booked.push({ url, delay: init.headers["Upstash-Delay"], body: init.body });
    return Response.json({ messageId: "m" });
  };
  const openai = async (url) => {
    if (url.endsWith("/hangup")) { t.hungUp.push(url.split("/").at(-2)); return new Response(null, { status: t.broken.hangup ? 500 : 200 }); }
    t.started += 1;
    if (t.broken.afterStart) t.broken.database = true;
    return new Response("v=0", { status: 201, headers: { Location: `/v1/realtime/calls/rtc_${t.started}` } });
  };
  t.copy = () => {
    const redis = createRedis({ url: "https://db.test", token: "x", fetch: database });
    const live = createLiveCalls({ store: createRedisStore(redis), access: createRedisAccess(redis), getKey: () => "sk-x", fetch: openai, later: () => assert.fail("A timer was used"), hangUpLater: createHangUpLater({ token: "x", target: TARGET, fetch: delivery }) });
    const h = createCallHandlers({ live, getClient: () => null, signing: { target: TARGET, keys: [KEY, "sig_next"] } });
    return async (name, { ip = "1.1.1.1", body = { sdp: "v=0" }, code = CODE, headers = {} } = {}) => {
      const r = await h[name](new Request(`${PAGE}/api/${name}`, { method: "POST", headers: { origin: PAGE, "x-real-ip": ip, ...(code && { "x-invite": code }), ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) }));
      return { status: r.status, body: await r.json() };
    };
  };
  return t;
}

test("Many copies of the site share one total, even when everyone presses at once", async (c) => {
  c.mock.method(console, "error", () => {});
  const t = setup(), copies = Array.from({ length: 8 }, t.copy);
  const all = await Promise.all(Array.from({ length: 40 }, (_, i) => copies[i % 8]("call", { ip: `5.5.5.${i}` })));
  assert.equal(all.filter((r) => r.status === 200).length, LIMITS.siteCalls);
  assert.equal(t.started, LIMITS.siteCalls);
  assert.equal(JSON.parse(t.data.get("usage")).site, LIMITS.siteCalls);
});

test("One visitor using up three calls leaves the rest for someone else", async () => {
  const t = setup({ daily: 5 }), send = t.copy();
  const one = async (ip) => { const r = await send("call", { ip }); if (r.body.id) await send("end", { body: { id: r.body.id } }); return r.status; };
  assert.deepEqual([await one("1.1.1.1"), await one("1.1.1.1"), await one("1.1.1.1"), await one("1.1.1.1")], [200, 200, 200, 429]);
  assert.deepEqual([await one("2.2.2.2"), await one("2.2.2.2"), await one("3.3.3.3")], [200, 200, 429]);
});

test("If the database can't be reached, live calls are off and OpenAI is never called", async (c) => {
  c.mock.method(console, "error", () => {});
  for (const broken of ["database", "saving"]) {
    const t = setup(), send = t.copy();
    t.broken[broken] = true;
    assert.deepEqual([(await send("call")).body.error, (await send("access")).body.message, (await send("access")).body.live], [OFF, OFF, false]);
    assert.equal(t.started, 0);
    assert.equal((await send("review", { body: { id: "x", lines: [{ speaker: "caller", text: "Hi" }] } })).status, broken === "database" ? 503 : 503);
  }
});

test("If the database is lost just after a call starts, that call is hung up at once", async (c) => {
  c.mock.method(console, "error", () => {});
  const t = setup();
  t.broken.afterStart = true;
  assert.equal((await t.copy()("call")).body.error, OFF);
  assert.deepEqual(t.hungUp, ["rtc_1"]);
});

test("If the hang-up can't be booked, the call is ended, not counted, and never reaches the visitor", async (c) => {
  c.mock.method(console, "error", () => {});
  const t = setup();
  t.broken.delivery = true;
  const r = await t.copy()("call");
  assert.deepEqual([r.body.error, r.body.sdp], [OFF, undefined]);
  assert.deepEqual(t.hungUp, ["rtc_1"]);
  assert.equal(JSON.parse(t.data.get("usage")).site, 0);
});

test("The booked message hangs up at three minutes with the page closed and the first server gone", async (c) => {
  c.mock.method(console, "error", () => {});
  const t = setup();
  await t.copy()("call");
  const [{ url, delay, body }] = t.booked;
  assert.equal(url, `https://qstash.upstash.io/v2/publish/${TARGET}`);
  assert.equal(delay, "183s");
  const send = t.copy(), headers = { "upstash-signature": sign(body) };
  t.broken.hangup = true;
  assert.equal((await send("hangup", { body, headers })).status, 500); // So it's sent again.
  t.broken = { database: true };
  assert.equal((await send("hangup", { body, headers })).status, 200);
  assert.equal(t.hungUp.at(-1), "rtc_1");
});

test("Nobody else can use the hang-up address", async () => {
  const t = setup(), send = t.copy(), body = JSON.stringify({ id: "x", openaiId: "rtc_1" });
  const past = Math.floor(Date.now() / 1000) - 600;
  for (const signature of ["", "a.b.c", sign(body, { key: "wrong" }), sign("other"), sign(body, { claims: { sub: "https://else.test" } }), sign(body, { claims: { iss: "me" } }), sign(body, { claims: { exp: past } }), `${sign(body)}.x`]) {
    assert.equal((await send("hangup", { body, headers: { "upstash-signature": signature } })).status, 401);
  }
  assert.equal(t.hungUp.length, 0);
  assert.ok(isSigned({ signature: sign(body, { key: "sig_next" }), body, target: TARGET, keys: [KEY, "sig_next"] }));
  assert.ok(!isSigned({ signature: sign(body, { key: "" }), body, target: TARGET, keys: [undefined, ""] }));
});

test("Online, live calls stay off unless every setting is there", () => {
  const run = (env) => execFileSync("node", ["-e", `import(${JSON.stringify(new URL("../lib/setup.js", import.meta.url).href)}).then((m) => console.log(m.live !== null))`], { env: { PATH: process.env.PATH, VERCEL: "1", ...env }, encoding: "utf8" }).trim();
  const all = { VERCEL_ENV: "production", VERCEL_PROJECT_PRODUCTION_URL: "x.test", KV_REST_API_URL: "https://x.test", KV_REST_API_TOKEN: "x", QSTASH_TOKEN: "x", QSTASH_CURRENT_SIGNING_KEY: "x" };
  assert.equal(run(all), "true");
  for (const name of Object.keys(all)) assert.equal(run({ ...all, [name]: name === "VERCEL_ENV" ? "preview" : "" }), "false", name);
  assert.equal(MESSAGES.off, OFF);
});

test("Resetting today's count gives calls back and leaves the invite and open calls alone", async () => {
  const t = setup({ daily: 5 }), send = t.copy();
  for (let i = 0; i < 3; i += 1) await send("end", { body: { id: (await send("call")).body.id } });
  assert.equal((await send("call")).status, 429);
  const open = (await send("call", { ip: "2.2.2.2" })).body.id, access = t.data.get("access");
  const state = JSON.parse(t.data.get("usage"));
  resetCounts(state);
  t.data.set("usage", JSON.stringify(state));
  assert.equal(t.data.get("access"), access);
  assert.ok(Object.hasOwn(state.calls, open));
  assert.equal((await send("call")).status, 200);
});
