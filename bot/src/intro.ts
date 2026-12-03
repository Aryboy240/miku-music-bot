// A short sound played when Miku joins a voice channel, before the first song (like Nitro join sounds).
// Drop the clip in ./sounds as intro.mp3 (or .ogg/.wav/.m4a/.webm); without one Miku just starts the song.
import { readdir } from "node:fs/promises";
import type { Player, Track } from "lavalink-client";

const DIR = process.env.SOUNDS_DIR ?? "/app/sounds";
const PROXY = process.env.PROXY_BASE_URL ?? "http://bot:8090";
export const INTRO_URI = `${PROXY}/intro`;

export async function introFile() {
  const f = (await readdir(DIR).catch(() => [] as string[])).find((n) => /^intro\.(mp3|ogg|opus|wav|m4a|webm|flac)$/i.test(n));
  return f ? `${DIR}/${f}` : null;
}

export const isIntro = (t?: { info: { uri?: string | null } } | null) => t?.info.uri === INTRO_URI;

// The intro as a playable track, or null if there's no clip
export async function introTrack(player: Player): Promise<Track | null> {
  if (!(await introFile())) return null;
  const res = await player.search({ query: INTRO_URI }, { id: "intro", username: "Miku" }).catch(() => null);
  const t = res?.tracks[0] as Track | undefined;
  if (!t) return null;
  t.info.title = "Miku dayo~";
  t.info.author = "Miku";
  return t;
}
