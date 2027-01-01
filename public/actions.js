// What the agent can really do on a call. No page elements and no network, so every rule here can be tested.
import { COMPANY } from "./company.js";
import { wordList as words } from "./words.js";

const DAY = 86_400_000;
const DAYS_AHEAD = 14;
const PLACEHOLDER = /^(unknown|none|n\/?a|not (given|provided|collected|sure)|caller|customer|name|address|tbd|\?+|-)?$/i;
const clean = (v) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, 300) : "");
const real = (v) => (PLACEHOLDER.test(clean(v)) ? "" : clean(v));
const hour = (h) => `${h % 12 || 12}`;
const half = (h) => (h < 12 ? "AM" : "PM");
const span = ([a, b]) => (half(a) === half(b) ? `${hour(a)} to ${hour(b)} ${half(b)}` : `${hour(a)} ${half(a)} to ${hour(b)} ${half(b)}`);

function parts(date, timeZone) {
  const got = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23", weekday: "long" })
      .formatToParts(date).map((p) => [p.type, p.value]),
  );
  return { date: `${got.year}-${got.month}-${got.day}`, hour: Number(got.hour), weekday: got.weekday };
}
const dayName = (iso) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "long", month: "long", day: "numeric" }).format(new Date(`${iso}T12:00:00Z`));

/** The open arrival windows for the next two weeks. Some are already taken, always the same ones. */
export function openWindows(now = new Date(), company = COMPANY) {
  const today = parts(now, company.timeZone);
  const noon = new Date(`${today.date}T12:00:00Z`).getTime();
  const open = [];
  for (let ahead = 0; ahead < DAYS_AHEAD; ahead += 1) {
    const date = new Date(noon + ahead * DAY);
    if ([0, 6].includes(date.getUTCDay())) continue;
    const iso = date.toISOString().slice(0, 10);
    // Within a week the day is enough. Later days need the date too.
    const when = ahead === 0 ? "Today" : ahead === 1 ? "Tomorrow" : ahead < 7 ? dayName(iso).split(",")[0] : dayName(iso);
    company.windows.forEach((hours, i) => {
      if (ahead === 0 && hours[0] <= today.hour + 1) return;
      if ((date.getUTCDate() + i) % 3 === 0) return;
      open.push({ id: `${iso}-${String(hours[0]).padStart(2, "0")}`, date: iso, start: hours[0], label: `${when}, ${span(hours)}` });
    });
  }
  return open;
}

/** The days the agent can name, so "next Tuesday" always means the same date. */
export function calendar(now = new Date(), company = COMPANY) {
  const { date } = parts(now, company.timeZone);
  const noon = new Date(`${date}T12:00:00Z`).getTime();
  return Array.from({ length: DAYS_AHEAD }, (_, i) => {
    const iso = new Date(noon + i * DAY).toISOString().slice(0, 10);
    return `${i === 0 ? "Today, " : ""}${dayName(iso)} = ${iso}`;
  });
}

/** Turns "Monday", "tomorrow", "next week" or a date into a date. Anything else means any day. */
function toDate(day, now, company) {
  const said = String(day ?? "").toLowerCase();
  if (/^\d{4}-\d\d-\d\d$/.test(said)) return said;
  const { date } = parts(now, company.timeZone);
  const ahead = (n) => new Date(new Date(`${date}T12:00:00Z`).getTime() + n * DAY).toISOString().slice(0, 10);
  if (/today/.test(said)) return ahead(0);
  if (/tomorrow/.test(said)) return ahead(1);
  // "Monday, May 27" means that date, not the nearest Monday.
  for (let n = 0; n < DAYS_AHEAD; n += 1) {
    if (new RegExp(`\\b${dayName(ahead(n)).split(", ")[1]}(?!\\d)`, "i").test(said)) return ahead(n);
  }
  for (let n = 0; n < 7; n += 1) {
    const name = dayName(ahead(n)).split(",")[0].toLowerCase();
    if (n === 0 && said.includes(name) && /next/.test(said)) return ahead(7);
    if (said.includes(name) || (/next week/.test(said) && name === "monday" && n > 0)) return ahead(n);
  }
  return "";
}

const WHY = {
  gas_or_co: "Gas smell or carbon monoxide alarm",
  danger: "Someone may be in danger",
  water: "Water that won't stop",
  person_at_risk: "No heat or cooling, with someone at risk",
  asked: "The caller asked for a person",
  complaint: "A complaint about past work",
  price_dispute: "The caller disputes a price",
};
const SAFETY = ["gas_or_co", "danger", "water", "person_at_risk"];
const text = (description) => ({ type: "string", description });
const SO_FAR = {
  job: text("The problem or job in a few words, such as 'AC repair: not cooling'. Only what the caller said."),
  name: text("The caller's name, if they have given it. Otherwise leave it out."),
};
const tool = (name, description, properties, required) => ({ type: "function", name, description, parameters: { type: "object", properties, required, additionalProperties: false } });

/** What OpenAI is told about each action. */
export const TOOLS = [
  tool("check_address", "Check that an address is complete and in the service area. Use it each time the caller gives or corrects an address.",
    { street: text("House number and street, in the caller's words, such as '22 Maple Avenue'."), town: text("The town, only if the caller said one."), ...SO_FAR }, ["street", "job"]),
  tool("check_schedule", "Find open two-hour arrival windows. Use it before offering any time, and again if the caller wants another day or time. For 'next week', use next Monday's date. Use 'any' unless the caller asked for a certain day or part of the day.",
    { day: text("A date such as 2030-05-14, or 'any'."), part_of_day: { type: "string", enum: ["any", "morning", "afternoon"] }, ...SO_FAR }, ["day", "part_of_day", "job"]),
  tool("look_up_price", "Look up what you may say about a price. Use it before saying any price.",
    { service: { type: "string", enum: Object.keys(COMPANY.prices) } }, ["service"]),
  tool("book_visit", "Book the visit, or move a visit booked on this call. Use it only after you read back the address and time and the caller said yes.",
    { window_id: text("The id of an open window from check_schedule."), first_choice_window_id: text("Only if the caller first chose a different window and then changed it: that window's id."),
      street: text("House number and street."), town: text("The town, only if the caller said one."), name: text("The caller's name."), job: SO_FAR.job,
      note: text("One or two short sentences for the technician. Only facts about the job from this call. Leave out the day, time, address and prices.") }, ["window_id", "street", "name", "job", "note"]),
  tool("hand_off", "Hand the call to the on-duty dispatcher, a person.",
    { reason: { type: "string", enum: Object.keys(WHY) }, ...SO_FAR, street: text("House number and street, if the caller gave it."), note: text("One or two short sentences for the dispatcher. Only facts from this call, including any safety advice you gave.") }, ["reason", "job", "note"]),
  tool("end_call", "Hang up. Use it only after the caller says they're finished and you have said goodbye.", {}, []),
];

const ROAD_TYPES = new Set("street avenue ave road drive lane court way boulevard blvd place circle terrace highway".split(" "));
const NO_HEAT_OR_COOLING = /\b(not|no|isn.t|won.t|stopped|without)\b.{0,24}\b(cool|cooling|heat|heating)\b|(cold|warm|hot) air|too (hot|cold)|freezing/i;
const ASKED_RISK = /baby|babies|infant|newborn|elderly|older|unwell|ill\b|sick/i;

/**
 * Runs the agent's actions for one call and keeps what was collected.
 * lines() returns what was said so far: [{ who, text }]. show(action) puts an action on the page.
 */
export function createActions({ now = () => new Date(), priceMode = "range", lines = () => [], show = () => {}, company = COMPANY } = {}) {
  const details = { outcome: null, job: "", name: "", address: "", window: null, note: "", reason: null, prices: [], old: {} };
  const offered = new Map();
  const doubted = new Set();
  let addressOk = false;
  const act = (icon, tone, title, line) => show({ icon, tone, title, text: line });
  const heard = () => lines().filter((l) => l.who === "caller").map((l) => l.text).join(" ");
  const wasSaid = (value) => {
    const said = new Set(words(heard()));
    return words(value).every((w) => said.has(w));
  };

  // No heat or cooling can put someone at risk, so the agent must ask before it offers a time.
  function mustAskRisk() {
    const all = lines();
    return NO_HEAT_OR_COOLING.test(`${details.job}. ${heard()}`) && !all.some((l) => l.who === "agent" && ASKED_RISK.test(l.text)) && !ASKED_RISK.test(heard());
  }
  // After the address, says which detail is still missing, so the agent doesn't ask for one it already has.
  function askNext() {
    if (mustAskRisk()) return { ask_next: "Is anyone at home a baby, elderly or unwell?" };
    if (details.outcome || offered.size) return {};
    if (!details.job) return { ask_next: "What do you need done?" };
    const known = `The caller already said what they need: ${details.job}. Don't ask what's wrong.`;
    if (!details.name) return { known, ask_next: "What name should the visit be under?" };
    return { known, next: "If the caller already gave a day, use check_schedule now. If not, ask which day works." };
  }
  // The address and time must be read out, and then answered, before anything is booked.
  function wasReadBack(address, window) {
    const all = lines();
    const answer = all.findLastIndex((l) => l.who === "caller");
    const number = words(address)[0], start = String(window.start % 12 || 12);
    return all.slice(0, answer).some((l) => l.who === "agent" && words(l.text).includes(number) && words(l.text).includes(start) && /\?|confirm|correct|right/i.test(l.text));
  }

  // Keeps the earlier value when the caller changes one, so the page can show both.
  function set(key, value) {
    if (!value || value === details[key]) return;
    if (details[key] && words(details[key]).join(" ") !== words(value).join(" ") && key !== "job" && key !== "note") details.old[key] = details[key];
    details[key] = value;
  }
  function keep({ job, name }) {
    set("job", real(job));
    set("name", real(name));
  }
  function place(street, town) {
    const road = real(street).replace(/[,.]+$/, "");
    const city = wasSaid(real(town)) ? real(town) : ""; // The agent can't add a town the caller never said.
    if (!/^\d+[a-z]?\s+\S*[a-z]/i.test(road)) return { problem: "The house number or the street name is missing. Ask for just the missing part." };
    if (city && !company.towns.some((t) => t.toLowerCase() === city.toLowerCase())) {
      return { problem: `${city} is outside the service area. Say so, and that the company covers ${company.towns.join(", ")}.`, outside: `${road}, ${city}` };
    }
    const named = words(road).some((w) => words(city).includes(w)) && road.toLowerCase().endsWith(city.toLowerCase());
    return { address: city && !named ? `${road}, ${city}` : road };
  }
  // A detail that isn't in the caller's words is checked with them once, so a guess can't slip through.
  function notHeard(key, value) {
    const said = new Set(words(heard()));
    const found = words(value).filter((w) => /\d/.test(w) || (w.length > 2 && !ROAD_TYPES.has(w)));
    if (found.every((w) => said.has(w)) || doubted.has(`${key}:${value}`)) return false;
    doubted.add(`${key}:${value}`);
    return true;
  }

  const run = {
    check_address({ street, town, ...rest }) {
      keep(rest);
      const { address, problem, outside } = place(street, town);
      if (problem) {
        act("ask", "p", outside ? "Outside the service area" : "Address not complete", outside ? `${outside} isn't covered.` : "Asking for the missing part.");
        return { ok: false, problem };
      }
      addressOk = true;
      set("address", address);
      act("check", "g", "Found the address", `${address} is in the service area.`);
      return {
        ok: true, address, in_service_area: true,
        ...(real(town) && !address.includes(real(town)) && { town: "The caller didn't name a town, so don't say one." }),
        ...askNext(),
      };
    },
    check_schedule({ day, part_of_day: part, ...rest }) {
      keep(rest);
      if (mustAskRisk()) return { ok: false, problem: "First ask if anyone at home is a baby, elderly or unwell. Offer times after they answer." };
      const all = openWindows(now(), company);
      day = toDate(day, now(), company);
      const dated = Boolean(day);
      const partFits = (w) => (part === "morning" ? w.start < 12 : part === "afternoon" ? w.start >= 12 : true);
      const fits = all.filter((w) => (!dated || w.date === day) && partFits(w));
      // Nothing then? Offer the nearest times after it, keeping morning or afternoon if possible.
      const later = all.filter((w) => !dated || w.date >= day);
      const list = [fits, later.filter(partFits), later, all].find((l) => l.length).slice(0, 3);
      for (const w of list) offered.set(w.id, w);
      act("check", "g", "Checked the schedule", `${fits.length ? "" : "That time isn't open. "}${list.length > 1 ? `Open: ${list.map((w) => w.label).join("; ")}.` : `${list[0].label} is open.`}`);
      return { asked_time_is_open: fits.length > 0, open_windows: list.map(({ id, label }) => ({ id, say: label })), how: "Offer one or two of these by day and time. Never mention an id." };
    },
    look_up_price({ service }) {
      const price = company.prices[service] ?? company.prices.other;
      if (price.estimate) {
        act("check", "g", "Checked the price list", "New system: free in-home estimate.");
        return { say: "There's no price over the phone for a new system. Offer a free in-home estimate.", free_estimate: true };
      }
      const range = priceMode === "range" && price.from;
      details.prices.push({ label: price.label, fee: company.visitFee, from: range ? price.from : null });
      act("check", "g", "Checked the price list", `${price.label}: visit fee${range ? " and starting price" : " only"}.`);
      return {
        visit_fee: `$${company.visitFee}`,
        ...(range ? { work_starts_from_about: `$${price.from}` } : { repair_price: "Don't give one. Say the technician prices it on site." }),
        always_say: "The technician confirms the exact price before any work.",
      };
    },
    book_visit({ window_id: id, first_choice_window_id: first, street, town, name, job, note }) {
      const fail = (problem, line) => {
        act("ask", "p", "Not booked yet", line);
        return { booked: false, problem, rule: "Tell the caller it isn't booked yet, and fix this first." };
      };
      const { address, problem } = place(street, town);
      if (problem) return fail(problem, "The address needs another look.");
      if (!real(name)) return fail("The caller's name is missing. Ask for it.", "The name is missing.");
      if (!real(job)) return fail("The reason for the visit is missing. If the caller already said what they need, use that. If not, ask what they need.", "The reason for the visit is missing.");
      if (!addressOk || details.address !== address) {
        const checked = run.check_address({ street, town });
        if (!checked.ok) return fail(checked.problem, "The address needs another look.");
      }
      if (notHeard("address", real(street))) return fail("That address doesn't match what the caller said. Ask them to repeat the house number and street.", "Checking the address again.");
      if (notHeard("name", real(name))) return fail("That name doesn't match what the caller said. Ask them to repeat their name.", "Checking the name again.");
      const window = offered.get(id);
      if (!window || !isStillOpen(id, now(), company)) {
        offered.delete(id);
        return fail("That time isn't open any more. Use check_schedule and offer another.", "That time isn't open.");
      }
      const answer = lines().findLast((l) => l.who === "caller")?.text ?? "";
      if (/how much|what.s the (price|cost|charge)|\b(cost|price)\b.*\?/i.test(answer)) {
        return { booked: false, wait: true, problem: "Not booked yet. The caller asked about the price. Answer that, then ask if you should book it, and wait for a yes." };
      }
      if (!wasReadBack(address, window)) {
        return { booked: false, wait: true, problem: `Not booked yet. Read back "${address}, ${window.label}", ask if that's right, and wait for the caller to say yes.` };
      }
      keep({ job, name });
      const before = details.window ?? offered.get(first);
      if (before && before.id !== id) details.old.window = before.label;
      const moved = details.outcome === "booked" && before?.id !== id;
      details.window = window;
      details.note = real(note);
      details.outcome = "booked";
      act("check", "g", moved ? "Visit moved" : "Visit booked", `${window.label}.`);
      return { booked: true, window: window.label, address, name: details.name };
    },
    hand_off({ reason, street, note, ...rest }) {
      keep(rest);
      const { address } = place(street, "");
      if (address && !details.address) set("address", address);
      Object.assign(details, { outcome: "handed", reason: WHY[reason] ? reason : "asked", note: real(note) });
      act("phone", "", "Starting a handoff", "Calling the on-duty dispatcher.");
      return { connecting: true };
    },
    end_call: () => ({ ok: true }),
  };

  return {
    details,
    isSafety: () => SAFETY.includes(details.reason),
    run(name, args) {
      let input;
      try {
        input = JSON.parse(args || "{}");
      } catch {
        input = null;
      }
      if (!Object.hasOwn(run, name) || !input || typeof input !== "object") return { ok: false, problem: "That didn't work. Try again." };
      return run[name](input);
    },
  };
}

export const isStillOpen = (id, now, company) => openWindows(now, company).some((w) => w.id === id);
export const reasonLabel = (reason) => WHY[reason] ?? "";
