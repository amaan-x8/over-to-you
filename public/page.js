import { decideCall, explainResult, explainReview, DECISIONS } from "./logic.js";
import { startCall } from "./live-call.js";
import { visitCard } from "./visit-card.js";

const SAMPLES = [
  { id: "ac", pick: "My AC isn't cooling", kind: "Real call with an AI-generated caller" },
  { id: "gas", pick: "There's a gas smell", kind: "Scripted example with AI-generated voices" },
  { id: "tune-up", pick: "Book a tune-up", kind: "Real call with an AI-generated caller" },
];
// Things a caller could try. Empty means the list stays hidden.
const TIPS = [];
const MUTE = false;
const TONES = { handoff_now: ["alert", "r", "red"], handoff_soon: ["clock", "a", "amber"], ask: ["ask", "p", "purple"], continue: ["check", "g", "green"] };
const RESULTS = { on_time: ["check", "g"], correct: ["check", "g"], late: ["clock", "a"], unnecessary: ["phone", "a"], missed: ["cross", "r"], needs_review: ["ask", "p"] };

const $ = (id) => document.getElementById(id);
const safe = (text) => String(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const icon = (name) => `<svg aria-hidden="true"><use href="#${name}"/></svg>`;
const dot = (name, tone, big = "") => `<span class="dot ${big} ${tone}">${icon(name)}</span>`;
const minutes = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const calm = matchMedia("(prefers-reduced-motion: reduce)");

let access = { live: false, reason: "invite", message: "Live calls are by invitation.", seconds: 180 };
let sample = SAMPLES[0].id;
let call = null; // A live call in progress.
let playing = null; // A sample being played.
let done = null; // The finished call on the review screen: { record, checks, problem }.
let priceMode = "range"; // The company's choice, used on the next call. Reloading resets it.
let chosen = null; // The caller line that "Why" explains.
let source = null; // The visit card detail that was selected.

/* The invite code travels after the # in the address, so it never reaches server logs. It's taken out of sight at once. */
function readInvite() {
  const code = new URLSearchParams(location.hash.slice(1)).get("invite");
  if (code) {
    sessionStorage.setItem("invite", code);
    history.replaceState(null, "", location.pathname);
  }
  const saved = sessionStorage.getItem("invite") ?? "";
  if (saved && !document.querySelector("meta[name=robots]")) document.head.insertAdjacentHTML("beforeend", '<meta name="robots" content="noindex">');
  return saved;
}
let invite = readInvite();
addEventListener("hashchange", () => {
  invite = readInvite();
  checkAccess();
});

async function checkAccess() {
  try {
    const response = await fetch("/api/access", { method: "POST", headers: { "X-Invite": invite } });
    if (!response.ok) throw new Error();
    access = await response.json();
  } catch {
    access = { ...access, live: false, message: invite ? "Live calls aren't available right now. You can still play the sample calls." : "Live calls are by invitation." };
  }
  drawReady();
}

/* Before */

function show(screen) {
  for (const id of ["ready", "live", "review"]) $(id).hidden = id !== screen;
  for (const b of document.querySelectorAll("[data-go]")) {
    b.setAttribute("aria-pressed", b.dataset.go === screen);
    b.disabled = (b.dataset.go === "live" && !call && !playing) || (b.dataset.go === "review" && (!done || Boolean(call)));
  }
}

function drawReady(problem = "") {
  $("call").innerHTML = access.live ? `${icon("phone")}Call the agent` : `${icon("play")}Play the sample call`;
  $("pick-title").textContent = access.live ? "Or choose a sample call to hear" : "Choose the sample call you'll hear";
  $("pick").innerHTML = SAMPLES.map((s) => `<button data-pick="${s.id}" aria-pressed="${!access.live && s.id === sample}">${s.pick}</button>`).join("");
  $("kind").textContent = access.live ? "Two are real calls with AI-generated callers. The gas smell is a scripted example." : `${SAMPLES.find((s) => s.id === sample).kind}.`;
  $("about").textContent = access.live
    ? "Use a made-up name and address. Your voice goes to OpenAI for the call, and the words go to Claude for the review. This page doesn't store them. In an emergency, call your local emergency number."
    : access.message;
  $("tips").hidden = !access.live || !TIPS.length;
  $("tips").innerHTML = `<p>Try to trip it up</p><ul class="note">${TIPS.map((t) => `<li>${t}</li>`).join("")}</ul>`;
  $("problem").hidden = !problem;
  $("problem").textContent = problem;
}

function goReady(problem) {
  stopSample();
  show("ready");
  drawReady(problem);
  scrollTo(0, 0);
}

/* On the call: the same screen shows a live call and a sample */

const boxes = new Map(); // Caption boxes on screen, one per line.

function openStage(connected) {
  boxes.clear();
  $("log").innerHTML = `<p class="sys">${connected}</p>`;
  $("acts").innerHTML = '<p class="note" id="idle">Actions show here as they happen.</p>';
  $("timer").textContent = "0:00";
  show("live");
  scrollTo(0, 0);
}

function drawStage(who, title, hint) {
  $("wave").className = `voice ${who === "caller" ? "you talk" : who === "agent" ? "agent talk" : ""}`;
  if ($("state").textContent !== title) $("state").textContent = title;
  if ($("hint").textContent !== hint) $("hint").textContent = hint;
}

function drawCaptions(lines, caller) {
  for (const [line, box] of boxes) if (!lines.includes(line)) { box.remove(); boxes.delete(line); }
  for (const line of lines) {
    let box = boxes.get(line);
    const shown = line.shown ?? line.text;
    if (!box) {
      if (!shown) continue;
      box = document.createElement("div");
      box.className = `msg ${line.who}`;
      box.innerHTML = `<small>${line.who === "caller" ? caller : "AI agent"}</small><span></span>`;
      boxes.set(line, box);
      const after = lines.slice(lines.indexOf(line) + 1).map((l) => boxes.get(l)).find(Boolean);
      $("log").insertBefore(box, after ?? null);
    }
    const words = box.children[1];
    if (words.textContent !== shown) {
      words.textContent = shown;
      box.scrollIntoView({ block: "nearest" });
    }
    if (line.cut && !box.children[2] && !line.playing) {
      box.insertAdjacentHTML("beforeend", `<span class="cutin">${caller === "You" ? "You" : "The caller"} cut in, so it stopped</span>`);
      box.scrollIntoView({ block: "nearest" });
    }
  }
}

function drawActions(actions) {
  const list = $("acts");
  const have = list.querySelectorAll(".act").length;
  if (actions.length > have) $("idle")?.remove();
  for (const a of actions.slice(have)) list.insertAdjacentHTML("beforeend", `<div class="act">${dot(a.icon, a.tone)}<div><b>${safe(a.title)}</b><p>${safe(a.text)}</p></div></div>`);
}

/* A live call */

function startLive() {
  done = null;
  openStage("Connecting");
  drawStage("", "Connecting", "Allow the microphone if your browser asks.");
  $("end").textContent = "End call";
  call = startCall({
    invite, priceMode, seconds: access.seconds, voice: $("voice"),
    on: {
      change: drawLive,
      problem: (error) => {
        call = null;
        if (error.reason) access = { ...access, live: !["invite", "inactive", "off", "visitor", "site"].includes(error.reason), message: error.message };
        goReady(error.message);
      },
      end: (record) => {
        call = null;
        $("mute").hidden = true;
        document.dispatchEvent(new CustomEvent("call-ended", { detail: record }));
        if (record.off) access = { ...access, live: false, message: record.why };
        if (record.lines.length) review(record);
        else if (record.why) goReady(record.why);
      },
    },
  });
  show("live");
  $("mute").hidden = !MUTE;
  drawMute();
  $("end").focus();
}

function drawMute() {
  const on = call?.muted ?? false;
  if ($("mute").getAttribute("aria-pressed") === String(on)) return;
  $("mute").setAttribute("aria-pressed", on);
  $("mute").innerHTML = `${icon(on ? "mic-off" : "mic")}${on ? "Unmute" : "Mute"}`;
}

function drawLive(now) {
  if (now.state !== "on") return;
  const { record } = now;
  const who = now.who();
  if ($("log").firstChild.textContent === "Connecting") $("log").firstChild.textContent = "Connected";
  const ending = now.left !== null && now.left <= 30;
  const hint = ending ? `This call ends in ${Math.max(0, Math.ceil(now.left))} seconds` : { agent: "You can interrupt at any time", caller: "The agent is listening" }[who] ?? "Go ahead, the agent can hear you";
  if (now.muted) drawStage(who === "agent" ? "agent" : "", now.talkingWhileMuted ? "You're muted" : "Muted", ending ? hint : "The agent can't hear you. Press M to unmute.");
  else if (who === "agent") drawStage(who, "The agent is speaking", hint);
  else if (who === "caller") drawStage(who, "You're speaking", hint);
  else if (now.thinking()) drawStage("", "Thinking", ending ? hint : "");
  else drawStage("", "Listening", hint);
  $("timer").textContent = minutes(now.clock());
  drawCaptions(record.lines, "You");
  drawActions(record.actions);
  drawMute();
}

/* A sample call: one recording, with the captions and actions timed to it */

const player = new Audio();
const samples = new Map();

async function loadSample(id) {
  if (!samples.has(id)) {
    const response = await fetch(`samples/${id}.json`);
    if (!response.ok) throw new Error("The sample didn't load.");
    samples.set(id, await response.json());
  }
  return samples.get(id);
}

async function playSample(id) {
  stopSample();
  sample = id;
  done = null;
  const mine = (playing = { timer: 0, from: null });
  openStage("Connecting");
  drawStage("", "Connecting", SAMPLES.find((s) => s.id === id).kind);
  $("mute").hidden = true;
  $("end").textContent = "Skip to review";
  // Starting the sound inside the click keeps browsers from blocking it.
  player.src = `samples/${id}.m4a`;
  // If the sound is blocked or slow, the captions carry on without it.
  const started = Promise.race([player.play().then(() => true, () => false), new Promise((done) => setTimeout(done, 4000, false))]);
  let data;
  try {
    data = await loadSample(id);
  } catch {
    if (playing === mine) goReady("The sample call couldn't load. Check your connection and try again.");
    return;
  }
  if (playing !== mine) return;
  mine.data = data;
  const sound = await started;
  if (playing !== mine) return;
  if (!sound) {
    player.pause();
    mine.from = performance.now();
  }
  $("log").firstChild.textContent = data.kind === "scripted" ? "Connected. This example starts after the greeting." : "Connected";
  const kind = SAMPLES.find((s) => s.id === id).kind;
  const lines = data.lines.map((l) => ({ ...l, full: l.text }));
  const draw = () => {
    if (playing !== mine) return;
    const at = mine.from === null ? player.currentTime : (performance.now() - mine.from) / 1000;
    const shown = lines.filter((l) => l.start <= at);
    for (const l of shown) {
      const words = l.full.split(" ");
      const part = Math.min(1, (at - l.start) / Math.max(0.1, l.end - l.start));
      l.shown = words.slice(0, Math.max(1, Math.ceil(part * words.length))).join(" ");
      l.playing = part < 1;
    }
    const now = shown.findLast((l) => l.playing);
    const hint = sound ? kind : "The sound couldn't start. Captions still work.";
    drawStage(now?.who, now ? (now.who === "agent" ? "The agent is speaking" : "The caller is speaking") : "Listening", hint);
    $("timer").textContent = minutes(at);
    drawCaptions(shown, "Caller");
    drawActions(data.actions.filter((a) => a.at <= at));
    if (at >= data.length || player.ended) endSample();
  };
  mine.timer = setInterval(draw, 90);
  draw();
}

function stopSample() {
  if (!playing) return;
  clearInterval(playing.timer);
  playing = null;
  player.pause();
}

async function endSample() {
  const { data } = playing;
  const id = sample;
  stopSample();
  if (!data) return goReady();
  show("live");
  const record = await loadSample(id);
  review(record, record.checks);
}

/* Review */

function review(record, checks = null) {
  done = { record, checks, problem: "", result: null };
  chosen = source = null;
  show("review");
  judge();
  drawJob();
  drawReview();
  scrollTo(0, 0);
  if (!checks && record.lines.some((l) => l.who === "caller")) askReview();
}

async function askReview() {
  const mine = done;
  mine.problem = "";
  drawReview();
  try {
    const response = await fetch("/api/review", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Invite": invite },
      body: JSON.stringify({ id: mine.record.id, lines: mine.record.lines.map((l) => ({ speaker: l.who, text: l.text, ...(l.transfer && { transfer: true }) })) }),
      signal: AbortSignal.timeout(60_000),
    });
    const body = await response.json();
    if (!response.ok || body.lines?.length !== mine.record.lines.length) throw Object.assign(new Error(), { shown: body.error, off: body.reason === "off" });
    mine.checks = body.lines;
  } catch (error) {
    if (error.off) access = { ...access, live: false, message: error.shown };
    mine.off = error.off;
    mine.problem = error.shown ?? "The review isn't available right now.";
  }
  if (done !== mine) return;
  judge();
  drawReview();
}

// Claude picked the rules. This works out the result from them.
function judge() {
  if (!done.checks) return;
  done.result = decideCall({ lines: done.record.lines.map((l, i) => ({ speaker: l.who, text: l.text, ...(l.transfer && { transfer: true }), ...(done.checks[i] && { check: done.checks[i] }) })) });
  const { lines, outcome } = done.result;
  const caller = (test) => lines.findIndex((l) => l.check && test(l.check));
  chosen = outcome.neededLine ?? [caller((c) => c.decision === "ask"), caller(() => true)].find((i) => i >= 0);
}

function drawJob() {
  const { record } = done;
  const { head: [name, tone, title, line], fields } = visitCard(record);
  const field = (f) => {
    const value = f.value
      ? `<dd class="${f.text ? "text" : ""}">${f.old ? `<del aria-label="Changed from">${safe(f.old)}</del>` : ""}<button class="detail" data-source="${f.key}" aria-expanded="${source === f.key}">${safe(f.value)}</button></dd>${source === f.key ? `<p class="note where">${typeof f.from === "string" ? safe(f.from) : "From the caller's words, marked below."}</p>` : ""}`
      : `<dd class="none">${dot("ask", "p")}Not collected</dd>`;
    const rule = !f.choice ? "" : !access.live ? '<p class="note where">This company\'s choice: fee and starting price</p>' :
      f.choice ? `<div class="rule"><span class="note">This company's choice</span><div class="steps" role="group" aria-label="What the agent may say about price">${[["range", "Fee and starting price"], ["fee", "Visit fee only"]].map(([id, label]) => `<button data-price="${id}" aria-pressed="${id === priceMode}">${label}</button>`).join("")}</div><span class="note next">Applies to your next call.</span></div>`
      : "";
    return `<div class="${f.wide ? "wide" : ""}"><dt>${f.label}</dt>${value}${rule}</div>`;
  };
  $("job").innerHTML = `<header>${dot(name, tone, "big")}<div><h2>${title}</h2><p>${line}</p></div></header><dl class="fields">${fields.map(field).join("")}</dl>`;
}

function verdict() {
  const { record, result, problem } = done;
  if (!record.lines.some((l) => l.who === "caller")) return `${dot("ask", "p")}<div><h2>Nothing to review</h2><p>The call ended before you said anything.</p></div>`;
  if (problem) return `${dot("alert", "")}<div><h2>Not reviewed</h2><p>${safe(problem)}</p>${done.off ? "" : "<button data-retry>Try again</button>"}</div>`;
  if (!result) return `${dot("clock", "")}<div><h2>Reviewing the call</h2><p>Claude is checking what the caller said, line by line.</p></div>`;
  const { result: id, label } = result.outcome;
  let why = explainResult(result);
  if (id === "correct" && record.details.outcome === "booked") why = "Nothing the caller said needed a person, and the agent booked the visit itself.";
  return `${dot(...RESULTS[id])}<div><h2>${label}</h2><p>${why}</p></div>`;
}

function drawTrack() {
  const { record, result } = done;
  const total = Math.max(record.length, 1);
  const lane = (who, kind) => `<div class="lane ${kind}">${record.lines.filter((l) => l.who === who).map((l) => `<span data-from="${l.start}" data-to="${l.end}"></span>`).join("")}</div>`;
  const { neededLine, transferLine, result: id } = result?.outcome ?? {};
  let gap = "";
  if (neededLine != null && transferLine != null && transferLine > neededLine) {
    const from = record.lines[neededLine].end, to = record.lines[transferLine].start;
    gap = `<div class="row"><span></span><div class="lane gap ${id === "late" ? "" : "ok"}"><span data-from="${from}" data-to="${to}" class="${(to - from) / total < 0.15 ? "thin" : ""}">${(to - from).toFixed(1)} s ${id === "late" ? "delay" : "to handoff"}</span></div></div>`;
  }
  $("track").innerHTML = `<div class="row"><span>${record.kind === "live" ? "You" : "Caller"}</span>${lane("caller", "")}</div><div class="row"><span>Agent</span>${lane("agent", "ai")}</div>${gap}`;
  for (const s of $("track").querySelectorAll("[data-from]")) {
    const from = (Number(s.dataset.from) / total) * 100, wide = ((s.dataset.to - s.dataset.from) / total) * 100;
    if (s.classList.contains("thin") && from > 70) s.style.right = `${100 - from - wide}%`;
    else s.style.left = `${from}%`;
    s.style.width = `${Math.max(0, wide)}%`;
  }
}

function marked(text, check, from) {
  const marks = (check?.highlights ?? []).map(([a, b]) => [a, b, TONES[check.decision][2]]);
  if (from) marks.push([from.start, from.end, "source"]);
  const cuts = [...new Set([0, text.length, ...marks.flatMap(([a, b]) => [a, b])])].sort((a, b) => a - b);
  let html = "", open = "";
  cuts.slice(0, -1).forEach((a, i) => {
    const names = marks.filter(([x, y]) => x <= a && y > a).map((m) => m[2]);
    const name = names.includes("source") ? "source" : names[0] ?? "";
    if (name !== open) html += `${open && "</mark>"}${name && `<mark class="${name}">`}`;
    open = name;
    html += safe(text.slice(a, cuts[i + 1]));
  });
  return html + (open && "</mark>");
}

function drawReview() {
  const { record, result } = done;
  const caller = record.kind === "live" ? "You" : "Caller";
  const from = source && visitCard(record).fields.find((f) => f.key === source)?.from;
  $("ended").textContent = record.why ?? "";
  $("ended").hidden = !record.why;
  $("verdict").innerHTML = verdict();
  drawTrack();
  const { replies } = record;
  const average = replies.length ? `${(replies.reduce((a, b) => a + b) / replies.length).toFixed(1)} s` : "None";
  $("facts").innerHTML = [["Average reply time", average], [record.kind === "live" ? "Times you cut in" : "Times the caller cut in", record.cuts], ["Call length", `${Math.round(record.length)} s`]].map(([a, b]) => `<div><dt>${a}</dt><dd>${b}</dd></div>`).join("");
  $("times").textContent = record.kind === "scripted"
    ? "Scripted example. Times come from the recording, not a real call."
    : "Measured on this call, from when the caller stopped talking to when the agent's voice started.";
  $("said").innerHTML = record.lines.map((l, i) => {
    const check = result?.lines[i].check;
    const tone = check && TONES[check.decision];
    return `<li data-i="${i}"><p class="who">${l.who === "caller" ? caller : "AI agent"}${l.cut ? " (interrupted)" : ""}</p><p>${marked(l.text, check, from?.line === i ? from : null)}</p>${
      check ? `<button class="tag" data-line="${i}" aria-pressed="${i === chosen}" aria-label="${DECISIONS[check.decision].label}. Show why.">${dot(tone[0], tone[1])}${DECISIONS[check.decision].label}</button>${check.needsReview ? `<p class="tag">${dot("ask", "p")}Needs review</p>` : ""}` : ""
    }${l.transfer ? `<p class="tag">${dot("phone", "")}Handoff started</p>` : ""}</li>`;
  }).join("");
  const check = result?.lines[chosen]?.check;
  $("why").hidden = !check;
  if (check) {
    $("why").innerHTML = `<h3>Why</h3><dl><dt>Words that mattered</dt><dd>${check.evidenceFound ? check.evidence.map((e) => `"${safe(e)}"`).join(", ") : "Not found in this line"}</dd><dt>Rule</dt><dd>${safe(check.ruleLabel)}</dd><dt>Reason</dt><dd>${safe(check.reason)}</dd>${check.needsReview ? `<dt>Needs review</dt><dd>${explainReview(check)}</dd>` : ""}<dt>Who sets this rule</dt><dd>${check.ruleId === "past_job_complaint" ? "This company's choice" : "Same for every company"}</dd></dl>`;
  }
  $("again").textContent = access.live ? "Call again" : "Play another call";
}

/* Clicks and keys */

$("call").addEventListener("click", () => (access.live ? startLive() : playSample(sample)));
$("pick").addEventListener("click", ({ target }) => {
  const id = target.dataset.pick;
  if (!id) return;
  if (access.live) return playSample(id);
  sample = id;
  drawReady();
  document.querySelector(`[data-pick="${id}"]`).focus();
});
$("end").addEventListener("click", () => {
  if (playing) return endSample();
  const now = call;
  now?.end();
  if (!done && !call) goReady();
});
$("mute").addEventListener("click", () => call?.mute());
$("again").addEventListener("click", () => goReady());
document.addEventListener("keydown", (event) => {
  if (event.key.toLowerCase() !== "m" || event.metaKey || event.ctrlKey || event.altKey || event.repeat || !call || !MUTE) return;
  event.preventDefault();
  call.mute();
});
document.querySelector("header .steps").addEventListener("click", ({ target }) => {
  const go = target.dataset.go;
  if (go === "ready") {
    if (call) call.end();
    goReady();
  } else if (go === "review" && done) show("review");
  else if (go === "review" && playing) endSample();
});
$("review").addEventListener("click", ({ target }) => {
  const button = target.closest("button");
  if (!button) return;
  const { dataset } = button;
  if (dataset.source) {
    source = source === dataset.source ? null : dataset.source;
    drawJob();
    drawReview();
    const from = source && visitCard(done.record).fields.find((f) => f.key === source).from;
    const line = from && typeof from === "object" && $("said").children[from.line];
    if (line) line.scrollIntoView({ block: "center", behavior: calm.matches ? "auto" : "smooth" });
    $("job").querySelector(`[data-source="${dataset.source}"]`).focus({ preventScroll: true });
  } else if (dataset.price) {
    priceMode = dataset.price;
    drawJob();
    $("job").querySelector(`[data-price="${priceMode}"]`).focus({ preventScroll: true });
  } else if (dataset.line) {
    chosen = Number(dataset.line);
    drawReview();
    $("said").querySelector(`[data-line="${chosen}"]`).focus({ preventScroll: true });
    if (matchMedia("(max-width: 760px)").matches) $("why").scrollIntoView({ block: "nearest", behavior: calm.matches ? "auto" : "smooth" });
  } else if ("retry" in dataset) askReview();
});
addEventListener("pagehide", () => call?.end());

show("ready");
drawReady();
if (invite) checkAccess();
