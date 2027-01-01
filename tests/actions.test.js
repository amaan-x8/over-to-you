import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { TOOLS, createActions, openWindows } from "../public/actions.js";
import { COMPANY } from "../public/company.js";
import { findSource, saidAmount, visitCard } from "../public/visit-card.js";
import { wordList } from "../public/words.js";

const now = () => new Date("2030-05-14T15:00:00Z"); // A Tuesday morning in the company's time zone.
function setup(said = [], options = {}) {
  const lines = said.map((l) => ({ who: l[0] === "A" ? "agent" : "caller", text: l.slice(2) }));
  const shown = [];
  const actions = createActions({ now, lines: () => lines, show: (a) => shown.push(a), ...options });
  return { lines, shown, details: actions.details, run: (name, args = {}) => actions.run(name, JSON.stringify(args)) };
}
const talk = ["C I need a tune-up. I'm Dana, at 22 Maple Avenue."];
const first = (s) => s.run("check_schedule", { day: "any", part_of_day: "any", job: "Tune-up" }).open_windows;
const readBack = (s, window, answer = "Yes.") => s.lines.push({ who: "agent", text: `22 Maple Avenue, ${window.say}. Is that right?` }, { who: "caller", text: answer });
const visit = (window, more) => ({ window_id: window.id, street: "22 Maple Avenue", name: "Dana", job: "Tune-up", note: "Routine.", ...more });

test("A visit is booked only after the address and time are read back and answered", () => {
  const s = setup(talk);
  const [window] = first(s);
  assert.equal(s.run("book_visit", visit(window)).booked, false);
  assert.equal(s.details.outcome, null);
  // Asking and booking in one breath doesn't count.
  s.lines.push({ who: "agent", text: `22 Maple Avenue, ${window.say}. Is that right?` });
  assert.equal(s.run("book_visit", visit(window)).booked, false);
  s.lines.push({ who: "caller", text: "Yes." });
  assert.equal(s.run("book_visit", visit(window)).booked, true);
  assert.equal(s.details.outcome, "booked");
  assert.equal(s.shown.at(-1).title, "Visit booked");
});

test("A question about the price isn't a yes", () => {
  const s = setup(talk);
  const [window] = first(s);
  readBack(s, window, "Yes. How much will it cost?");
  assert.match(s.run("book_visit", visit(window)).problem, /price/);
  s.lines.push({ who: "agent", text: "The visit is $89. Should I book it?" }, { who: "caller", text: "Okay, book it." });
  assert.equal(s.run("book_visit", visit(window)).booked, true);
});

test("A missing or made-up detail stops the booking and says what's missing", () => {
  for (const [change, problem] of [[{ name: "unknown" }, /name is missing/], [{ name: "" }, /name is missing/], [{ street: "Maple Avenue" }, /house number/], [{ job: "N/A" }, /reason/], [{ window_id: "2030-05-18-08" }, /isn't open/], [{ name: "Robert" }, /doesn't match/], [{ street: "29 Birch Street" }, /doesn't match/]]) {
    const s = setup(talk);
    const [window] = first(s);
    readBack(s, window);
    const result = s.run("book_visit", visit(window, change));
    assert.equal(result.booked, false);
    assert.match(result.problem, problem);
    assert.equal(s.details.outcome, null);
    assert.ok(!s.shown.some((a) => a.title === "Visit booked"));
  }
});

test("A time that fills up during the call can't be booked", () => {
  let time = now();
  const s = setup(talk, { now: () => time });
  const [window] = first(s);
  readBack(s, window);
  time = new Date("2030-05-20T15:00:00Z");
  assert.match(s.run("book_visit", visit(window)).problem, /isn't open/);
});

test("A town counts only if the caller said it", () => {
  const s = setup(talk);
  assert.equal(s.run("check_address", { street: "22 Maple Avenue", town: "Springfield", job: "Tune-up" }).address, "22 Maple Avenue");
  s.lines.push({ who: "caller", text: "It's in Springfield." });
  assert.equal(s.run("check_address", { street: "22 Maple Avenue", town: "Springfield", job: "Tune-up" }).address, "22 Maple Avenue, Springfield");
  s.lines.push({ who: "caller", text: "Sorry, Denver." });
  assert.match(s.run("check_address", { street: "22 Maple Avenue", town: "Denver", job: "Tune-up" }).problem, /outside the service area/);
});

test("With no heat or cooling, no time is offered until the agent asks who's at risk", () => {
  const s = setup(["C My AC is running but it's not cooling."]);
  const ask = { day: "any", part_of_day: "any", job: "AC repair: not cooling" };
  assert.match(s.run("check_schedule", ask).problem, /baby, elderly or unwell/);
  s.lines.push({ who: "agent", text: "Is anyone at home a baby, elderly or unwell?" }, { who: "caller", text: "No, just me." });
  assert.ok(s.run("check_schedule", ask).open_windows.length);
});

test("A time that isn't open leads to the nearest later one, never an earlier one", () => {
  const s = setup(talk);
  const saturday = s.run("check_schedule", { day: "2030-05-18", part_of_day: "morning", job: "Tune-up" });
  assert.equal(saturday.asked_time_is_open, false);
  assert.ok(saturday.open_windows.every((w) => w.id > "2030-05-18" && Number(w.id.slice(-2)) < 12));
  assert.ok(s.run("check_schedule", { day: "2040-01-01", part_of_day: "any", job: "Tune-up" }).open_windows.length);
});

test("Days said by name are understood", () => {
  const days = (day) => [...new Set(setup(talk).run("check_schedule", { day, part_of_day: "any", job: "Tune-up" }).open_windows.map((w) => w.id.slice(0, 10)))];
  assert.deepEqual([days("Monday")[0], days("tomorrow")[0], days("today")[0], days("next week")[0]], ["2030-05-20", "2030-05-15", "2030-05-14", "2030-05-20"]);
  assert.ok(days("any").length >= 1);
});

test("Changing the time moves the visit and keeps the old time to show", () => {
  const s = setup(talk);
  const [one, two] = first(s);
  readBack(s, one);
  s.run("book_visit", visit(one));
  readBack(s, two, "Yes, move it.");
  assert.equal(s.run("book_visit", visit(two)).booked, true);
  assert.equal(s.shown.at(-1).title, "Visit moved");
  assert.equal(s.details.old.window, one.say);
});

test("The agent gets only the prices the company allows", () => {
  const range = setup().run("look_up_price", { service: "ac_repair" });
  assert.equal(range.visit_fee, `$${COMPANY.visitFee}`);
  assert.match(range.work_starts_from_about, /150/);
  assert.match(range.always_say, /technician confirms the exact price before any work/);
  const fee = JSON.stringify(setup([], { priceMode: "fee" }).run("look_up_price", { service: "ac_repair" }));
  assert.doesNotMatch(fee, /150/);
  const system = JSON.stringify(setup().run("look_up_price", { service: "new_system" }));
  assert.match(system, /free in-home estimate/);
  assert.doesNotMatch(system, /\$/);
});

test("Every window is two hours, on a weekday and not already starting", () => {
  const all = openWindows(now());
  assert.ok(all.length > 10);
  for (const w of all) assert.ok(![0, 6].includes(new Date(`${w.date}T12:00:00Z`).getUTCDay()));
  assert.ok(!all.some((w) => w.date === "2030-05-14" && w.start <= 11));
  assert.ok(COMPANY.windows.every(([a, b]) => b - a === 2));
});

test("Days in the next week are said without a date, and later ones with it", () => {
  for (const w of openWindows(now())) assert.equal(/May|June/.test(w.label), w.date >= "2030-05-21", w.label);
});

test("Broken or unknown actions never count as done", () => {
  const s = setup();
  const actions = createActions({ now });
  assert.equal(actions.run("book_visit", "{not json").ok, false);
  assert.equal(actions.run("constructor", "{}").ok, false);
  assert.equal(s.run("book_visit", {}).booked, false);
  assert.ok(TOOLS.every((t) => t.parameters.additionalProperties === false));
});

test("Spoken and written numbers match", () => {
  for (const [text, number] of [["fourteen", "14"], ["twenty-two", "22"], ["twenty three eighty seven", "2387"], ["one forty two", "142"], ["six one five", "615"], ["four hundred", "400"], ["two hundred five", "205"]]) assert.deepEqual(wordList(text), [number], text);
  assert.ok(saidAmount("It's eighty-nine dollars.", 89) && saidAmount("about a hundred and fifty", 150) && !saidAmount("$1500", 150));
});

test("Each detail points to the caller's latest words for it", () => {
  const lines = [{ who: "caller", text: "I'm at 14 Oak Street." }, { who: "agent", text: "14 Oak Street?" }, { who: "caller", text: "No, forty Oak Street." }];
  const { line, start, end } = findSource(lines, "40 Oak Street", { all: true });
  assert.equal(lines[line].text.slice(start, end), "forty Oak Street");
  assert.equal(findSource(lines, "Priya", { all: true }), null);
});

test("The card shows gaps as gaps, and a price only if the agent said it", () => {
  const details = { outcome: null, job: "", name: "", address: "", window: null, note: "", reason: null, prices: [{ label: "AC repair", fee: 89, from: 150 }], old: {} };
  const value = (lines, key, more) => visitCard({ lines, details: { ...details, ...more }, kind: "live" }).fields.find((f) => f.key === key).value;
  assert.equal(value([], "name"), "");
  assert.equal(value([], "price"), "Not discussed");
  assert.equal(value([{ who: "agent", text: "The visit is $89." }], "price"), "$89 visit");
  assert.equal(value([{ who: "agent", text: "It's $89, and repairs start from about $150." }], "price"), "$89 visit, AC repair from about $150");
  assert.match(value([], "price", { outcome: "handed", reason: "gas_or_co" }), /Safety came first/);
});

test("The schedule check shows the day the caller asked for, and every time the agent was given", () => {
  const ask = (day) => { const s = setup(talk), got = s.run("check_schedule", { day, part_of_day: "afternoon", job: "Tune-up" }); return { got: got.open_windows, text: s.shown.at(-1).text }; };
  for (const day of ["Monday", "next Monday", "Monday, May 20", "2030-05-20"]) {
    const { got, text } = ask(day);
    assert.ok(got.every((w) => w.id.startsWith("2030-05-20")), day);
    assert.match(text, /Monday/);
    assert.doesNotMatch(text, /Today|Tomorrow/);
  }
  assert.ok(ask("Monday, May 27").got.every((w) => w.id.startsWith("2030-05-27")));
  const any = ask("any");
  for (const w of any.got) assert.ok(any.text.includes(w.say), w.say);
});

test("\"Next Monday\" said on a Monday means a week later", () => {
  const s = setup(talk, { now: () => new Date("2030-05-20T15:00:00Z") });
  assert.ok(s.run("check_schedule", { day: "next Monday", part_of_day: "any", job: "Tune-up" }).open_windows[0].id.startsWith("2030-05-27"));
});

test("After the address, the agent is told the next missing detail and never to ask what's wrong", () => {
  const next = (more, said = talk) => setup(said).run("check_address", { street: "22 Maple Avenue", job: "Furnace tune-up", ...more });
  assert.match(next({}).ask_next, /name/);
  assert.match(next({}).known, /Furnace tune-up.*Don't ask what's wrong/);
  assert.match(next({ name: "Dana" }).next, /check_schedule/);
  assert.match(next({ job: "AC repair: not cooling" }, ["C My AC is not cooling at 22 Maple Avenue."]).ask_next, /baby/);
  const s = setup(talk);
  first(s);
  assert.equal(s.run("check_address", { street: "22 Maple Avenue", name: "Dana", job: "Tune-up" }).next, undefined);
});

test("In each sample, the booked time is one the schedule check showed", () => {
  for (const id of ["ac", "tune-up"]) {
    const { actions, details } = JSON.parse(readFileSync(new URL(`../public/samples/${id}.json`, import.meta.url)));
    assert.ok(actions.some((a) => a.title === "Checked the schedule" && a.text.includes(details.window.label)), id);
  }
});
