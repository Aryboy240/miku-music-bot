import {
  ChatInputCommandInteraction, AutocompleteInteraction, GuildMember, MessageFlags, PermissionFlagsBits, SlashCommandBuilder,
  EmbedBuilder, type Client,
} from "discord.js";
import type { Player, RepeatMode, Track, UnresolvedQuery, UnresolvedTrack } from "lavalink-client";
import { COLOR, fmt, info, lengthOf, panel, parseTime, queuePage, trackLink, type Requester } from "./ui.js";
import { isSoundCloud, loadSoundCloud, SOUNDCLOUD_SET_LIMIT } from "./soundcloud.js";
import { viaYtDlp, warm } from "./youtube.js";
import { introTrack } from "./intro.js";

const URL_RE = /^https?:\/\//i;

export const definitions = [
  new SlashCommandBuilder().setName("play").setDescription("Play a song or playlist (YouTube, Spotify, SoundCloud link or search)")
    .addStringOption((o) => o.setName("query").setDescription("Link or search").setRequired(true).setAutocomplete(true)),
  new SlashCommandBuilder().setName("playnext").setDescription("Put a song at the front of the queue")
    .addStringOption((o) => o.setName("query").setDescription("Link or search").setRequired(true).setAutocomplete(true)),
  new SlashCommandBuilder().setName("pause").setDescription("Pause playback"),
  new SlashCommandBuilder().setName("resume").setDescription("Resume playback"),
  new SlashCommandBuilder().setName("skip").setDescription("Skip the current song")
    .addIntegerOption((o) => o.setName("to").setDescription("Skip to this queue position").setMinValue(1)),
  new SlashCommandBuilder().setName("previous").setDescription("Play the previous song again"),
  new SlashCommandBuilder().setName("stop").setDescription("Stop, clear the queue and leave"),
  new SlashCommandBuilder().setName("nowplaying").setDescription("Show the current song"),
  new SlashCommandBuilder().setName("queue").setDescription("Show the queue")
    .addIntegerOption((o) => o.setName("page").setDescription("Page").setMinValue(1)),
  new SlashCommandBuilder().setName("volume").setDescription("Set the volume")
    .addIntegerOption((o) => o.setName("level").setDescription("0-150").setMinValue(0).setMaxValue(150).setRequired(true)),
  new SlashCommandBuilder().setName("seek").setDescription("Jump to a time in the song")
    .addStringOption((o) => o.setName("time").setDescription("e.g. 1:23").setRequired(true)),
  new SlashCommandBuilder().setName("shuffle").setDescription("Shuffle the queue"),
  new SlashCommandBuilder().setName("loop").setDescription("Loop the song or the queue")
    .addStringOption((o) => o.setName("mode").setDescription("Loop mode").setRequired(true)
      .addChoices({ name: "Off", value: "off" }, { name: "Song", value: "track" }, { name: "Queue", value: "queue" })),
  new SlashCommandBuilder().setName("remove").setDescription("Remove a song from the queue")
    .addIntegerOption((o) => o.setName("position").setDescription("Queue position").setMinValue(1).setRequired(true)),
  new SlashCommandBuilder().setName("move").setDescription("Move a song in the queue")
    .addIntegerOption((o) => o.setName("from").setDescription("Current position").setMinValue(1).setRequired(true))
    .addIntegerOption((o) => o.setName("to").setDescription("New position").setMinValue(1).setRequired(true)),
  new SlashCommandBuilder().setName("clear").setDescription("Clear the queue (keeps the current song)"),
  new SlashCommandBuilder().setName("filter").setDescription("Audio effects")
    .addStringOption((o) => o.setName("effect").setDescription("Effect").setRequired(true).addChoices(
      { name: "Off", value: "off" }, { name: "Bass boost", value: "bass" }, { name: "Nightcore", value: "nightcore" },
      { name: "Vaporwave", value: "vaporwave" }, { name: "8D", value: "8d" }, { name: "Karaoke", value: "karaoke" })),
  new SlashCommandBuilder().setName("lyrics").setDescription("Lyrics for the current song (or a search)")
    .addStringOption((o) => o.setName("song").setDescription("Artist and title, if not the current song")),
  new SlashCommandBuilder().setName("leave").setDescription("Leave the voice channel"),].map((c) => c.setDMPermission(false).toJSON());

const ephemeral = (text: string) => ({ ...info(text), flags: MessageFlags.Ephemeral } as const);

// Controls need the user in the bot's voice channel (or Manage Server, to sort out a stuck bot)
export function controlCheck(member: GuildMember, player: Player | undefined): string | null {
  if (!player) return "Nothing is playing.";
  if (member.permissions.has(PermissionFlagsBits.ManageGuild)) return null;
  if (member.voice.channelId !== player.voiceChannelId) return "Join my voice channel first.";
  return null;
}

export async function autocomplete(client: Client, i: AutocompleteInteraction) {
  const q = i.options.getFocused().trim();
  if (q.length < 2 || URL_RE.test(q)) return i.respond(q ? [{ name: q.slice(0, 100), value: q.slice(0, 100) }] : []);
  const node = client.lavalink.nodeManager.leastUsedNodes()[0];
  if (!node) return i.respond([]);
  const res = await Promise.race([
    node.search({ query: q, source: "ytmsearch" }, i.user),
    new Promise<null>((r) => setTimeout(() => r(null), 2200)),
  ]).catch(() => null);
  const choices = (res?.tracks ?? []).slice(0, 10).map((t) => ({
    name: `${t.info.title} — ${t.info.author} (${lengthOf(t)})`.slice(0, 100),
    value: (t.info.uri ?? t.info.title).slice(0, 100),
  }));
  return i.respond(choices.length ? choices : [{ name: q.slice(0, 100), value: q.slice(0, 100) }]).catch(() => {});
}

async function play(client: Client, i: ChatInputCommandInteraction, next: boolean) {
  const member = i.member as GuildMember;
  const vc = member.voice.channel;
  if (!vc) return i.reply(ephemeral("Join a voice channel first."));
  const me = i.guild!.members.me!;
  if (!vc.permissionsFor(me).has([PermissionFlagsBits.Connect, PermissionFlagsBits.Speak]))
    return i.reply(ephemeral(`I can't join or speak in ${vc}.`));

  let player = client.lavalink.getPlayer(i.guildId!);
  if (player?.voiceChannelId && player.voiceChannelId !== vc.id && player.queue.current)
    return i.reply(ephemeral(`I'm already playing in <#${player.voiceChannelId}>.`));
  await i.deferReply();

  const query = i.options.getString("query", true).trim();
  player ??= client.lavalink.createPlayer({
    guildId: i.guildId!, voiceChannelId: vc.id, textChannelId: i.channelId, selfDeaf: true, volume: 80,
  });
  if (player.voiceChannelId !== vc.id) player.options.voiceChannelId = player.voiceChannelId = vc.id;
  player.textChannelId = i.channelId;

  const requester: Requester = { id: i.user.id, username: i.user.username };
  // SoundCloud links are read by the bot (see soundcloud.ts); everything else (YouTube, Spotify, searches…) goes to Lavalink
  const own = isSoundCloud(query) ? loadSoundCloud(query) : null;
  const res = own
    ? await own
        .then((r) => ({ loadType: r.name ? ("playlist" as const) : ("track" as const), exception: null, playlist: r.name ? { name: r.name } : null, tracks: r.tracks.map((t) => client.lavalink.utils.buildUnresolvedTrack(t, requester)) }))
        .catch((e: Error) => {
          console.error(`Loading ${query} failed:`, e.message);
          return { loadType: "error" as const, exception: { message: `Couldn't load that link. ${e.message.split("\n")[0].slice(0, 150)}` }, playlist: null, tracks: [] };
        })
    : await player.search(URL_RE.test(query) ? { query } : { query, source: "ytmsearch" }, requester);
  if (res.loadType === "error" || res.loadType === "empty" || !res.tracks.length) {
    if (!player.queue.current) await player.destroy();
    if (own && res.exception?.message) return i.editReply(info(res.exception.message));
    const why = res.exception?.message ? `\n-# ${res.exception.message.slice(0, 200)}` : "";
    return i.editReply(info(`Couldn't find anything for **${query.slice(0, 100)}**.${why}`));
  }
  const joining = !player.connected;
  if (joining) await player.connect();

  // YouTube/Spotify results are played through yt-dlp (see youtube.ts)
  const queued = (t: Track | UnresolvedTrack) => {
    if (!client.lavalink.utils.isTrack(t)) return t;
    const q = viaYtDlp(t);
    return q === t ? t : client.lavalink.utils.buildUnresolvedTrack(q as UnresolvedQuery, requester);
  };
  const tracks = (res.loadType === "playlist" ? res.tracks : [res.tracks[0]]).map(queued);
  const startsNow = !player.queue.current;
  await player.queue.add(tracks, next ? 0 : undefined);
  // Join sound first (see intro.ts); the first song downloads while it plays
  const intro = joining && startsNow ? await introTrack(player) : null;
  if (intro) await player.queue.add(intro, 0);
  if (!player.playing && !player.paused) await player.play();
  warm(client.lavalink, player.queue.tracks[0]?.info.uri); // download the next song now, not when it's due

  const embed = new EmbedBuilder().setColor(COLOR);
  if (res.loadType === "playlist") {
    const dur = tracks.reduce((a, t) => a + (t.info.duration ?? 0), 0);
    // Lavalink stops at 1000 songs (playlistLoadLimit), SoundCloud sets at 100 (soundcloud.ts); it doesn't say how many it skipped
    const limit = own ? SOUNDCLOUD_SET_LIMIT : 1000;
    const capped = tracks.length >= limit ? `\n-# That's the most Miku loads from one playlist, so only the first ${limit.toLocaleString("en-GB")} songs were added.` : "";
    embed.setDescription(`Added **${tracks.length.toLocaleString("en-GB")}** songs from **${res.playlist?.name ?? "playlist"}** · \`${fmt(dur)}\`${capped}`);
  } else {
    const t = tracks[0];
    const where = startsNow ? "Playing" : next ? "Playing next" : `Queued at #${player.queue.tracks.length}`;
    embed.setDescription(`${where}: ${trackLink(t)} · \`${lengthOf(t)}\``).setThumbnail(t.info.artworkUrl ?? null);
  }
  return i.editReply({ embeds: [embed] });
}

async function lyrics(client: Client, i: ChatInputCommandInteraction) {
  const custom = i.options.getString("song");
  const cur = client.lavalink.getPlayer(i.guildId!)?.queue.current;
  if (!custom && !cur) return i.reply(ephemeral("Nothing is playing. Try `/lyrics song:<artist title>`."));
  await i.deferReply();
  // YouTube titles carry noise like "(Official Video)" and "Artist - Title"
  const clean = (s: string) => s.replace(/\((?:official|lyric|audio|video|visuali[sz]er|hd|4k|mv)[^)]*\)|\[[^\]]*\]|\bofficial (?:music )?video\b/gi, "").replace(/\s+/g, " ").trim();
  let artist = cur ? clean(cur.info.author.replace(/\s*-\s*Topic$|VEVO$/i, "")) : "";
  let title = cur ? clean(cur.info.title) : "";
  if (cur && title.includes(" - ")) [artist, title] = title.split(" - ", 2).map((s) => s.trim());
  const headers = { "User-Agent": "Miku Discord bot (self-hosted)" };
  let hit: { trackName: string; artistName: string; plainLyrics: string | null; instrumental: boolean } | undefined;
  try {
    if (!custom) {
      const params = new URLSearchParams({ artist_name: artist, track_name: title });
      if (cur && !cur.info.isStream) params.set("duration", String(Math.round(cur.info.duration / 1000)));
      const r = await fetch(`https://lrclib.net/api/get?${params}`, { headers });
      if (r.ok) hit = await r.json();
    }
    if (!hit?.plainLyrics) {
      const r = await fetch(`https://lrclib.net/api/search?q=${encodeURIComponent(custom ?? `${artist} ${title}`)}`, { headers });
      const list = r.ok ? ((await r.json()) as (typeof hit)[]) : [];
      hit = list.find((x) => x?.plainLyrics) ?? hit;
    }
  } catch { /* fall through to not found */ }
  if (!hit?.plainLyrics) return i.editReply(info(hit?.instrumental ? "That one's instrumental." : `No lyrics found for **${custom ?? `${artist} - ${title}`}**.`));
  let text = hit.plainLyrics;
  if (text.length > 4000) text = text.slice(0, 3990) + "\n…";
  return i.editReply({ embeds: [new EmbedBuilder().setColor(COLOR).setTitle(`${hit.trackName} — ${hit.artistName}`.slice(0, 256)).setDescription(text).setFooter({ text: "Lyrics from lrclib.net" })] });
}

export async function run(client: Client, i: ChatInputCommandInteraction) {
  if (i.commandName === "play") return play(client, i, false);
  if (i.commandName === "playnext") return play(client, i, true);
  if (i.commandName === "lyrics") return lyrics(client, i);

  const player = client.lavalink.getPlayer(i.guildId!);
  if (i.commandName === "nowplaying") return i.reply(player?.queue.current ? panel(player) : ephemeral("Nothing is playing."));
  if (i.commandName === "queue") return i.reply(player ? queuePage(player, i.options.getInteger("page") ?? 1) : ephemeral("The queue is empty."));

  const denied = controlCheck(i.member as GuildMember, player);
  if (denied || !player) return i.reply(ephemeral(denied ?? "Nothing is playing."));
  const q = player.queue;

  switch (i.commandName) {
    case "pause":
      if (player.paused) return i.reply(ephemeral("Already paused."));
      await player.pause();
      return i.reply(info("⏸️ Paused."));
    case "resume":
      if (!player.paused) return i.reply(ephemeral("Not paused."));
      await player.resume();
      return i.reply(info("▶️ Resumed."));
    case "skip": {
      const to = i.options.getInteger("to");
      const skipped = q.current;
      if (to && to > q.tracks.length) return i.reply(ephemeral(`The queue only has ${q.tracks.length} songs.`));
      if (!q.tracks.length && player.repeatMode !== "queue") {
        await player.stopPlaying(true, false);
        return i.reply(info(`⏭️ Skipped ${skipped ? trackLink(skipped) : ""}. That was the last song.`));
      }
      await player.skip(to ?? 0, false);
      return i.reply(info(`⏭️ Skipped ${skipped ? trackLink(skipped) : ""}${to ? ` to #${to}` : ""}.`));
    }
    case "previous": {
      const prev = q.previous[0];
      if (!prev) return i.reply(ephemeral("There's no previous song."));
      await q.remove(0).catch(() => {});
      await player.play({ clientTrack: prev });
      return i.reply(info(`⏮️ Playing ${trackLink(prev)} again.`));
    }
    case "stop":
    case "leave":
      await player.destroy("stopped by user");
      return i.reply(info("⏹️ Stopped and left the channel."));
    case "volume": {
      const v = i.options.getInteger("level", true);
      await player.setVolume(v);
      return i.reply(info(`🔊 Volume set to **${v}%**.`));
    }
    case "seek": {
      const ms = parseTime(i.options.getString("time", true));
      if (ms === null) return i.reply(ephemeral("Use a time like `1:23` or `83`."));
      if (!q.current?.info.isSeekable) return i.reply(ephemeral("This song can't be seeked."));
      if (ms > q.current.info.duration) return i.reply(ephemeral(`The song is only ${fmt(q.current.info.duration)} long.`));
      await player.seek(ms);
      return i.reply(info(`⏩ Jumped to \`${fmt(ms)}\`.`));
    }
    case "shuffle":
      if (q.tracks.length < 2) return i.reply(ephemeral("Not enough songs in the queue to shuffle."));
      await q.shuffle();
      return i.reply(info(`🔀 Shuffled ${q.tracks.length} songs.`));
    case "loop": {
      const mode = i.options.getString("mode", true) as RepeatMode;
      await player.setRepeatMode(mode);
      return i.reply(info(mode === "off" ? "Loop off." : mode === "track" ? "🔂 Looping this song." : "🔁 Looping the queue."));
    }
    case "remove": {
      const pos = i.options.getInteger("position", true);
      if (pos > q.tracks.length) return i.reply(ephemeral(`The queue only has ${q.tracks.length} songs.`));
      const [t] = q.tracks.slice(pos - 1, pos);
      await q.splice(pos - 1, 1);
      return i.reply(info(`Removed ${trackLink(t)}.`));
    }
    case "move": {
      const from = i.options.getInteger("from", true), to = i.options.getInteger("to", true);
      if (from > q.tracks.length || to > q.tracks.length) return i.reply(ephemeral(`The queue only has ${q.tracks.length} songs.`));
      const moved = (await q.splice(from - 1, 1)) as Track;
      await q.add(moved, to - 1);
      return i.reply(info(`Moved ${trackLink(moved)} to #${to}.`));
    }
    case "clear": {
      const n = q.tracks.length;
      await q.splice(0, n);
      return i.reply(info(`🧹 Cleared ${n} songs from the queue.`));
    }
    case "filter": {
      const fx = i.options.getString("effect", true);
      const f = player.filterManager;
      await f.resetFilters();
      if (fx === "bass") await f.setEQ([{ band: 0, gain: 0.3 }, { band: 1, gain: 0.25 }, { band: 2, gain: 0.2 }, { band: 3, gain: 0.1 }]);
      else if (fx === "nightcore") await f.toggleNightcore();
      else if (fx === "vaporwave") await f.toggleVaporwave();
      else if (fx === "8d") await f.toggleRotation(0.2);
      else if (fx === "karaoke") await f.toggleKaraoke();
      const names: Record<string, string> = { off: "Effects off.", bass: "Bass boost on.", nightcore: "Nightcore on.", vaporwave: "Vaporwave on.", "8d": "8D on.", karaoke: "Karaoke on." };
      return i.reply(info(`🎛️ ${names[fx]}`));
    }
  }
}
