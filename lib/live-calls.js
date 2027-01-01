import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { COMPANY } from "../public/company.js";
import { callSession } from "./agent.js";
import { findInvite } from "./access.js";
import { LIMITS } from "./limits.js";

const CALLS_URL = "https://api.openai.com/v1/realtime/calls";
const GRACE_MS = 3000;
const PAUSE_MS = 10 * 60_000;

/** True when OpenAI or Claude turned us away because the account has no credit left or its key stopped working. */
export const isOutOfCredit = (error) =>
  [401, 402, 403].includes(error?.status) || /insufficient_quota|credit balance|billing/i.test(`${error?.message ?? ""} ${error?.code ?? ""}`);

export const MESSAGES = {
  invite: "Live calls are by invitation.",
  inactive: "This invite isn't active. You can still play the sample calls.",
  off: "Live calls are off right now. You can still play the sample calls.",
  open: "You already have a call open. End it first, or wait for it to finish.",
  visitor: "That's all your calls for today. Come back tomorrow, or play the sample calls.",
  site: "All of today's live calls have been used. Come back tomorrow, or play the sample calls.",
  failed: "The call couldn't start. Try again in a moment.",
};

/**
 * Starts, counts and ends live calls. If the counts can't be reached, or a hang-up can't be booked, no call goes ahead.
 * The browser never gets a key, and the server hangs up every call itself.
 * Nothing that was said is kept: only counts, and a scrambled visitor mark that changes every day.
 */
export function createLiveCalls({ store, access, getKey, fetch = globalThis.fetch, now = Date.now, later = setTimeout, hangUpLater, limits = LIMITS }) {
  const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: COMPANY.timeZone }).format(now());
  const lengthMs = limits.callSeconds * 1000 + GRACE_MS;
  const isOpen = (call) => !call.ended && now() < call.started + lengthMs;

  function tidy(state) {
    if (state.day !== today()) {
      Object.assign(state, { day: today(), salt: randomBytes(32).toString("hex"), site: 0, visitors: {}, codes: {} });
    }
    state.calls ??= {};
    for (const [id, call] of Object.entries(state.calls)) {
      if (now() > call.started + lengthMs + limits.reviewMinutes * 60_000) delete state.calls[id];
    }
  }
  // Phones and homes often get a whole block of newer addresses, so the block counts as one visitor.
  const mark = (state, ip) => {
    const place = ip.includes(":") && !ip.includes(".") ? ip.split(":").slice(0, 4).join(":") : ip;
    return createHmac("sha256", state.salt).update(place).digest("hex").slice(0, 32);
  };
  const change = (fn) => store.update((state) => (tidy(state), fn(state)));

  /** Why this visitor can't call right now, or null. */
  function blocked(settings, state, code, ip) {
    if (!code) return "invite";
    const invite = findInvite(settings, code);
    if (!invite?.on) return "inactive";
    if (!settings.live || now() < (state.pausedUntil ?? 0)) return "off";
    const visitor = mark(state, ip);
    if (Object.values(state.calls).some((c) => c.visitor === visitor && isOpen(c))) return "open";
    if ((state.visitors[visitor] ?? 0) >= limits.visitorCalls || (state.codes[invite.id] ?? 0) >= invite.daily) return "visitor";
    if (state.site >= limits.siteCalls) return "site";
    return null;
  }

  /** With no credit left, live calls turn off for a while. Then they try again by themselves. */
  const pause = () => change((state) => { state.pausedUntil = now() + PAUSE_MS; });

  // Anything that stops us from counting turns live calls off. It never lets one through.
  async function orOff(run) {
    try {
      return await run();
    } catch (error) {
      console.error("Counts unavailable:", error?.name);
      return "off";
    }
  }

  /** Returns true once the call is over. */
  async function hangUp(openaiId) {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const response = await fetch(`${CALLS_URL}/${encodeURIComponent(openaiId)}/hangup`, {
          method: "POST",
          headers: { Authorization: `Bearer ${getKey()}` },
          signal: AbortSignal.timeout(10_000),
        });
        if (response.ok || (response.status >= 400 && response.status < 500 && ![401, 403, 429].includes(response.status))) return true; // Ended, or already over.
      } catch {
        // Try again.
      }
      await new Promise((done) => setTimeout(done, 500));
    }
    console.error("A call couldn't be hung up.");
    return false;
  }

  async function finish(id) {
    const openaiId = await change((state) => {
      const call = state.calls[id];
      if (!call || call.ended) return null;
      call.ended = true;
      return call.openaiId;
    });
    if (openaiId) await hangUp(openaiId);
  }

  const book = hangUpLater ?? (({ id, ms }) => void later(() => finish(id), ms));

  return {
    status: (code, ip) =>
      orOff(async () => {
        if (!code) return "invite";
        const settings = await access();
        return change((state) => blocked(settings, state, code, ip));
      }),

    async start(code, ip, sdp) {
      const id = randomUUID();
      let openaiId = null;
      const problem = await orOff(async () => {
        if (!code) return "invite";
        const settings = await access();
        return change((state) => {
          const why = blocked(settings, state, code, ip);
          if (why) return why;
          const visitor = mark(state, ip);
          const invite = findInvite(settings, code).id;
          state.site += 1;
          state.visitors[visitor] = (state.visitors[visitor] ?? 0) + 1;
          state.codes[invite] = (state.codes[invite] ?? 0) + 1;
          state.calls[id] = { visitor, invite, started: now(), ended: false, openaiId: null, reviews: 0 };
          return null;
        });
      });
      if (problem) return { problem };

      try {
        const form = new FormData();
        form.set("sdp", sdp);
        form.set("session", JSON.stringify(callSession(new Date(now()))));
        const response = await fetch(CALLS_URL, {
          method: "POST",
          headers: { Authorization: `Bearer ${getKey()}` },
          body: form,
          signal: AbortSignal.timeout(15_000),
        });
        if (!response.ok) {
          const refusal = await response.json().catch(() => null);
          throw Object.assign(new Error("OpenAI refused the call."), { status: response.status, code: `${refusal?.error?.code ?? ""} ${refusal?.error?.type ?? ""}` });
        }
        openaiId = response.headers.get("location")?.split("/").pop();
        const answer = await response.text();
        // Without its id, the server couldn't end the call, so it must not go ahead.
        if (!openaiId || !answer.startsWith("v=0")) throw new Error("The call came back without an id.");
        // From here on, a failure of ours means live calls are off, and the call is hung up below.
        const ours = (error) => { throw Object.assign(error, { ours: true }); };
        const endedEarly = await change((state) => {
          state.calls[id].openaiId = openaiId;
          state.calls[id].started = now();
          return state.calls[id].ended;
        }).catch(ours);
        if (endedEarly) await hangUp(openaiId);
        else await Promise.resolve(book({ id, openaiId, ms: lengthMs })).catch(ours);
        return { id, sdp: answer };
      } catch (error) {
        // Only the type of failure is logged.
        console.error("Call setup failed:", error?.name, error?.status ?? "");
        if (openaiId) await hangUp(openaiId);
        await orOff(() => change((state) => {
          const call = state.calls[id];
          if (!call) return;
          state.site -= 1;
          state.visitors[call.visitor] -= 1;
          state.codes[call.invite] -= 1;
          delete state.calls[id];
        }));
        if (error?.ours) return { problem: "off" };
        if (!isOutOfCredit(error)) return { problem: "failed" };
        await orOff(pause);
        return { problem: "off" };
      }
    },

    /** If this can't be done now, the booked hang-up still ends the call. */
    end: (id) => orOff(() => finish(id)),
    pause: () => orOff(pause),

    /** The booked hang-up arrived. It carries OpenAI's id, so it works even without the database. Returns false to be sent again. */
    async timeUp({ id, openaiId }) {
      const done = await hangUp(openaiId);
      if (done) await orOff(() => change((state) => { if (Object.hasOwn(state.calls, id)) state.calls[id].ended = true; }));
      return done;
    },

    /** After a restart, still ends any call that was open. */
    async resume() {
      const open = await change((state) => Object.entries(state.calls).filter(([, c]) => !c.ended).map(([id, c]) => [id, c.started]));
      for (const [id, started] of open) later(() => finish(id), Math.max(0, started + lengthMs - now()));
    },

    /** Allows a review only for a real call from this server, twice at most. */
    allowReview: (id) =>
      change((state) => {
        const call = Object.hasOwn(state.calls, id) ? state.calls[id] : null;
        if (!call?.openaiId || call.reviews >= limits.reviewsPerCall) return false;
        call.reviews += 1;
        return true;
      }),
  };
}
