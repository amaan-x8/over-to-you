import { MESSAGES, isOutOfCredit } from "./live-calls.js";
import { LIMITS } from "./limits.js";
import { isSigned } from "./hang-up-later.js";
import { checkCall } from "./check-call.js";

const STATUS = { invite: 401, inactive: 403, off: 503, open: 409, visitor: 429, site: 429, failed: 502 };
const MAX_SDP = 30_000;
const MAX_REVIEW = 60_000;
const MAX_TEXT = 1500;

const reply = (status, body) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });
const refuse = (problem) => reply(STATUS[problem], { reason: problem, error: MESSAGES[problem] });
const visitorOf = (request) => request.headers.get("x-real-ip") ?? "unknown";
const inviteOf = (request) => request.headers.get("x-invite") ?? "";
/** Other websites can't use this page's server. */
const isOwnPage = (request) => request.headers.get("origin") === new URL(request.url).origin;
const elsewhere = () => reply(403, { error: "Use this from the page itself." });

async function readJson(request, max) {
  const body = await request.text();
  if (body.length > max) return null;
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

/** live is null when there's nowhere safe to keep the counts. Then live calls stay off. */
export function createCallHandlers({ live, getClient, model, limits = LIMITS, signing = null }) {
  return {
    async access(request) {
      if (!isOwnPage(request)) return elsewhere();
      const code = inviteOf(request);
      const problem = live ? await live.status(code, visitorOf(request)) : code ? "off" : "invite";
      return reply(200, { live: problem === null, reason: problem, message: problem ? MESSAGES[problem] : "", seconds: limits.callSeconds });
    },

    async call(request) {
      if (!isOwnPage(request)) return elsewhere();
      if (!live) return refuse("off");
      const body = await readJson(request, MAX_SDP);
      if (typeof body?.sdp !== "string" || !body.sdp.startsWith("v=0")) return reply(400, { error: MESSAGES.failed });
      const { problem, ...call } = await live.start(inviteOf(request), visitorOf(request), body.sdp);
      return problem ? refuse(problem) : reply(200, call);
    },

    async end(request) {
      if (!isOwnPage(request)) return elsewhere();
      const body = await readJson(request, 200);
      if (live && typeof body?.id === "string") await live.end(body.id);
      return reply(200, {});
    },

    /** Only the delivery service can use this. An answer of 500 makes it try again. */
    async hangup(request) {
      const body = (await request.text()).slice(0, 2000);
      if (!live || !signing || !isSigned({ ...signing, body, signature: request.headers.get("upstash-signature") })) return reply(401, {});
      const { id, openaiId } = JSON.parse(body);
      return reply((await live.timeUp({ id, openaiId })) ? 200 : 500, {});
    },

    async review(request) {
      if (!isOwnPage(request)) return elsewhere();
      const body = await readJson(request, MAX_REVIEW);
      const lines = readLines(body?.lines, limits);
      if (!lines || typeof body.id !== "string") return reply(400, { error: "This call can't be reviewed." });
      let allowed;
      try {
        allowed = live && (await live.allowReview(body.id));
      } catch {
        return refuse("off");
      }
      if (!allowed) return reply(429, { error: "This call can't be reviewed again." });
      try {
        const { call } = await checkCall(getClient(), { business: "home-services", lines }, model);
        return reply(200, { lines: call.lines.map(({ check }) => check ?? null) });
      } catch (error) {
        console.error("Review failed:", error?.constructor?.name, error?.status ?? "");
        if (isOutOfCredit(error)) {
          await live.pause();
          return refuse("off");
        }
        return reply(503, { error: "The review isn't available right now." });
      }
    },
  };
}

function readLines(lines, { reviewCallerLines: maxCaller, reviewLetters }) {
  if (!Array.isArray(lines) || lines.length === 0 || lines.length > maxCaller * 2 + 5) return null;
  if (!lines.every((l) => ["caller", "agent"].includes(l?.speaker) && typeof l.text === "string" && l.text.trim() && l.text.length <= MAX_TEXT)) return null;
  if (lines.reduce((sum, l) => sum + l.text.length, 0) > reviewLetters) return null; // Far more than three minutes of talk.
  const callers = lines.filter((l) => l.speaker === "caller").length;
  if (callers === 0 || callers > maxCaller) return null;
  return lines.map(({ speaker, text, transfer }) => ({ speaker, text, ...(speaker === "agent" && transfer === true && { transfer: true }) }));
}
