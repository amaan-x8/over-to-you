import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const folder = fileURLToPath(new URL("../rules/", import.meta.url));

// Every file in rules/ is one business.
const businesses = new Map(
  readdirSync(folder)
    .filter((name) => name.endsWith(".json"))
    .map((name) => JSON.parse(readFileSync(join(folder, name), "utf8")))
    .map((business) => [business.id, business]),
);

export const getBusiness = (id) => businesses.get(id);
