// Turns a finished call into the visit card. Every detail says where it came from, and nothing is guessed.
import { splitWords } from "./words.js";

const SPOKEN = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
function spoken(n) {
  if (n < 20) return SPOKEN[n];
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? ` ${SPOKEN[n % 10]}` : "");
  return `${SPOKEN[Math.floor(n / 100)]} hundred${n % 100 ? ` ${spoken(n % 100)}` : ""}`;
}
/** Whether the agent really said this amount, in figures or words. */
export function saidAmount(text, amount) {
  const plain = text.toLowerCase().replace(/[-,]/g, " ").replace(/ and /g, " ").replace(/\s+/g, " ");
  return new RegExp(`(^|[^\\d])${amount}(?!\\d)`).test(plain) || new RegExp(`\\b(a |one )?${spoken(amount).replace(/^one hundred/, "hundred")}\\b(?! (dollars )?hundred)`).test(plain);
}

const tokens = splitWords;
const SMALL = new Set("a an the and or of to is are was it its it's i i'm my in on at for with not no be can you your we our this that".split(" "));

/** The caller's latest run of words that best matches a detail: { line, start, end }, or null. */
export function findSource(lines, detail, { all = false } = {}) {
  const want = tokens(detail).map((t) => t.word);
  const useful = want.filter((w) => !SMALL.has(w));
  let best = null;
  lines.forEach((line, i) => {
    if (line.who !== "caller") return;
    const has = tokens(line.text);
    for (let a = 0; a < has.length; a += 1) {
      if (!useful.includes(has[a].word)) continue;
      let b = a;
      for (let k = a + 1; k < has.length && k <= a + want.length + 1; k += 1) if (useful.includes(has[k].word)) b = k;
      const score = new Set(has.slice(a, b + 1).map((t) => t.word).filter((w) => useful.includes(w))).size;
      if (!best || score > best.score || (score === best.score && all && i > best.line)) best = { line: i, start: has[a].start, end: has[b].end, score };
    }
  });
  if (!best || (all && best.score < Math.ceil(useful.length / 2))) return null;
  return { line: best.line, start: best.start, end: best.end };
}

/**
 * The card's heading and fields. Each field: { key, label, value, old, from, wide, text }.
 * from is { line, start, end } for the caller's words, or a short sentence about where else it came from.
 */
export function visitCard({ lines, details, kind }) {
  const { outcome, job, name, address, window, note, reason, prices, old = {} } = details;
  const agent = lines.filter((l) => l.who === "agent").map((l) => l.text).join(" ");
  const safety = ["gas_or_co", "danger", "water", "person_at_risk"].includes(reason);
  const heard = prices.filter((p) => saidAmount(agent, p.fee) || (p.from && saidAmount(agent, p.from)));
  const price = heard.length
    ? [...new Set([...(heard.some((p) => saidAmount(agent, p.fee)) ? [`$${heard[0].fee} visit`] : []), ...heard.filter((p) => p.from && saidAmount(agent, p.from)).map((p) => `${p.label.toLowerCase().replace(/^ac /, "AC ")} from about $${p.from}`)])].join(", ")
    : "";
  const fromCaller = (value) => (value ? findSource(lines, value, { all: true }) ?? "The agent recorded this. The captions show it differently." : null);

  const head = {
    booked: ["check", "g", "Visit booked", "On the schedule before the caller hung up"],
    handed: ["person", "g", "Handed to a person", safety ? "Emergency. No visit was booked by the AI" : "The dispatcher takes it from here"],
  }[outcome] ?? ["ask", "p", "No visit booked", "The call ended before a visit was booked"];
  if (outcome === "handed" && window) head[3] = "A visit was booked first, then the dispatcher took over";

  return {
    head,
    fields: [
      { key: "job", label: "Job", value: job, from: job ? findSource(lines, job) ?? "The agent summed this up from the call." : null },
      window
        ? { key: "window", label: "Arrival window", value: window.label, old: old.window, from: "From the schedule." }
        : { key: "window", label: "Arrival window", value: outcome === "handed" ? "Dispatcher to decide" : "", from: outcome === "handed" ? "No time was booked on this call." : null },
      { key: "address", label: "Address", value: address, old: old.address, from: fromCaller(address) },
      { key: "name", label: "Name", value: name, old: old.name, from: fromCaller(name) },
      price
        ? { key: "price", label: "Price the caller heard", value: price, from: "From the company's price list.", wide: true, choice: true }
        : { key: "price", label: "Price the caller heard", value: safety ? "Not discussed. Safety came first" : "Not discussed", from: "No price came up on this call.", wide: true, choice: !safety },
      { key: "note", label: `Note for the ${outcome === "handed" ? "dispatcher" : "technician"}`, value: note, from: kind === "scripted" ? "Written for this example." : "Written by the agent from the call.", wide: true, text: true },
    ],
  };
}
