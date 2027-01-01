// Manages invites and the off switch. Codes are shown once and never saved, only their fingerprints.
// npm run invite -- add "Guest 1" 3    npm run invite -- off "Guest 1"    npm run invite -- list
// npm run calls -- off                 npm run calls -- on
// For the website: npm run online -- calls off    npm run online -- invite list    npm run online -- calls reset
import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { hashCode } from "../lib/access.js";
import { createRedis, createRedisStore } from "../lib/redis.js";

const folder = new URL("../private/", import.meta.url);
const file = new URL("access.json", folder);

/** Starts today's counts again. Invites, the off switch and calls in progress stay as they are. */
export function resetCounts(state) {
  Object.assign(state, { site: 0, visitors: {}, codes: {} });
  return true;
}

/** Returns the new settings and what to print. Throws with a plain message. */
export function changeAccess(settings, [area, action, label, daily = "3"], { page = "http://localhost:4173/", command = "npm run " } = {}) {
  const { live = false, invites = [] } = settings;
  if (area === "calls" && ["on", "off"].includes(action)) {
    return { settings: { live: action === "on", invites }, say: `Live calls are ${action}.` };
  }
  if (area !== "invite") throw new Error("Use: npm run calls -- on, or npm run calls -- off");
  if (action === "list" || !action) {
    const rows = invites.map((i) => `${i.on ? "on " : "off"}  ${i.label}  (${i.daily} calls a day)`);
    return { settings, say: [`Live calls are ${live ? "on" : "off"}.`, ...(rows.length ? rows : ["No invites yet."])].join("\n") };
  }
  if (!label) throw new Error('Add a label in quotes, such as "Guest 1".');
  const found = invites.find((i) => i.label === label);
  if (action === "add") {
    if (found) throw new Error(`"${label}" already exists. Pick another label.`);
    if (!/^([1-9]|1\d|20)$/.test(daily)) throw new Error("The daily limit must be 1 to 20.");
    const code = randomBytes(18).toString("base64url");
    return {
      settings: { live, invites: [...invites, { id: randomUUID(), label, hash: hashCode(code), daily: Number(daily), on: true }] },
      say: `Private link for "${label}" (${daily} calls a day). It's shown only once:\n${page}#invite=${code}${live ? "" : `\nLive calls are off. Turn them on with: ${command}calls${command.endsWith("-- ") ? "" : " --"} on`}`,
    };
  }
  if (!["on", "off"].includes(action)) throw new Error("Use add, on, off or list.");
  if (!found) throw new Error(`There is no invite called "${label}".`);
  return { settings: { live, invites: invites.map((i) => (i === found ? { ...i, on: action === "on" } : i)) }, say: `"${label}" is ${action}.` };
}

if (import.meta.main) {
  try {
    const args = process.argv.slice(2);
    const site = args[0] === "online";
    if (site) args.shift();
    const { KV_REST_API_URL: url, KV_REST_API_TOKEN: token } = process.env;
    if (site && !(url && token)) throw new Error("The website's database settings are missing from .env.online.");
    const redis = site && createRedis({ url, token });
    if (args[0] === "calls" && args[1] === "reset") {
      if (!site) throw new Error("This resets the website only. Use: npm run online -- calls reset");
      await createRedisStore(redis).update(resetCounts);
      console.log("Today's call counts are back to zero.");
      process.exit();
    }
    let settings = {};
    if (site) settings = JSON.parse((await redis("GET", "access")) ?? "{}");
    else {
      try {
        settings = JSON.parse(readFileSync(file, "utf8"));
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    }
    const next = changeAccess(settings, args, site ? { page: "https://over2you.vercel.app/", command: "npm run online -- " } : undefined);
    if (site) await redis("SET", "access", JSON.stringify(next.settings));
    else {
      mkdirSync(folder, { recursive: true });
      writeFileSync(new URL("access.json.new", folder), JSON.stringify(next.settings, null, 2) + "\n");
      renameSync(new URL("access.json.new", folder), file);
    }
    console.log(next.say);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
