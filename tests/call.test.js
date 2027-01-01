import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { callSession } from "../lib/agent.js";
import { createCallHandlers } from "../lib/call-handler.js";
import { hashCode } from "../lib/access.js";
import { LIMITS } from "../lib/limits.js";
import { MESSAGES, createLiveCalls } from "../lib/live-calls.js";
import { createMemoryStore } from "../lib/store.js";
import { changeAccess } from "../scripts/access.js";

const REAL = "sk-real-key", PAGE = "http://localhost:4173";
const codeFor = (name) => `${name}-made-up-code-for-tests`;
const invite = (id, daily = 3, on = true) => ({ id, label: id, hash: hashCode(codeFor(id)), daily, on });
const wait = () => new Promise((done) => setImmediate(done));

/** The real server code with a made-up OpenAI and Claude. Nothing here costs money. */
function setup({ settings = { live: true, invites: [invite("a"), invite("b"), invite("big", 20)] }, openai, state = {}, claude } = {}) {
  let time = Date.parse("2030-05-14T15:00:00Z");
  const t = { settings, sent: [], hungUp: [], timers: [], checks: 0, state, skip: (ms) => { time += ms; } };
  const fetch = async (url, init) => {
    if (url.endsWith("/hangup")) { t.hungUp.push(url.split("/").at(-2)); return new Response(null, { status: 200 }); }
    t.sent.push({ url, init });
    return (await openai?.()) ?? new Response("v=0\r\nanswer", { status: 201, headers: { Location: `/v1/realtime/calls/rtc_${t.sent.length}` } });
  };
  const later = (run, ms) => t.timers.push({ run, at: time + ms });
  const client = { messages: { create: claude ?? (async () => { t.checks += 1; return { model: "test", stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: "text", text: JSON.stringify({ ruleId: "asks_person", evidence: ["person"], reason: "They asked.", confidence: "high" }) }] }; }) } };
  t.live = createLiveCalls({ store: createMemoryStore(t.state), access: () => t.settings, getKey: () => REAL, fetch, now: () => time, later });
  const handlers = createCallHandlers({ live: t.live, getClient: () => client });
  t.post = async (name, { code, ip = "1.1.1.1", origin = PAGE, body = {}, headers = {} } = {}) => {
    const response = await handlers[name](new Request(`${PAGE}/api/${name}`, { method: "POST", headers: { ...(origin && { origin }), ...(code && { "x-invite": code }), "x-real-ip": ip, ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) }));
    return { status: response.status, head: response.headers, body: await response.json() };
  };
  t.call = (options) => t.post("call", { code: codeFor("a"), body: { sdp: "v=0\r\noffer" }, ...options });
  t.runTimers = async () => { for (const timer of t.timers.splice(0)) if (timer.at <= time) await timer.run(); else t.timers.push(timer); };
  return t;
}

test("A call starts on the server, and the browser never gets a key", async () => {
  const t = setup();
  const { status, body, head } = await t.call();
  assert.equal(status, 200);
  assert.deepEqual(Object.keys(body).sort(), ["id", "sdp"]);
  assert.doesNotMatch(JSON.stringify([body, [...head]]), /sk-|rtc_|ek_/);
  assert.equal(head.get("cache-control"), "no-store");
  assert.equal(head.get("x-robots-tag"), "noindex");
  assert.equal(t.sent[0].init.headers.Authorization, `Bearer ${REAL}`);
  assert.equal(JSON.parse(t.sent[0].init.body.get("session")).model, "gpt-realtime-2.1-mini");
});

test("No code, a wrong code, or a code in the wrong place never reaches OpenAI", async () => {
  const t = setup();
  const good = codeFor("a");
  for (const code of [undefined, "x", "wrong-code-wrong-code-wrong", good.toUpperCase(), `${good} x`, `${good}a`, good.slice(0, -1), hashCode(good), "a", "__proto__", "x".repeat(5000)]) {
    const { status } = await t.call({ code });
    assert.ok([401, 403].includes(status), code?.slice(0, 30));
  }
  for (const body of [{ sdp: "v=0", invite: good }, { sdp: "v=0", code: good }]) assert.equal((await t.call({ code: undefined, body })).status, 401);
  assert.equal((await t.post("call", { body: { sdp: "v=0" }, headers: { authorization: `Bearer ${good}`, cookie: `invite=${good}` } })).status, 401);
  assert.equal(t.sent.length, 0);
});

test("Other websites and direct requests without the page's origin are refused everywhere", async () => {
  const t = setup();
  for (const name of ["access", "call", "end", "review"]) {
    for (const origin of [null, "https://example.com", "http://localhost:9999", "null"]) assert.equal((await t.post(name, { code: codeFor("a"), origin })).status, 403, name);
  }
  assert.equal(t.sent.length, 0);
});

test("Broken requests are refused and not counted", async () => {
  const t = setup();
  for (const body of ["", "{", "[]", "null", "7", { sdp: 5 }, { sdp: "hello" }, { sdp: `v=0${"x".repeat(40_000)}` }]) assert.equal((await t.call({ body })).status, 400);
  assert.equal(t.sent.length, 0);
  assert.equal((await t.call()).status, 200);
});

test("One visitor can't have two calls open, even by pressing twice at once or using another code", async () => {
  const t = setup();
  const both = await Promise.all([t.call(), t.call(), t.call({ code: codeFor("b") }), t.call({ code: codeFor("big") })]);
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409, 409, 409]);
  assert.equal(t.sent.length, 1);
  await t.post("end", { body: { id: both.find((r) => r.status === 200).body.id } });
  assert.deepEqual(t.hungUp, ["rtc_1"]);
  assert.equal((await t.call()).status, 200);
});

test("A visitor gets three calls a day, and a fresh browser or more codes don't add any", async () => {
  const t = setup();
  const one = async (code) => { const r = await t.call({ code }); if (r.body.id) await t.post("end", { body: { id: r.body.id } }); return r.status; };
  assert.deepEqual([await one(codeFor("big")), await one(codeFor("big")), await one(codeFor("big")), await one(codeFor("big")), await one(codeFor("a")), await one(codeFor("b"))], [200, 200, 200, 429, 429, 429]);
  assert.equal(t.sent.length, 3);
});

test("A home's whole block of newer addresses counts as one visitor", async () => {
  const t = setup();
  const code = codeFor("big");
  for (const n of [1, 2, 3]) { const { body } = await t.call({ code, ip: `2001:db8:1:1::${n}` }); await t.live.end(body.id); }
  assert.equal((await t.call({ code, ip: "2001:db8:1:1:9999::4" })).status, 429);
  assert.equal((await t.call({ code, ip: "2001:db8:1:2::1" })).status, 200);
});

test("Each code has its own daily limit, whatever network it's used from", async () => {
  const t = setup({ settings: { live: true, invites: [invite("a", 2), invite("b", 1)] } });
  const from = (n, id) => t.call({ ip: `9.9.9.${n}`, code: codeFor(id) }).then((r) => r.status);
  assert.deepEqual([await from(1, "a"), await from(2, "a"), await from(3, "a"), await from(4, "b"), await from(5, "b")], [200, 200, 429, 200, 429]);
});

test("The site stops at five calls a day, even when forty people press at once", async () => {
  const t = setup({ settings: { live: true, invites: [invite("big", 20), invite("more", 20)] } });
  const all = await Promise.all(Array.from({ length: 40 }, (_, i) => t.call({ ip: `5.5.5.${i}`, code: codeFor(i % 2 ? "big" : "more") })));
  assert.equal(all.filter((r) => r.status === 200).length, LIMITS.siteCalls);
  assert.equal(LIMITS.siteCalls, 5);
  assert.equal(t.sent.length, 5);
  const refused = await t.call({ ip: "6.6.6.6", code: codeFor("big") });
  assert.equal(refused.body.error, MESSAGES.site);
});

test("The counts survive a restart and start again the next day", async () => {
  const t = setup();
  for (let i = 0; i < 3; i += 1) await t.live.end((await t.call()).body.id);
  const again = setup({ state: JSON.parse(JSON.stringify(t.state)) });
  assert.equal((await again.call()).status, 429);
  again.skip(24 * 3600_000);
  assert.equal((await again.call()).status, 200);
});

test("The server hangs up at three minutes, even if the browser never does", async () => {
  const t = setup();
  await t.call();
  t.skip(LIMITS.callSeconds * 1000);
  await t.runTimers();
  assert.deepEqual(t.hungUp, []);
  t.skip(3000);
  await t.runTimers();
  assert.deepEqual(t.hungUp, ["rtc_1"]);
});

test("A call left open when the server stops is ended after it starts again", async () => {
  const t = setup();
  await t.call();
  const again = setup({ state: JSON.parse(JSON.stringify(t.state)) });
  await again.live.resume();
  again.skip(200_000);
  await again.runTimers();
  assert.deepEqual(again.hungUp, ["rtc_1"]);
});

test("Hanging up before the call connects still ends it", async () => {
  const t = setup({ openai: async () => { await t.live.end(Object.keys(t.state.calls)[0]); } });
  await t.call();
  assert.deepEqual(t.hungUp, ["rtc_1"]);
});

test("If OpenAI refuses, the visitor sees a plain message, isn't charged a call, and nothing secret is logged", async (c) => {
  const log = c.mock.method(console, "error", () => {});
  for (const openai of [async () => new Response(REAL, { status: 500 }), async () => { throw new Error(REAL); }, async () => new Response("v=0", { status: 201 })]) {
    const t = setup({ openai });
    for (let i = 0; i < 5; i += 1) {
      const r = await t.call();
      assert.equal(r.status, 502);
      assert.equal(r.body.error, MESSAGES.failed);
    }
    assert.equal(t.state.site, 0);
  }
  assert.doesNotMatch(JSON.stringify(log.mock.calls.map((m) => m.arguments)), /sk-/);
});

test("With no credit at OpenAI or Claude, everything says live calls are off, then tries again later", async (c) => {
  c.mock.method(console, "error", () => {});
  const noCredit = [() => Response.json({ error: { code: "insufficient_quota" } }, { status: 429 }), () => Response.json({ error: { type: "billing_error" } }, { status: 402 }), () => new Response("", { status: 401 })];
  for (const answer of noCredit) {
    const t = setup({ openai: async () => answer() });
    const r = await t.call();
    assert.deepEqual([r.body.reason, r.body.error], ["off", "Live calls are off right now. You can still play the sample calls."]);
    assert.equal((await t.post("access", { code: codeFor("b"), ip: "2.2.2.2" })).body.message, MESSAGES.off);
    assert.equal(t.state.site, 0);
    t.skip(11 * 60_000);
    assert.equal((await t.post("access", { code: codeFor("b"), ip: "2.2.2.2" })).body.live, true);
  }
  for (const error of [Object.assign(new Error("Your credit balance is too low to access the API."), { status: 400 }), Object.assign(new Error("x"), { status: 402 })]) {
    const t = setup({ claude: async () => { throw error; } });
    const { body } = await t.call();
    const r = await t.post("review", { body: { id: body.id, lines: [{ speaker: "caller", text: "Hi" }] } });
    assert.equal(r.body.error, MESSAGES.off);
    assert.equal((await t.call({ ip: "3.3.3.3" })).body.error, MESSAGES.off);
  }
  const busy = setup({ openai: async () => Response.json({ error: { code: "rate_limit_exceeded" } }, { status: 429 }) });
  assert.equal((await busy.call()).body.reason, "failed");
});

test("The off switch stops calls at once, and turning off one invite leaves the others", async () => {
  const t = setup();
  t.settings = { ...t.settings, invites: t.settings.invites.map((i) => (i.id === "a" ? { ...i, on: false } : i)) };
  assert.equal((await t.call()).status, 403);
  const b = await t.call({ code: codeFor("b") });
  assert.equal(b.status, 200);
  await t.live.end(b.body.id);
  t.settings = { ...t.settings, live: false };
  const off = await t.call({ code: codeFor("b") });
  assert.deepEqual([off.status, off.body.error], [503, MESSAGES.off]);
  assert.equal(t.sent.length, 1);
  assert.match(MESSAGES.off, /sample calls/);
});

test("Only a real call can be reviewed, twice at most, and only while it's recent", async () => {
  const t = setup();
  const lines = [{ speaker: "caller", text: "I want a person" }, { speaker: "agent", text: "Connecting you.", transfer: true }];
  for (const id of ["made-up", "__proto__", "constructor", "toString"]) assert.equal((await t.post("review", { body: { id, lines } })).status, 429);
  const { body } = await t.call();
  const review = (more = {}) => t.post("review", { body: { id: body.id, lines, ...more } });
  assert.equal((await review({ lines: [] })).status, 400);
  assert.equal((await review({ lines: Array(41).fill(lines[0]) })).status, 400);
  assert.equal((await review({ lines: [{ speaker: "caller", text: "x".repeat(1501) }] })).status, 400);
  assert.equal((await review({ lines: Array(10).fill({ speaker: "caller", text: "x".repeat(900) }) })).status, 400);
  const first = await review();
  assert.equal(first.status, 200);
  assert.deepEqual(first.body.lines.map((c) => c?.decision ?? null), ["handoff_now", null]);
  assert.deepEqual([(await review()).status, (await review()).status, (await review()).status], [200, 429, 429]);
  assert.equal(t.checks, 2);
  await t.live.end(body.id);
  const later = (await t.call()).body.id;
  t.skip(60 * 60_000);
  assert.equal((await t.post("review", { body: { id: later, lines } })).status, 429);
});

test("A failed review says so and never looks like a result", async (c) => {
  c.mock.method(console, "error", () => {});
  const t = setup({ claude: async () => { throw new Error("down"); } });
  const { body } = await t.call();
  const r = await t.post("review", { body: { id: body.id, lines: [{ speaker: "caller", text: "Hi" }] } });
  assert.equal(r.status, 503);
  assert.deepEqual(Object.keys(r.body), ["error"]);
});

test("No names, words, codes or network addresses are kept", async () => {
  const t = setup();
  const { body } = await t.call({ ip: "203.0.113.9" });
  await t.post("review", { body: { id: body.id, lines: [{ speaker: "caller", text: "Dana wants a person" }] } });
  assert.doesNotMatch(JSON.stringify(t.state), /203\.0|Dana|person|made-up-code|sk-/);
});

test("Without a place to keep counts, live calls stay off", async () => {
  const h = createCallHandlers({ live: null, getClient: () => null });
  const request = () => new Request(`${PAGE}/api/x`, { method: "POST", headers: { origin: PAGE, "x-invite": codeFor("a") }, body: JSON.stringify({ sdp: "v=0", id: "x", lines: [{ speaker: "caller", text: "Hi" }] }) });
  assert.equal((await h.call(request())).status, 503);
  assert.equal((await (await h.access(request())).json()).live, false);
  assert.equal((await h.review(request())).status, 429);
});

test("Invites are made, listed and turned off one at a time, and codes aren't saved", () => {
  let { settings, say } = changeAccess({}, ["invite", "add", "Guest 1", "2"]);
  const code = say.match(/#invite=([\w-]+)/)[1];
  assert.ok(code.length >= 20);
  assert.ok(!JSON.stringify(settings).includes(code));
  assert.equal(settings.live, false);
  settings = changeAccess(settings, ["invite", "add", "Guest 2"]).settings;
  settings = changeAccess(settings, ["calls", "on"]).settings;
  settings = changeAccess(settings, ["invite", "off", "Guest 1"]).settings;
  assert.deepEqual(settings.invites.map((i) => [i.label, i.daily, i.on]), [["Guest 1", 2, false], ["Guest 2", 3, true]]);
  assert.ok(settings.live);
  for (const bad of [["invite", "add", "Guest 1"], ["invite", "add"], ["invite", "add", "X", "21"], ["invite", "off", "Nobody"], ["calls", "maybe"]]) assert.throws(() => changeAccess(settings, bad));
});

test("The agent's voice and turn taking are set, and it never sees the checker's rules", () => {
  const session = callSession(new Date("2030-05-14T15:00:00Z"));
  assert.equal(session.audio.output.voice, "marin");
  assert.deepEqual(session.audio.input.turn_detection, { type: "server_vad", silence_duration_ms: 650, idle_timeout_ms: 8000, create_response: true, interrupt_response: true });
  const text = JSON.stringify(session);
  const { rules } = JSON.parse(readFileSync(new URL("../rules/home-services.json", import.meta.url), "utf8"));
  for (const rule of rules) { assert.ok(!text.includes(rule.when), rule.id); }
  assert.doesNotMatch(text, /handoff_now|handoff_soon|past_job_complaint|vulnerable_no_heat|needs review/);
  for (const file of readdirSync(new URL("../public/", import.meta.url)).filter((f) => f.endsWith(".js"))) assert.doesNotMatch(readFileSync(new URL(`../public/${file}`, import.meta.url), "utf8"), /#invite=[\w-]{8,}/, file);
});

test("The agent is told not to narrate its work or ask again for what it knows", async () => {
  const { agentInstructions } = await import("../lib/agent.js");
  const text = agentInstructions();
  assert.match(text, /While you use a tool, say nothing\. If you must speak, say only "One moment\."/);
  assert.match(text, /Never ask for something the caller already told you/);
});
