import { Client, Events, GatewayIntentBits, GuildMember, MessageFlags, type Guild, type Message, type SendableChannels } from "discord.js";
import { LavalinkManager, type Player } from "lavalink-client";
import { autocomplete, controlCheck, definitions, run } from "./commands.js";
import { info, panel, trackLink } from "./ui.js";
import { startWeb } from "./web.js";
import { pruneCache } from "./soundcloud.js";
import { warm } from "./youtube.js";
import { isIntro } from "./intro.js";

declare module "discord.js" {
  interface Client { lavalink: LavalinkManager }
}

const env = (k: string) => process.env[k] || (console.error(`Missing ${k} in .env`), process.exit(1));
const IDLE_LEAVE_MS = 3 * 60_000; // leave this long after the queue ends or the channel empties
const PANEL_REFRESH_MS = 15_000;
const SEEK_STEP_MS = 10_000; // ⏪ / ⏩ buttons

const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates] });

client.lavalink = new LavalinkManager({
  nodes: [{ id: "main", host: env("LAVALINK_HOST"), port: Number(process.env.LAVALINK_PORT ?? 2333), authorization: env("LAVALINK_PASSWORD"), retryAmount: Infinity, retryDelay: 10_000,
    requestSignalTimeoutMS: 180_000 }], // 1000-song Spotify playlists take ~90s to load, and first plays wait for yt-dlp
  sendToShard: (guildId, payload) => client.guilds.cache.get(guildId)?.shard?.send(payload),
  autoSkip: true,
  client: { id: "0", username: "Miku" },
  playerOptions: {
    defaultSearchPlatform: "ytmsearch",
    onDisconnect: { autoReconnect: false, destroyPlayer: true }, // kicked from the call = stop, don't rejoin
    onEmptyQueue: { destroyAfterMs: IDLE_LEAVE_MS },
    useUnresolvedData: true,
  },
  queueOptions: { maxPreviousTracks: 25 },
});
client.on(Events.Raw, (d) => client.lavalink.sendRawData(d));

// One live "Now playing" panel per server, refreshed for the progress bar
const panels = new Map<string, { message: Message; timer: NodeJS.Timeout }>();
const textChannel = (p: Player) => (p.textChannelId ? (client.channels.cache.get(p.textChannelId) as SendableChannels | undefined) : undefined);

async function dropPanel(guildId: string, finalText?: string) {
  const old = panels.get(guildId);
  if (!old) return;
  clearInterval(old.timer);
  panels.delete(guildId);
  await (finalText ? old.message.edit({ ...info(finalText), components: [] }) : old.message.delete()).catch(() => {});
}
const refreshPanel = (p: Player) => {
  const entry = panels.get(p.guildId);
  if (entry && p.queue.current) entry.message.edit(panel(p)).catch(() => {});
};

client.lavalink.on("trackStart", async (player, track) => {
  warm(client.lavalink, player.queue.tracks[0]?.info.uri);
  // The join sound gets no panel and isn't a "previous" song to go back to
  if (isIntro(track)) return;
  const introAt = player.queue.previous.findIndex((t) => isIntro(t));
  if (introAt >= 0) player.queue.previous.splice(introAt, 1);
  await dropPanel(player.guildId);
  const channel = textChannel(player);
  if (!channel || !track) return;
  const message = await channel.send(panel(player)).catch(() => null);
  if (!message) return;
  const timer = setInterval(() => { if (!player.paused) refreshPanel(player); }, PANEL_REFRESH_MS);
  panels.set(player.guildId, { message, timer });
});
client.lavalink.on("trackError", (player, track, payload) => {
  textChannel(player)?.send(info(`⚠️ Couldn't play ${track ? trackLink(track) : "that song"}, skipping.\n-# ${(payload.exception?.message ?? "unknown error").split("\n")[0].slice(0, 200)}`)).catch(() => {});
  console.warn(`Track error (${track?.info.uri}):`, payload.exception?.message?.slice(0, 500));
});
client.lavalink.on("trackStuck", (player, track) => {
  textChannel(player)?.send(info(`⚠️ ${track ? trackLink(track) : "The song"} got stuck, skipping.`)).catch(() => {});
});
client.lavalink.on("queueEnd", async (player) => {
  await dropPanel(player.guildId, "✅ Queue finished. Add more with `/play`.");
});
client.lavalink.on("playerDestroy", async (player) => {
  await dropPanel(player.guildId, "👋 Left the voice channel.");
});

client.lavalink.nodeManager
  .on("connect", (node) => console.log(`Lavalink node "${node.id}" connected`))
  .on("disconnect", (node, reason) => console.warn(`Lavalink node "${node.id}" disconnected:`, reason))
  .on("error", (node, error) => console.error(`Lavalink node "${node.id}" error:`, error?.message ?? error));

// Leave when everyone else has left the voice channel
const emptyTimers = new Map<string, NodeJS.Timeout>();
client.on(Events.VoiceStateUpdate, (_oldState, newState) => {
  const player = client.lavalink.getPlayer(newState.guild.id);
  if (!player?.voiceChannelId) return;
  const channel = newState.guild.channels.cache.get(player.voiceChannelId);
  if (!channel?.isVoiceBased()) return;
  const humans = channel.members.filter((m) => !m.user.bot).size;
  const pending = emptyTimers.get(newState.guild.id);
  if (humans > 0) {
    if (pending) clearTimeout(pending), emptyTimers.delete(newState.guild.id);
    return;
  }
  if (pending) return;
  emptyTimers.set(newState.guild.id, setTimeout(async () => {
    emptyTimers.delete(newState.guild.id);
    const p = client.lavalink.getPlayer(newState.guild.id);
    const ch = p?.voiceChannelId ? newState.guild.channels.cache.get(p.voiceChannelId) : undefined;
    if (p && ch?.isVoiceBased() && ch.members.filter((m) => !m.user.bot).size === 0) await p.destroy("channel empty");
  }, IDLE_LEAVE_MS));
});

// Register the slash commands per server, so changes show up instantly
const register = (g: Guild) => g.commands.set(definitions).then(() => console.log(`Commands registered in ${g.name}`)).catch((e) => console.error(`Command registration failed in ${g.name}:`, e.message));

client.once(Events.ClientReady, async (c) => {
  console.log(`Logged in as ${c.user.tag} in ${c.guilds.cache.size} server(s)`);
  await client.lavalink.init({ id: c.user.id, username: c.user.username });
  await Promise.all(c.guilds.cache.map(register));
  c.user.setActivity("/play", { type: 2 /* Listening */ });
});
client.on(Events.GuildCreate, register);

client.on(Events.InteractionCreate, async (i) => {
  try {
    if (!i.inGuild()) return;
    if (i.isAutocomplete()) return await autocomplete(client, i);
    if (i.isChatInputCommand()) return await run(client, i);
    if (!i.isButton() || !i.customId.startsWith("miku:")) return;

    const player = client.lavalink.getPlayer(i.guildId);
    const action = i.customId.slice(5);
    const denied = controlCheck(i.member as GuildMember, player);
    if (denied || !player) return await i.reply({ ...info(denied ?? "Nothing is playing."), flags: MessageFlags.Ephemeral });

    switch (action) {
      case "pause": await (player.paused ? player.resume() : player.pause()); break;
      case "skip":
        if (!player.queue.tracks.length && player.repeatMode !== "queue") await player.stopPlaying(true, false);
        else await player.skip(0, false);
        return await i.deferUpdate();
      case "prev": {
        const prev = player.queue.previous[0];
        if (!prev) return await i.reply({ ...info("There's no previous song."), flags: MessageFlags.Ephemeral });
        await player.queue.remove(0).catch(() => {});
        await player.play({ clientTrack: prev });
        return await i.deferUpdate();
      }
      case "back":
      case "fwd": {
        const t = player.queue.current;
        if (!t?.info.isSeekable || t.info.isStream) return await i.reply({ ...info("This song can't be skipped through."), flags: MessageFlags.Ephemeral });
        const to = Math.max(0, Math.min(t.info.duration - 1000, player.position + (action === "fwd" ? SEEK_STEP_MS : -SEEK_STEP_MS)));
        await player.seek(to);
        break;
      }
      case "loop": await player.setRepeatMode(player.repeatMode === "off" ? "queue" : player.repeatMode === "queue" ? "track" : "off"); break;
      case "shuffle": await player.queue.shuffle(); break;
      case "volup": await player.setVolume(Math.min(150, player.volume + 10)); break;
      case "voldown": await player.setVolume(Math.max(0, player.volume - 10)); break;
      case "stop": await player.destroy("stopped by user"); return await i.deferUpdate().catch(() => {});
    }
    await i.update(panel(player));
  } catch (e) {
    console.error("Interaction failed:", e);
    if (i.isRepliable()) {
      const msg = { ...info("Something went wrong with that. Try again in a moment."), flags: MessageFlags.Ephemeral } as const;
      await (i.deferred || i.replied ? i.followUp(msg) : i.reply(msg)).catch(() => {});
    }
  }
});

startWeb(client.lavalink, 8090);
setInterval(() => pruneCache().catch(() => {}), 30 * 60_000);

process.on("unhandledRejection", (e) => console.error("Unhandled rejection:", e));
client.login(env("DISCORD_TOKEN"));
