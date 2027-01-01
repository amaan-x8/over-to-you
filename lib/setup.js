// Connects the parts for the real server. Tests build their own.
import { fileURLToPath } from "node:url";
import Anthropic from "@anthropic-ai/sdk";
import { createFileAccess } from "./access.js";
import { createCallHandlers } from "./call-handler.js";
import { DEFAULT_MODEL } from "./checker.js";
import { createLiveCalls } from "./live-calls.js";
import { createHangUpLater } from "./hang-up-later.js";
import { createRedis, createRedisAccess, createRedisStore } from "./redis.js";
import { createFileStore } from "./store.js";

const path = (p) => fileURLToPath(new URL(p, import.meta.url));

let client;
export function getClient() {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new Error("No API key is set.");
  client ??= new Anthropic({ apiKey, timeout: 20_000, maxRetries: 1 });
  return client;
}
export const model = process.env.CLAUDE_MODEL || DEFAULT_MODEL;

const env = process.env;
const TARGET = `https://${env.VERCEL_PROJECT_PRODUCTION_URL}/api/hangup`;

/** Online, the counts need the shared database and every call needs a booked hang-up. Without both, live calls stay off. */
function online() {
  const ready = env.VERCEL_ENV === "production" && env.VERCEL_PROJECT_PRODUCTION_URL && env.KV_REST_API_URL && env.KV_REST_API_TOKEN && env.QSTASH_TOKEN && env.QSTASH_CURRENT_SIGNING_KEY;
  if (!ready) return null;
  const redis = createRedis({ url: env.KV_REST_API_URL, token: env.KV_REST_API_TOKEN });
  return createLiveCalls({
    store: createRedisStore(redis),
    access: createRedisAccess(redis),
    getKey: () => env.OPENAI_API_KEY,
    hangUpLater: createHangUpLater({ token: env.QSTASH_TOKEN, service: env.QSTASH_URL || undefined, target: TARGET }),
  });
}

/** On this computer, two private files do the same job. */
const local = () =>
  createLiveCalls({
    store: createFileStore(path("../private/usage.json")),
    access: createFileAccess(path("../private/access.json")),
    getKey: () => env.OPENAI_API_KEY,
  });

export const live = env.VERCEL ? online() : local();
const signing = env.VERCEL ? { target: TARGET, keys: [env.QSTASH_CURRENT_SIGNING_KEY, env.QSTASH_NEXT_SIGNING_KEY] } : null;
export const handlers = createCallHandlers({ live, getClient, model, signing });
