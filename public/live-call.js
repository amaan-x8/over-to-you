// One live call: the connection, what was said, when, and what the agent did. No page elements.
import { createActions } from "./actions.js";
import { COMPANY } from "./company.js";

const QUIET_MS = 10_000;
const CONNECT_MS = 20_000;
const WARN_SECONDS = 30;
const PAUSE_MS = 650; // The silence OpenAI waits for before it decides the caller has finished.
const WORDS_PER_SECOND = 2.9;
const LOUD = 0.02;
const SILENT_SECONDS = 15;
const OFF = "Live calls are off right now. You can still play the sample calls.";

export class CallProblem extends Error {
  constructor(message, reason) {
    super(message);
    this.reason = reason;
  }
}

/**
 * Starts a call. on.change() runs whenever something to show has changed, and on.end(record) once at the end.
 * record: { lines: [{ who, text, start, end, cut, transfer }], actions, details, replies, cuts, length }, in seconds.
 */
export function startCall({ invite, seconds, priceMode, voice, on }) {
  const record = { kind: "live", lines: [], actions: [], details: null, replies: [], cuts: 0, length: 0, why: "" };
  const call = { record, state: "connecting", muted: false, talkingWhileMuted: false, ending: null, left: null, zero: null };
  const clock = () => (call.zero === null ? 0 : (performance.now() - call.zero) / 1000);
  const actions = createActions({
    priceMode,
    lines: () => record.lines.map(({ who, parts }) => ({ who, text: parts.map((p) => p.text ?? p.shown).join(" ") })),
    show: (action) => record.actions.push({ ...action, at: clock(), line: record.lines.length - 1 }),
  });
  record.details = actions.details;

  let over = false, id = null, peer, events, mic, sent, audio, tick;
  let callerTalking = false, callerStopped = null, responding = false, speaking = null, wanted = null;
  let quiet = null, quietTimer, warned = false, transferNext = false, hangTimer;
  const replies = new Map(); // What each of the agent's replies says: its text and how much was spoken.
  const waiting = new Set(); // Caller lines whose words haven't arrived yet.
  const timers = [];
  let lastEvent = 0, handed = false;
  const changed = () => !over && on.change(call);
  const last = () => record.lines.at(-1);
  const send = (event) => events?.readyState === "open" && events.send(JSON.stringify(event));

  /* Ending */

  function end(why = "") {
    if (over) return;
    for (const line of record.lines) line.end ??= clock();
    settleWords();
    record.length = clock();
    record.why = why;
    record.ending = call.ending;
    record.lines = record.lines.filter((l) => l.text.trim());
    over = true;
    [...timers, quietTimer, hangTimer].forEach(clearTimeout);
    clearInterval(tick);
    for (const stream of [mic, sent]) stream?.getTracks().forEach((t) => t.stop());
    peer?.close();
    audio?.close();
    voice.srcObject = null;
    if (id) navigator.sendBeacon("/api/end", new Blob([JSON.stringify({ id })], { type: "application/json" }));
    record.id = id;
    record.lines = record.lines.map(({ who, text, start, end: stop, cut, transfer }) => ({ who, text, start, end: stop, ...(cut && { cut }), ...(transfer && { transfer }) }));
    on.end(record);
  }
  function fail(message, reason) {
    if (record.lines.length) {
      record.off = reason === "off";
      return end(message);
    }
    if (over) return;
    end();
    on.problem?.(new CallProblem(message, reason));
  }

  /* What the agent says. Its words arrive before its voice, so captions follow the pace of speech. */

  function settleWords(cut = false) {
    if (!speaking) return;
    for (const reply of speaking.parts) reply.shown = cut || over ? reply.spoken : reply.text;
    redraw(speaking.line);
  }
  function redraw(line) {
    if (line) line.text = line.parts.map((r) => r.shown.trim()).filter(Boolean).join(" ") + (line.cut ? " ..." : "");
  }
  function pace() {
    if (!speaking) return;
    let left = Math.max(1, Math.ceil((clock() - speaking.from) * WORDS_PER_SECOND));
    for (const reply of speaking.parts) {
      const all = reply.text.trim().split(/\s+/).filter(Boolean);
      reply.spoken = reply.shown = all.slice(0, left).join(" ");
      left = Math.max(0, left - all.length);
    }
    redraw(speaking.line);
  }
  function startSpeaking(responseId) {
    let line = last();
    if (line?.who !== "agent" || line.cut) {
      line = { who: "agent", text: "", start: clock(), end: null, parts: [] };
      record.lines.push(line);
      if (callerStopped !== null) record.replies.push(clock() - callerStopped);
      if (transferNext) line.transfer = true;
      transferNext = false;
    }
    callerStopped = null;
    line.end = null;
    if (speaking) for (const reply of speaking.parts) reply.shown = reply.text; // The one before has finished.
    speaking = { line, from: clock(), parts: [] };
    addPart(replyFor(responseId));
  }
  // A second reply that follows straight on plays as part of the same stretch of speech.
  function addPart(reply) {
    if (!speaking || speaking.parts.includes(reply)) return;
    speaking.parts.push(reply);
    if (!speaking.line.parts.includes(reply)) speaking.line.parts.push(reply);
  }
  function stopSpeaking(cut) {
    if (!speaking) return;
    const { line } = speaking;
    if (cut && callerTalking) {
      line.cut = true;
      record.cuts += 1;
    }
    settleWords(cut);
    line.end = clock();
    speaking = null;
  }
  function replyFor(responseId) {
    if (!replies.has(responseId)) replies.set(responseId, { text: "", shown: "", spoken: "" });
    return replies.get(responseId);
  }

  /* What the caller says */

  function callerStarts(item) {
    callerTalking = true;
    quiet = null;
    clearTimeout(quietTimer);
    clearTimeout(hangTimer);
    let line = last();
    if (line?.who !== "caller") {
      line = { who: "caller", text: "", start: clock(), end: null, parts: [] };
      record.lines.push(line);
    }
    line.end = null;
    line.parts.push({ item, shown: "" });
    waiting.add(item);
  }
  function callerWords(item, text, done) {
    for (const line of record.lines) {
      const part = line.who === "caller" && line.parts.find((p) => p.item === item);
      if (!part) continue;
      part.shown = done ? text : part.shown + text;
      redraw(line);
      if (done && !line.text && line.end !== null) record.lines = record.lines.filter((l) => l !== line);
    }
    if (done) waiting.delete(item);
  }

  /* Replies and actions */

  function ask(response) {
    if (over) return;
    if (responding) wanted = response ?? {};
    else if (!callerTalking) {
      responding = true;
      send({ type: "response.create", ...(response && { response }) });
    }
  }
  const sayOnly = (words) => ask({ instructions: `Say only this, warmly and word for word: "${words}"`, tool_choice: "none" });

  async function act(response) {
    const jobs = (response.output ?? []).filter((o) => o.type === "function_call");
    if (!jobs.length) return;
    // The caller's latest words can arrive a moment after the agent reacts to them.
    for (let i = 0; i < 15 && waiting.size; i += 1) await new Promise((done) => setTimeout(done, 100));
    if (over) return;
    const said = replyFor(response.id).text;
    let more = false;
    for (const { name, arguments: args, call_id } of jobs) {
      const result = actions.run(name, args);
      if (name === "hand_off") {
        call.ending = "handed";
        if (said && last()?.who === "agent") last().transfer = true;
        else transferNext = true;
        const gas = actions.details.reason === "gas_or_co";
        const warnedOfGas = /leave|get out|outside/i.test(said) && /911|nine one one|gas company/i.test(said);
        if (gas && !warnedOfGas) result.say_now = "Tell them to leave the building now, call 911 or the gas company from outside, and that you're connecting them to a person. Ask nothing.";
        else if (!said) result.say_now = "Say you're connecting them to a person. Ask nothing.";
        more ||= Boolean(result.say_now);
      } else if (name === "end_call") {
        call.ending ??= "done";
        if (!said) result.say_now = "Say a short goodbye.";
        more ||= !said;
      } else more ||= !(result.wait && /\?/.test(said)); // It has just asked, so it waits for the answer.
      send({ type: "conversation.item.create", item: { type: "function_call_output", call_id, output: JSON.stringify(result) } });
    }
    changed();
    if (more) ask();
    else if (!speaking) maybeHangUp();
  }
  function maybeHangUp() {
    if (!call.ending || responding || speaking || callerTalking) return;
    clearTimeout(hangTimer);
    hangTimer = setTimeout(() => {
      if (call.ending === "handed") {
        if (handed) return end();
        handed = true;
        record.actions.push({ icon: "person", tone: "g", title: "Handed to a person", text: "The dispatcher gets the note. This is a demo, so no one picks up.", at: clock(), line: record.lines.length - 1 });
        changed();
        hangTimer = setTimeout(end, 1200);
      } else end();
    }, 1000);
  }

  function warn() {
    if (warned || call.left === null || call.left > WARN_SECONDS || speaking || callerTalking || responding || call.ending) return;
    warned = true;
    sayOnly("Just so you know, this demo call ends in about 30 seconds.");
  }

  /* Quiet and mute */

  const listening = (idle) => ({ type: "server_vad", silence_duration_ms: PAUSE_MS, idle_timeout_ms: idle, create_response: true, interrupt_response: true });
  function waitQuietly() {
    clearTimeout(quietTimer);
    if (quiet !== "asked" || call.muted) return;
    quietTimer = setTimeout(() => {
      quiet = "goodbye";
      sayOnly("I'll let you go for now. Call back any time.");
    }, QUIET_MS);
  }
  function mute(on = !call.muted) {
    if (over || !sent || call.state !== "on") return;
    call.muted = on;
    call.talkingWhileMuted = false;
    sent.getAudioTracks()[0].enabled = !on;
    send({ type: "session.update", session: { type: "realtime", audio: { input: { turn_detection: listening(on ? null : 8000) } } } });
    clearTimeout(quietTimer);
    if (!on) waitQuietly();
    changed();
  }
  // Listens for talking while muted. This stays in the browser.
  function watchMic() {
    audio = new AudioContext();
    const meter = audio.createAnalyser(), samples = new Float32Array(meter.fftSize);
    audio.createMediaStreamSource(mic).connect(meter);
    let loud = 0;
    return () => {
      if (!call.muted) return;
      meter.getFloatTimeDomainData(samples);
      const level = Math.sqrt(samples.reduce((sum, v) => sum + v * v, 0) / samples.length);
      loud = level > LOUD ? Math.min(loud + 1, 15) : Math.max(loud - 1, 0);
      call.talkingWhileMuted = call.talkingWhileMuted ? loud > 0 : loud >= 3;
    };
  }

  // OpenAI can run out of credit at any point. However it shows up, the caller is told and never left in silence.
  const stopWorking = () => fail(OFF, "off");

  function hear(event) {
    lastEvent = clock();
    switch (event.type) {
      case "response.created":
        responding = true;
        break;
      case "response.output_audio_transcript.delta":
        replyFor(event.response_id).text += event.delta;
        addPart(replyFor(event.response_id));
        break;
      case "response.output_audio_transcript.done":
        replyFor(event.response_id).text += " ";
        break;
      case "output_audio_buffer.started":
        startSpeaking(event.response_id);
        break;
      case "output_audio_buffer.stopped":
        stopSpeaking(false);
        if (quiet === "goodbye") return end("The call ended because it was quiet.");
        waitQuietly();
        maybeHangUp();
        break;
      case "output_audio_buffer.cleared":
        stopSpeaking(true);
        break;
      case "input_audio_buffer.speech_started":
        callerStarts(event.item_id);
        break;
      case "input_audio_buffer.speech_stopped":
        callerTalking = false;
        callerStopped = Math.max(0, clock() - PAUSE_MS / 1000);
        {
          const line = record.lines.findLast((l) => l.who === "caller");
          if (line) line.end = Math.max(line.start, callerStopped);
        }
        break;
      case "conversation.item.input_audio_transcription.delta":
        callerWords(event.item_id, event.delta ?? "", false);
        break;
      case "conversation.item.input_audio_transcription.completed":
        callerWords(event.item_id, event.transcript ?? "", true);
        break;
      case "conversation.item.input_audio_transcription.failed":
        callerWords(event.item_id, "", true);
        break;
      case "input_audio_buffer.timeout_triggered":
        if (call.muted || call.ending) send({ type: "response.cancel" });
        else quiet ??= "asked";
        break;
      case "error":
        if (/quota|billing|credit|expired/i.test(`${event.error?.code} ${event.error?.type}`)) return stopWorking();
        break;
      case "response.done": {
        responding = false;
        if (event.response.status === "failed") return stopWorking();
        if (event.response.status === "completed") act(event.response);
        const next = wanted;
        wanted = null;
        if (next) ask(Object.keys(next).length ? next : undefined);
        else maybeHangUp();
      }
    }
    changed();
  }

  async function connect() {
    if (!navigator.mediaDevices?.getUserMedia || !window.RTCPeerConnection) {
      throw new CallProblem("This browser can't make calls. Try the latest Chrome, Safari, Edge or Firefox.");
    }
    mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    if (over) return mic.getTracks().forEach((t) => t.stop());
    mic.getAudioTracks()[0].onended = () => fail("The microphone was disconnected, so the call ended.");
    sent = new MediaStream([mic.getAudioTracks()[0].clone()]);
    timers.push(setTimeout(() => call.state === "connecting" && fail("The call took too long to connect. Try again."), CONNECT_MS));

    peer = new RTCPeerConnection();
    peer.ontrack = ({ streams }) => { voice.srcObject = streams[0]; };
    peer.onconnectionstatechange = () => peer.connectionState === "failed" && fail("The connection dropped, so the call ended.");
    peer.addTrack(sent.getAudioTracks()[0], sent);
    events = peer.createDataChannel("oai-events");
    events.onmessage = ({ data }) => !over && hear(JSON.parse(data));
    events.onclose = () => (call.left === null || call.left > 5 ? stopWorking() : end("The call reached its 3 minute limit."));
    events.onopen = () => {
      if (over) return;
      call.zero = performance.now();
      call.state = "on";
      const meter = watchMic();
      tick = setInterval(() => {
        call.left = seconds - clock();
        if (call.left <= 0) return end("The call reached its 3 minute limit.");
        if ((responding || callerStopped !== null) && !speaking && !callerTalking && clock() - lastEvent > SILENT_SECONDS) return stopWorking();
        pace();
        meter();
        warn();
        changed();
      }, 100);
      sayOnly(COMPANY.greeting); // The agent speaks first.
      changed();
    };

    await peer.setLocalDescription(await peer.createOffer());
    const response = await fetch("/api/call", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Invite": invite },
      body: JSON.stringify({ sdp: peer.localDescription.sdp }),
    });
    const answer = await response.json().catch(() => ({}));
    if (!response.ok) throw new CallProblem(answer.error ?? "The call couldn't start. Try again in a moment.", answer.reason);
    id = answer.id;
    if (over) return navigator.sendBeacon("/api/end", new Blob([JSON.stringify({ id })], { type: "application/json" }));
    await peer.setRemoteDescription({ type: "answer", sdp: answer.sdp });
  }

  connect().catch((error) => {
    if (error?.name === "NotAllowedError") return fail("The microphone is blocked. Allow it for this page in your browser, then call again.");
    if (error?.name === "NotFoundError") return fail("No microphone was found. Connect one, then call again.");
    fail(error instanceof CallProblem ? error.message : "The call couldn't connect. Check your internet and try again.", error?.reason);
  });

  return Object.assign(call, {
    end: () => end(),
    mute,
    clock,
    who: () => (speaking ? "agent" : callerTalking ? "caller" : ""),
    thinking: () => responding || callerStopped !== null,
  });
}
