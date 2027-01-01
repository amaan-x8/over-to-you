import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** Keeps today's counts in one file, so restarting the server doesn't reset them. */
export function createFileStore(path) {
  let state;
  try {
    state = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    // A missing file means a first run. A damaged one must not reset the limits.
    if (error.code !== "ENOENT") throw error;
    state = {};
  }
  return {
    /** Changes the counts in one step, so two requests can't slip through together. */
    async update(change) {
      const result = change(state);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(`${path}.new`, JSON.stringify(state));
      renameSync(`${path}.new`, path);
      return result;
    },
  };
}

export function createMemoryStore(state = {}) {
  return { update: async (change) => change(state) };
}
