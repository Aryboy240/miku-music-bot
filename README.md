# Miku: a self-hosted Discord music bot

A Rythm-style music bot for Discord that you run on your own server with Docker. Paste a YouTube, Spotify or SoundCloud link (or just type a song name) and Miku plays it in your voice channel. A live **Now playing** panel with buttons lets you control it.

Built with TypeScript, [discord.js](https://discord.js.org) and [Lavalink](https://lavalink.dev).

<p align="center"><img src="screenshots/now-playing.png" width="480" alt="Now playing panel"></p>

## Features

- **Play from anywhere**:
  - YouTube videos and playlists;
  - Spotify songs, albums, playlists and artists (Spotify songs are matched to YouTube Music, since Spotify audio can't be streamed);
  - SoundCloud tracks and sets;
  - plain searches, with suggestions as you type.
- **Now playing panel**:
  - progress bar that updates live;
  - buttons: ⏮ previous · ⏪ −10s · ⏯ pause · ⏩ +10s · ⏭ skip · 🔁 loop · 🔀 shuffle · 🔉🔊 volume · ⏹ stop.
- **Full queue control**: `/queue`, `/skip`, `/remove`, `/move`, `/shuffle`, `/loop`, `/clear`, `/playnext`.
- **Extras**:
  - `/seek` to an exact time;
  - `/volume`;
  - `/filter` effects (bass boost, nightcore, vaporwave, 8D, karaoke);
  - `/lyrics` from [LRCLIB](https://lrclib.net).
- **Join sound**: plays a short clip when Miku joins a call, like Nitro join sounds, then starts the song (see [Join sound](#join-sound)).
- **Tidy behaviour**:
  - only people in the bot's voice channel can control it (or anyone with *Manage Server*);
  - leaves 3 minutes after the queue ends or the channel empties;
  - stays gone if it's kicked from the call.
- **No API keys** apart from your Discord bot token.

<p align="center">
  <img src="screenshots/playlist.png" width="420" alt="Adding a Spotify playlist">
  <img src="screenshots/queue.png" width="420" alt="Queue">
</p>

## How it works

```
Discord ──/play──▶ bot (discord.js)
                    │  search & track details ─────────▶ Lavalink + plugins
                    │                                       ├─ youtube-source: YouTube / YouTube Music search
                    │                                       └─ LavaSrc: Spotify links, via spotify-tokener
                    │
                    └─ audio: yt-dlp downloads the song ─▶ cache ─▶ bot's HTTP server ─▶ Lavalink ─▶ voice channel
```

Three containers:

| Service | What it does |
|---|---|
| `bot` | The Discord bot: slash commands, queue, panel. Also downloads songs with **yt-dlp** and serves them to Lavalink over HTTP. |
| `lavalink` | [Lavalink 4](https://github.com/lavalink-devs/Lavalink) with [youtube-source](https://github.com/lavalink-devs/youtube-source) and [LavaSrc](https://github.com/topi314/LavaSrc). It searches, reads track details and streams audio to Discord. |
| `spotify-tokener` | [spotify-tokener](https://github.com/topi314/spotify-tokener) supplies Spotify web-player tokens, so Spotify playlists, albums and artists load without a Spotify developer app. |

### Why yt-dlp?

YouTube regularly breaks Lavalink's built-in YouTube playback ("This video requires login"), and SoundCloud's newer stream format isn't supported by Lavalink yet. [yt-dlp](https://github.com/yt-dlp/yt-dlp) keeps up with both. So Lavalink is used for search and track details, while the bot:

1. downloads each song's audio with yt-dlp into a 6-hour cache;
2. serves it to Lavalink as an ordinary seekable HTTP track.

The next song in the queue is downloaded while the current one plays, so songs run back to back. Only the first song after `/play` waits a few seconds. yt-dlp updates itself every time the bot starts.

## Setup

**Requirements:** Docker with Compose, and about 1.5 GB of RAM (most of it for Lavalink).

1. **Create the Discord bot**
   1. Go to the [Discord Developer Portal](https://discord.com/developers/applications) and click **New Application**.
   2. **Bot** → **Reset Token** and copy the token.
   3. Optional, to keep it private: **Installation** → set *Install Link* to **None**, then **Bot** → turn off **Public Bot**.
2. **Invite it to your server** with this link, putting your *Application ID* (from **General Information**) in place of `YOUR_APP_ID`:
   ```
   https://discord.com/oauth2/authorize?client_id=YOUR_APP_ID&scope=bot+applications.commands&permissions=3230720
   ```
   This gives it View Channels, Send Messages, Embed Links, Read Message History, Connect and Speak.
3. **Configure and start**
   ```bash
   git clone https://github.com/Aryboy240/miku-music-bot.git
   cd miku-music-bot
   cp .env.example .env     # paste your bot token and pick a Lavalink password
   docker compose up -d --build
   ```
   The slash commands register themselves in every server the bot is in, and appear straight away.

**Updating:** run `docker compose pull && docker compose up -d --build`.

### Join sound

When Miku joins a voice channel it plays `sounds/intro.mp3`, then starts the song. The first song downloads while the clip plays, so it doesn't add to the wait.

**The included clip:** a short three-note chime, synthesised from scratch with ffmpeg. It's original, so it's covered by this repo's MIT licence.

**Using your own clip** (a Miku voice line, for example):
1. Replace `sounds/intro.mp3`. `.ogg`, `.wav`, `.m4a`, `.webm` and `.flac` also work, as long as the file is named `intro`.
2. Miku picks it up on its next join, with no restart needed.

Tips:
- Keep it to a few seconds.
- Start the file with about 0.8s of silence. Discord's audio connection takes a moment to come up, and anything earlier gets cut off.
- Only use a clip you have the rights to.
- To turn the join sound off, delete the file.

## Commands

| Command | |
|---|---|
| `/play <link or search>` | Play a song, playlist, album or artist |
| `/playnext <link or search>` | Put a song at the front of the queue |
| `/pause`, `/resume`, `/stop`, `/leave` | Playback control |
| `/skip [to]`, `/previous` | Skip (optionally to a queue position) or go back |
| `/seek <time>` | Jump to e.g. `1:23` |
| `/nowplaying`, `/queue [page]` | Show the panel or the queue |
| `/volume <0-150>` | Set the volume |
| `/shuffle`, `/loop <off\|song\|queue>` | Shuffle or loop |
| `/remove <position>`, `/move <from> <to>`, `/clear` | Edit the queue |
| `/filter <effect>` | Bass boost, nightcore, vaporwave, 8D, karaoke or off |
| `/lyrics [song]` | Lyrics for the current song or a search |

## Limits and notes

- **Playlists**: up to 1,000 songs (100 for SoundCloud sets). The bot says when a playlist is cut short.
- **First play**:
  - a song takes about 8–10 seconds to start the first time it's played (YouTube makes downloads wait a few seconds);
  - a 1,000-song Spotify playlist takes about 90 seconds to load.
- **Spotify**:
  - uses Spotify's web-player API through spotify-tokener rather than an official developer app, so it can break if Spotify changes something;
  - Spotify podcasts aren't supported.
- **YouTube live streams**: these still go through Lavalink's own YouTube player, so they may not play while that's broken upstream.
- **Keep it private.** Music bots that went public at scale (Rythm, Groovy) were shut down. This is meant for you and your friends.

## License

[MIT](LICENSE)
