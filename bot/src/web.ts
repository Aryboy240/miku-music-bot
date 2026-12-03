// Small HTTP server Lavalink plays from (compose network only, not published): cached YouTube and SoundCloud audio
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import type { LavalinkManager } from "lavalink-client";
import { cachedFile } from "./soundcloud.js";
import { youtubeFile } from "./youtube.js";
import { introFile } from "./intro.js";

const MIME: Record<string, string> = { webm: "audio/webm", m4a: "audio/mp4", mp4: "audio/mp4", mp3: "audio/mpeg", opus: "audio/ogg", ogg: "audio/ogg", wav: "audio/wav", flac: "audio/flac" };

// Serve a file with Range support, so Lavalink can seek
async function serveFile(req: IncomingMessage, res: ServerResponse, file: string) {
  const { size } = await stat(file);
  const range = /bytes=(\d*)-(\d*)/.exec(req.headers.range ?? "");
  let start = 0, end = size - 1;
  if (range) {
    start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
    end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    if (start >= size) return res.writeHead(416, { "Content-Range": `bytes */${size}` }).end();
  }
  res.writeHead(range ? 206 : 200, {
    "Content-Type": MIME[file.split(".").pop()!] ?? "application/octet-stream", "Accept-Ranges": "bytes", "Content-Length": end - start + 1,
    ...(range ? { "Content-Range": `bytes ${start}-${end}/${size}` } : {}),
  });
  if (req.method === "HEAD") return res.end();
  createReadStream(file, { start, end }).pipe(res);
}

export function startWeb(lavalink: LavalinkManager, port = 8090) {
  createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    try {
      const yt = /^\/(yt|ytq)\/([\w-]+)$/.exec(url.pathname);
      if (yt) return await serveFile(req, res, await youtubeFile(lavalink, yt[1] as "yt" | "ytq", yt[2]));
      if (url.pathname.startsWith("/sc/")) return await serveFile(req, res, await cachedFile(decodeURIComponent(url.pathname.slice(4))));
      if (url.pathname === "/intro") {
        const file = await introFile();
        return file ? await serveFile(req, res, file) : res.writeHead(404).end();
      }
      if (url.pathname === "/health") return res.writeHead(200).end("ok");
      res.writeHead(404).end();
    } catch (e) {
      const msg = (e as Error).message;
      console.error(`Web ${url.pathname.slice(0, 60)} failed:`, msg);
      if (res.headersSent) return res.destroy();
      res.writeHead(502).end(msg);
    }
  }).listen(port, () => console.log(`Web server on :${port}`));
}
