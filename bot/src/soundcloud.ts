// SoundCloud moved to HLS AAC streams that Lavalink's built-in source can't decode yet (lavaplayer #204), so
// yt-dlp reads the track, ffmpeg remuxes it to a seekable m4a in a small cache, and Lavalink plays that over HTTP
// from this bot (see web.ts). Track details come from yt-dlp and are shown instead of the cache file's.
import { execFile, spawn } from "node:child_process";
import { mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import type { UnresolvedQuery } from "lavalink-client";

const run = promisify(execFile);
export const CACHE = process.env.MEDIA_CACHE ?? "/tmp/miku-cache"; // shared with youtube.ts
const CACHE_HOURS = 6;
// How Lavalink reaches this bot over the compose network
const PROXY_BASE = `${process.env.PROXY_BASE_URL ?? "http://bot:8090"}/sc/`;

const SC_RE = /^https?:\/\/(?:www\.|m\.)?(?:soundcloud\.com|on\.soundcloud\.com)\//i;
export const isSoundCloud = (url: string) => SC_RE.test(url);

type Info = { title?: string; uploader?: string; duration?: number; thumbnail?: string; webpage_url?: string; url?: string; entries?: Info[]; _type?: string };

const ytdlp = async (args: string[]) => (await run("yt-dlp", ["--no-warnings", "--ignore-config", ...args], { maxBuffer: 64 * 1024 * 1024, timeout: 120_000 })).stdout;

const toQuery = (e: Info): UnresolvedQuery | null => {
  const link = e.webpage_url ?? e.url;
  if (!link || !isSoundCloud(link)) return null;
  return {
    title: e.title ?? link.split("/").pop()!.replace(/-/g, " "),
    author: e.uploader ?? "SoundCloud",
    duration: e.duration ? Math.round(e.duration * 1000) : undefined,
    artworkUrl: e.thumbnail ?? null,
    uri: PROXY_BASE + encodeURIComponent(link),
    sourceName: "soundcloud",
  };
};

// A track or a set/likes/profile link -> tracks to queue
export const SOUNDCLOUD_SET_LIMIT = 100; // yt-dlp reads each track's details, so big sets load slowly
export async function loadSoundCloud(url: string, maxTracks = SOUNDCLOUD_SET_LIMIT) {
  const d = JSON.parse(await ytdlp(["-J", "--playlist-end", String(maxTracks), url])) as Info;
  if (d.entries) return { name: d.title ?? "SoundCloud set", tracks: d.entries.map(toQuery).filter((t): t is UnresolvedQuery => !!t) };
  const t = toQuery(d);
  return { name: null, tracks: t ? [t] : [] };
}

// The SoundCloud page behind a proxied track, for links in the panel
export const originalLink = (uri?: string | null) =>
  uri?.startsWith(PROXY_BASE) ? decodeURIComponent(uri.slice(PROXY_BASE.length)) : uri ?? undefined;

const inFlight = new Map<string, Promise<string>>();

// Download + remux once per track; returns the cached m4a path
export function cachedFile(link: string) {
  if (!isSoundCloud(link)) return Promise.reject(new Error("not a SoundCloud link"));
  const file = `${CACHE}/${createHash("sha1").update(link).digest("hex")}.m4a`;
  const pending = inFlight.get(file);
  if (pending) return pending;
  const job = (async () => {
    if (await stat(file).then((s) => s.size > 0, () => false)) return file;
    await mkdir(CACHE, { recursive: true });
    const stream = (await ytdlp(["-f", "bestaudio", "-g", "--no-playlist", link])).trim().split("\n")[0];
    const tmp = `${file}.part`;
    await new Promise<void>((resolve, reject) => {
      const ff = spawn("ffmpeg", ["-loglevel", "error", "-y", "-i", stream, "-vn", "-c:a", "copy", "-movflags", "+faststart", "-f", "mp4", tmp]);
      let err = "";
      ff.stderr.on("data", (c) => (err += c));
      ff.on("error", reject);
      ff.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exited ${code}: ${err.slice(0, 300)}`))));
    });
    await rename(tmp, file);
    return file;
  })().finally(() => inFlight.delete(file));
  inFlight.set(file, job);
  return job;
}

export async function pruneCache() {
  const files = await readdir(CACHE).catch(() => [] as string[]);
  for (const f of files) {
    const p = `${CACHE}/${f}`;
    const s = await stat(p).catch(() => null);
    if (s && Date.now() - s.mtimeMs > CACHE_HOURS * 3600_000) await rm(p, { force: true });
  }
}
