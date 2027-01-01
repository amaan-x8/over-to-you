import { checkLine } from "./checker.js";
import { getResult } from "../public/result.js";

/**
 * Checks every caller line in a call, then works out the result.
 * If any line fails, the whole call fails, so a failed check never looks like a result.
 */
export async function checkCall(client, call, model) {
  // A few at a time, so a long call doesn't trip the API's limit on requests at once.
  const checks = call.lines.map(() => null);
  const waiting = call.lines.map((line, i) => i).filter((i) => call.lines[i].speaker === "caller");
  const work = async () => {
    for (let i = waiting.shift(); i !== undefined; i = waiting.shift()) {
      checks[i] = await checkLine(client, { business: call.business, line: call.lines[i].text, earlier: call.lines.slice(0, i) }, model);
    }
  };
  await Promise.all(Array.from({ length: 6 }, work));
  const lines = call.lines.map((line, i) => (checks[i] ? { ...line, check: checks[i].check } : line));
  const done = checks.filter(Boolean);

  return {
    call: {
      ...call,
      lines,
      outcome: getResult(lines.map(({ check, ...line }) => ({ ...line, ...check }))),
    },
    models: done.map((c) => c.model),
    usage: {
      input: done.reduce((sum, c) => sum + c.usage.input, 0),
      output: done.reduce((sum, c) => sum + c.usage.output, 0),
    },
  };
}
