import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } from "discord.js";
import type { Player, Track, UnresolvedTrack } from "lavalink-client";
import { originalLink as soundcloudOriginal } from "./soundcloud.js";
import { youtubeOriginal } from "./youtube.js";

// Proxied tracks (see youtube.ts / soundcloud.ts) link to the YouTube, Spotify or SoundCloud page instead
const originalLink = (uri?: string | null) => (uri ? youtubeOriginal(uri) ?? soundcloudOriginal(uri) : undefined);

export const COLOR = 0x39c5bb; // Miku teal
export type Requester = { id: string; username: string };

export const fmt = (ms: number) => {
  if (!Number.isFinite(ms) || ms < 0) return "0:00";
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
};

// "1:23", "83", "1:02:03" -> ms
export const parseTime = (text: string) => {
  const parts = text.trim().split(":").map(Number);
  if (!parts.length || parts.length > 3 || parts.some((p) => !Number.isFinite(p) || p < 0)) return null;
  return parts.reduce((acc, p) => acc * 60 + p, 0) * 1000;
};

const bar = (pos: number, dur: number, size = 10) => { // own line, short enough for phones next to the artwork
  const at = dur > 0 ? Math.min(size - 1, Math.floor((pos / dur) * size)) : 0;
  return "▬".repeat(at) + "🔘" + "▬".repeat(size - at - 1);
};

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
export const trackLink = (t: Track | UnresolvedTrack, n = 60) => {
  const title = clip(t.info.title ?? "Unknown", n).replace(/[\[\]]/g, "");
  const link = originalLink(t.info.uri);
  return link ? `[${title}](${link})` : title;
};
export const lengthOf = (t: Track | UnresolvedTrack) => (t.info.isStream ? "🔴 Live" : fmt(t.info.duration ?? 0));
export const requester = (t: Track | UnresolvedTrack) => (t.requester as Requester | undefined)?.id;

export const info = (text: string) => ({ embeds: [new EmbedBuilder().setColor(COLOR).setDescription(text)] });

const LOOP_LABEL = { off: "Off", track: "Song", queue: "Queue" } as const;
const SOURCE = { youtube: "YouTube", spotify: "Spotify", soundcloud: "SoundCloud", bandcamp: "Bandcamp", twitch: "Twitch", http: "Link" } as Record<string, string>;

// Proxied tracks play as "http", so name the source from the page they came from
const sourceLabel = (t: Track) => {
  const host = (() => { try { return new URL(originalLink(t.info.uri) ?? "").hostname; } catch { return ""; } })();
  const name = Object.keys(SOURCE).find((s) => host.includes(s));
  return name ? SOURCE[name] : SOURCE[t.info.sourceName] ?? t.info.sourceName;
};

export function panel(player: Player) {
  const t = player.queue.current;
  if (!t) return info("Nothing playing.");
  const pos = player.position;
  const embed = new EmbedBuilder()
    .setColor(COLOR)
    .setAuthor({ name: player.paused ? "Paused" : "Now playing" })
    .setTitle(clip(t.info.title, 250))
    .setURL(originalLink(t.info.uri) || null)
    .setThumbnail(t.info.artworkUrl || null)
    .setDescription(
      `**${t.info.author.replace(/ - Topic$/, "")}**\n\n` + // YouTube's auto-generated "Artist - Topic" channels
        (t.info.isStream ? "🔴 Live" : `${bar(pos, t.info.duration)}\n\`${fmt(pos)} / ${fmt(t.info.duration)}\``)
    )
    .addFields(
      { name: "Requested by", value: requester(t) ? `<@${requester(t)}>` : "—", inline: true },
      { name: "Up next", value: player.queue.tracks[0] ? trackLink(player.queue.tracks[0], 40) : "—", inline: true },
      { name: "Queue", value: `${player.queue.tracks.length} songs · ${fmt(player.queue.tracks.reduce((a, x) => a + (x.info.duration ?? 0), 0))}`, inline: true }
    )
    .setFooter({ text: `Volume ${player.volume}% · Loop ${LOOP_LABEL[player.repeatMode]} · ${sourceLabel(t)}` });

  const btn = (id: string, emoji: string, style = ButtonStyle.Secondary) => new ButtonBuilder().setCustomId(`miku:${id}`).setEmoji(emoji).setStyle(style);
  const seekable = t.info.isSeekable && !t.info.isStream;
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    btn("prev", "⏮️"),
    btn("back", "⏪").setDisabled(!seekable),
    btn("pause", player.paused ? "▶️" : "⏸️", ButtonStyle.Primary),
    btn("fwd", "⏩").setDisabled(!seekable),
    btn("skip", "⏭️")
  );
  const row2 = new ActionRowBuilder<ButtonBuilder>().addComponents(
    btn("loop", player.repeatMode === "track" ? "🔂" : "🔁", player.repeatMode === "off" ? ButtonStyle.Secondary : ButtonStyle.Success),
    btn("shuffle", "🔀"),
    btn("voldown", "🔉"),
    btn("volup", "🔊"),
    btn("stop", "⏹️", ButtonStyle.Danger)
  );
  return { embeds: [embed], components: [row, row2] };
}

export function queuePage(player: Player, page: number) {
  const per = 10;
  const tracks = player.queue.tracks;
  const pages = Math.max(1, Math.ceil(tracks.length / per));
  page = Math.min(Math.max(1, page), pages);
  const lines = tracks
    .slice((page - 1) * per, page * per)
    .map((t, i) => `\`${(page - 1) * per + i + 1}.\` ${trackLink(t, 50)} · \`${lengthOf(t)}\``);
  const cur = player.queue.current;
  const total = tracks.reduce((a, x) => a + (x.info.duration ?? 0), 0);
  return {
    embeds: [
      new EmbedBuilder()
        .setColor(COLOR)
        .setTitle("Queue")
        .setDescription(
          (cur ? `**Now:** ${trackLink(cur)} · \`${lengthOf(cur)}\`\n\n` : "") + (lines.join("\n") || "Nothing queued after this.")
        )
        .setFooter({ text: `Page ${page}/${pages} · ${tracks.length} songs · ${fmt(total)} · Loop ${LOOP_LABEL[player.repeatMode]}` }),
    ],
  };
}
