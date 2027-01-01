// Runs the page and its live parts on this computer only.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../public/", import.meta.url));
const { headers } = JSON.parse(await readFile(new URL("../vercel.json", import.meta.url), "utf8"));
const shared = Object.fromEntries(headers[0].headers.map(({ key, value }) => [key, value]));
const MAX_BODY = 100_000;
const types = {
  ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".m4a": "audio/mp4", ".mp4": "video/mp4",
};

/** routes: { "/api/call": handler }. change(path, text) lets a test swap a page file. */
export function createPageServer(routes, change = (_, body) => body) {
  async function api(req, pathname) {
    if (req.method !== "POST") return new Response(null, { status: 405 });
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_BODY) return new Response(null, { status: 413 });
      chunks.push(chunk);
    }
    // The visitor's address comes from the connection, never from a header they could fake.
    const head = { "x-real-ip": req.socket.remoteAddress ?? "unknown" };
    for (const name of ["origin", "x-invite"]) if (req.headers[name]) head[name] = req.headers[name];
    return routes[pathname](new Request(`http://localhost:${req.socket.localPort}${pathname}`, { method: "POST", headers: head, body: Buffer.concat(chunks) }));
  }

  return createServer(async (req, res) => {
    const { pathname } = new URL(req.url, "http://localhost");
    if (Object.hasOwn(routes, pathname)) {
      try {
        const response = await api(req, pathname);
        res.writeHead(response.status, { ...shared, ...Object.fromEntries(response.headers) });
        return res.end(await response.text());
      } catch (error) {
        console.error("Request failed:", error?.name);
        return res.headersSent ? res.end() : res.writeHead(500, shared).end();
      }
    }
    try {
      const file = normalize(join(root, pathname === "/" ? "index.html" : decodeURIComponent(pathname)));
      if (!file.startsWith(root.endsWith(sep) ? root : root + sep)) throw new Error("Outside the page folder.");
      const body = Buffer.from(change(pathname, await readFile(file)));
      const head = { ...shared, "Content-Type": types[extname(file)] ?? "application/octet-stream", "Accept-Ranges": "bytes", "Cache-Control": "no-store" };
      const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? "");
      if (range && Number(range[1]) < body.length) {
        const start = Number(range[1]);
        const end = Math.min(range[2] ? Number(range[2]) : body.length - 1, body.length - 1);
        res.writeHead(206, { ...head, "Content-Range": `bytes ${start}-${end}/${body.length}`, "Content-Length": end - start + 1 });
        return res.end(body.subarray(start, end + 1));
      }
      res.writeHead(200, { ...head, "Content-Length": body.length });
      res.end(body);
    } catch {
      res.writeHead(404, shared).end("Not found");
    }
  });
}

if (import.meta.main) {
  const names = ["access", "call", "end", "review"];
  const routes = Object.fromEntries(await Promise.all(names.map(async (n) => [`/api/${n}`, (await import(`../api/${n}.js`)).POST])));
  const { live } = await import("../lib/setup.js");
  await live?.resume();
  const port = Number(process.env.PORT) || 4173;
  createPageServer(routes).listen(port, "127.0.0.1", () => console.log(`Open http://localhost:${port}`));
}
