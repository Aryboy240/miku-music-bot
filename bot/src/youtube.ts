// YouTube keeps breaking Lavalink's own YouTube player ("This video requires login", "No supported audio streams"),
// and the stream links yt-dlp prints get 403s when fetched by anything else, but yt-dlp's own downloads work.
// So Lavalink still searches and reads track details, while YouTube videos and Spotify songs are queued as links
// to this bot (/yt/<video id> or /ytq/<song>): yt-dlp downloads the audio into a short-lived cache and web.ts
// serves it to Lavalink as a normal seekable HTTP track. The next song is downloaded while the current one plays.
import { execFile } from "node:child_process";
import { mkdir, readdir } from "node:fs/promises";
import { promisify } from "node:util";
import type { LavalinkManager, Track, UnresolvedQuery } from "lavalink-client";
import { CACHE } from "./soundcloud.js";

const run = promisify(execFile);
const PROXY = process.env.PROXY_BASE_URL ?? "http://bot:8090";

type Song = { t: string; a: string; d?: number; isrc?: string | null; link?: string };
const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
const unb64 = (s: string) => JSON.parse(Buffer.from(s, "base64url").toString()) as Song;

// Queue entry for a Lavalink search result; anything that isn't YouTube/Spotify is left to Lavalink
export function viaYtDlp(t: Track): Track | UnresolvedQuery {
  const i = t.info;
  if (i.isStream) return t;
  const base = { title: i.title, author: i.author, duration: i.duration, artworkUrl: i.artworkUrl };
  if (i.sourceName === "youtube" && /^[\w-]{11}$/.test(i.identifier))
    return { ...base, uri: `${PROXY}/yt/${i.identifier}`, sourceName: "youtube" };
  if (i.sourceName === "spotify")
    return { ...base, uri: `${PROXY}/ytq/${b64({ t: i.title, a: i.author, d: i.duration, isrc: i.isrc, link: i.uri })}`, sourceName: "spotify" };
  return t;
}

// The page to link to for a proxied track
export function youtubeOriginal(uri: string) {
  if (uri.startsWith(`${PROXY}/yt/`)) return `https://www.youtube.com/watch?v=${uri.slice(PROXY.length + 4)}`;
  if (uri.startsWith(`${PROXY}/ytq/`)) return unb64(uri.slice(PROXY.length + 5)).link;
  return undefined;
}

const inFlight = new Map<string, Promise<string>>();

// Download once per video; returns the cached file (.webm opus, or .m4a when there's no opus)
export function cachedYouTube(videoId: string) {
  if (!/^[\w-]{11}$/.test(videoId)) return Promise.reject(new Error("bad video id"));
  const pending = inFlight.get(videoId);
  if (pending) return pending;
  const job = (async () => {
    const existing = (await readdir(CACHE).catch(() => [] as string[])).find((f) => f.startsWith(`yt-${videoId}.`) && !f.endsWith(".part"));
    if (existing) return `${CACHE}/${existing}`;
    await mkdir(CACHE, { recursive: true });
    const { stdout } = await run("yt-dlp", ["--no-warnings", "--ignore-config", "--js-runtimes", "node", "--no-playlist", "-q",
      "-f", "bestaudio[acodec=opus]/bestaudio[ext=m4a]/bestaudio", "-o", `${CACHE}/yt-${videoId}.%(ext)s`,
      "--print", "after_move:filepath", `https://www.youtube.com/watch?v=${videoId}`], { timeout: 180_000 })
      .catch((e: Error & { stderr?: string }) => {
        throw new Error((e.stderr?.split("\n").find((l) => l.startsWith("ERROR")) ?? e.message).slice(0, 300));
      });
    const file = stdout.trim().split("\n").pop();
    if (!file?.startsWith(CACHE)) throw new Error("yt-dlp didn't save the audio");
    return file;
  })().finally(() => inFlight.delete(videoId));
  inFlight.set(videoId, job);
  return job;
}

// Spotify song -> best YouTube Music match: ISRC first, then title + artist, preferring a close duration
const matches = new Map<string, string>();
export async function matchSong(lavalink: LavalinkManager, encoded: string) {
  const known = matches.get(encoded);
  if (known) return known;
  const s = unb64(encoded);
  const node = lavalink.nodeManager.leastUsedNodes()[0];
  if (!node) throw new Error("Lavalink isn't connected");
  const close = (t: Track) => !s.d || Math.abs(t.info.duration - s.d) <= 5000;
  const queries = [...(s.isrc ? [`"${s.isrc}"`] : []), `${s.t} ${s.a.split(",")[0]}`];
  let pick: Track | undefined;
  for (const q of queries) {
    const res = await node.search({ query: q, source: q.startsWith('"') ? "ytsearch" : "ytmsearch" }, null).catch(() => null);
    const tracks = (res?.tracks ?? []).filter((t) => t.info.sourceName === "youtube" && !t.info.isStream);
    pick = tracks.slice(0, 5).find(close) ?? (q.startsWith('"') ? undefined : tracks[0]);
    if (pick) break;
  }
  if (!pick) throw new Error(`No YouTube match for ${s.a} - ${s.t}`);
  matches.set(encoded, pick.info.identifier);
  return pick.info.identifier;
}

// The cached file behind a /yt or /ytq path
export async function youtubeFile(lavalink: LavalinkManager, kind: "yt" | "ytq", key: string) {
  return cachedYouTube(kind === "yt" ? key : await matchSong(lavalink, key));
}

// Download ahead of time so the next song starts straight away
export function warm(lavalink: LavalinkManager, uri?: string) {
  const m = uri && new RegExp(`^${PROXY}/(yt|ytq)/([\\w-]+)$`).exec(uri);
  if (m) youtubeFile(lavalink, m[1] as "yt" | "ytq", m[2]).catch(() => {});
}
