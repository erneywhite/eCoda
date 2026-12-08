<div align="center">
  <img src="src/renderer/src/assets/wordmark.png" alt="eCoda" width="380" />

  ### Your YouTube Music as a real desktop app

  [![Download](https://img.shields.io/github/v/release/erneywhite/eCoda?label=Download&style=for-the-badge&color=a22ff0)](https://github.com/erneywhite/eCoda/releases/latest)
  [![License](https://img.shields.io/github/license/erneywhite/eCoda?style=for-the-badge&color=8a2be2)](LICENSE)
  [![Website](https://img.shields.io/badge/Website-ecoda.erney.monster-c97df6?style=for-the-badge)](https://ecoda.erney.monster)
</div>

<p align="center"><b>English</b> · <a href="README.ru.md">Русский</a></p>

eCoda is a desktop client for YouTube Music with its own window and its own player. Your music doesn't get lost among thirty browser tabs, and no background YT page holds a gigabyte of memory.

The look follows whatever is playing: the track's cover, blurred, is the background, and buttons and accents take its colour.

<p align="center">
  <img src="docs/screenshots/home.png" alt="eCoda main screen" width="820" />
</p>

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/playlist.png" alt="A playlist with the Now playing column" /></td>
    <td width="50%"><img src="docs/screenshots/settings-stream.png" alt="Settings, Streaming section with the OBS widget preview" /></td>
  </tr>
  <tr>
    <td align="center"><img src="docs/screenshots/mini-square.png" alt="Mini-player with the cover" height="240" /></td>
    <td align="center"><img src="docs/screenshots/mini-compact.png" alt="Mini-player as a strip" width="400" /></td>
  </tr>
</table>

## What it does

**Your music**

- Shows your real YT Music library: all your playlists, Liked Music, albums and subscriptions. What you have in the browser, you have here.
- Edits playlists: add and remove tracks with a right-click, and the changes go straight to YT. Likes sync too.
- Adds your plays to YouTube history, so YT Music recommendations take into account what you played in eCoda. Plays made offline wait for the network. You can turn this off in Settings.
- When a list ends, keeps going with similar tracks, like a YT Music radio. They show up as their own group in the queue.
- Lets you pick the browser profile and the YouTube account when there are several, brand channels inside one Google account included. You listen from the account that has Premium, and it doesn't flip between launches.

**Sound and player**

- Crossfades between tracks, 0 to 12 seconds.
- Has a 10-band equalizer with presets (Bass, Vocal, Rock and more) and manual sliders, ±12 dB per band.
- Plays to the device you choose (headphones, speakers, a virtual cable for streaming), independent of the system default.
- Doesn't go silent on hiccups: if a track's link expires or the network drops, eCoda asks for the track again and carries on from the same second; a track that won't load is skipped with a note about what happened.
- Remembers where you left off: close mid-track, reopen tomorrow, carry on from the same second.

**Comfort**

- Keeps the queue in view: on the right, a "Now playing" column with the cover, track radio and what plays next.
- Shrinks into an always-on-top mini-player, as a strip or a square with the cover.
- Answers to the Play/Pause/Next/Prev media keys and shows up in the system media controls: the Windows lock screen and macOS Control Center.
- Works from the keyboard: Space pauses, arrows seek and switch tracks, Ctrl+F opens search. The full list is in Settings.
- Downloads music to disk: a single track, a whole playlist or everything you've liked. Listen offline later, on a plane for example.
- Shares tracks: right-click a song → "Copy link".
- Helps streamers: pin an intro track first, reshuffle the rest in one click, reorder tracks by dragging.
- Shows what's playing on stream: a widget for OBS (Browser source) with the cover, the title, the next track and a visualizer that moves to the real sound. Four looks, your own colours and gradients, saved presets for different stream designs. The local server for it runs only while the widget is on.
- Closes to the tray, and the music keeps playing. If you'd rather it quit, switch the close button in Settings.
- Updates itself: a new version downloads in the background and installs when you quit eCoda, without interrupting the music.
- Speaks Russian and English.

## Download

<div align="center">

### [⬇️ Latest release on GitHub](https://github.com/erneywhite/eCoda/releases/latest)

</div>

| Platform | File | Size |
| --- | --- | --- |
| Windows 10/11 (x64) | `eCoda-Setup-<version>.exe` | ~170 MB |
| macOS 13+ (Apple Silicon — M1/M2/M3/M4) | `eCoda-<version>-arm64.dmg` | ~190 MB |

## Install

### Windows

1. Download the `.exe` from the link above and run it.
2. Windows Defender may warn about an unknown publisher. That happens with apps not signed by Microsoft (that's $300 a year, hard pass). Click "More info" → "Run anyway".
3. Step through the installer as usual.
4. Launch eCoda and pick the browser where you're already signed into YouTube. eCoda takes your session from there, no passwords needed. If the browser has several profiles or accounts, eCoda asks which one to use.

### macOS

1. Download the `.dmg`, open it and drag eCoda into Applications.
2. On first launch macOS will complain: the app isn't signed through the Apple Developer Program ($99 a year, also a pass). The way around it:
   - right-click eCoda in Applications → "Open";
   - click "Open" again in the dialog.

   You only do this once; after that eCoda opens with a normal double-click.
3. Pick a browser signed into YouTube, and eCoda reads the cookies from it.

## What you need

- Windows 10/11 x64, or macOS 13 Ventura or newer on Apple Silicon.
- A browser signed into YouTube. Almost all work: Firefox, Chrome, Edge, Brave, Opera, Vivaldi, Chromium, Whale, Safari (macOS only) and Firefox forks (Waterfox, LibreWolf, Floorp, Zen).
  > The browser doesn't need to stay open: eCoda reads the cookies when you connect and refreshes them itself when the session gets stale.
- YouTube Premium. YouTube gives audio to third-party apps only on Premium accounts: without it, tracks in eCoda usually won't play or download, though your library, playlists and likes still work. With Premium, tracks come as 256 kbps Opus with no ad breaks. More in the FAQ: [I don't have YouTube Premium](#no-premium).

No signup, no telemetry; everything stays on your disk.

## How to use it

After connecting a browser:

- Sidebar on the left: Home (your pinned playlists and YT recommendations), Library (your playlists and albums), Downloaded (what's saved to disk).
- Search is the field at the top, or Ctrl+F.
- Liked Music shows up in the sidebar as a pinned playlist on its own. Pin any other playlist with the "Pin" button in its header.
- Right-click a track for the menu: "Play next", "Add to queue", "Start radio", "Add to playlist", "Remove from playlist", "Copy link", "Pin position".
- The heart next to a track likes and unlikes it.
- On the right, the "Now playing" column with the cover and the queue. In a narrow window the column hides and the queue opens from a button in the player.
- The mini-player button is in the bottom player, next to the volume.
- Settings at the bottom of the sidebar are split into sections: General, Sound, Downloads, Keys, Streaming, Account and About. The OBS widget is set up in Streaming: turn it on, copy the link into a Browser source in OBS and set the source to the size of your scene (1920 × 1080).

## FAQ

<details>
<summary><b>Is this legal?</b></summary>

eCoda is a client for YouTube. It talks to the same API as the official YT Music app and only plays what's available in your account.

It is, however, an unofficial client with no connection to YouTube or Google. Use it at your own risk and respect YouTube's terms.

</details>

<details>
<summary><b>Will there be a mobile version?</b></summary>

No, the project is desktop-only. Phones already have the official YT Music app, and it works fine.

</details>

<details>
<summary><b>Where are downloaded tracks stored?</b></summary>

- Windows: `%APPDATA%\ecoda\offline\`
- macOS: `~/Library/Application Support/ecoda/offline/`

You can open the folder from the app: Settings → Downloads → "Open folder". The same page has a "Check" button in case something downloaded went missing from the list after a crash.

</details>

<details>
<summary><b>How do updates work?</b></summary>

eCoda checks GitHub Releases every hour. With "Update automatically" on (Settings → General, on by default), a new version downloads in the background and installs when you quit the app, without interrupting the music. With it off, install the update from Settings → About or from the tray menu.

yt-dlp, which eCoda uses to get music from YouTube, updates on its own. When YouTube changes something on its side, tracks stop playing until yt-dlp catches up. eCoda checks for a new yt-dlp once a day and right after a track fails to load, then switches to it without updating the whole app. The current version is shown in Settings → About.

</details>

<details>
<summary><b>My browser has several accounts or profiles</b></summary>

eCoda shows the list and asks which one to use. The choice is remembered, so the account doesn't change between launches. Change it in Settings → Account: the browser profile, the YouTube account and whether it has Premium. Brand channels of a Google account are listed right under it: likes, playlists and history then go to the chosen channel, and Premium comes from the Google account.

</details>

<details id="no-premium">
<summary><b>I don't have YouTube Premium</b></summary>

For accounts without Premium, YouTube asks third-party apps for an extra proof-of-origin token (PO token) before it hands out audio. eCoda doesn't generate these tokens, so without Premium tracks usually won't play or download, and eCoda tells you that in the error message. For normal use of eCoda you need Premium.

For reference: eCoda gets music through [yt-dlp](https://github.com/yt-dlp/yt-dlp), and yt-dlp picks up its own plugins from the standard plugin folder, eCoda's copy included. eCoda doesn't ship, install or support such plugins; what they are and how they work is described in the [yt-dlp documentation](https://github.com/yt-dlp/yt-dlp#plugins).

</details>

<details>
<summary><b>On macOS, Safari doesn't work or asks for permission</b></summary>

Safari keeps its cookies in a protected folder, and eCoda needs Full Disk Access to read them:

System Settings → Privacy & Security → Full Disk Access → enable eCoda

Then restart the app, and Safari appears in the browser list.

</details>

<details>
<summary><b>What about Linux?</b></summary>

No Linux build yet. The code is cross-platform (Electron, youtubei.js and yt-dlp run everywhere); I just haven't packaged a `.deb`/`.AppImage` and tested it. If you need it, open an Issue or send a PR.

</details>

## Credits

- Without [yt-dlp](https://github.com/yt-dlp/yt-dlp) and [youtubei.js](https://github.com/LuanRT/YouTube.js) this app wouldn't exist.
- Everything runs on [Electron](https://www.electronjs.org/), [Svelte](https://svelte.dev/) and [Deno](https://deno.com/). Fonts: [Onest](https://fonts.google.com/specimen/Onest) and [Unbounded](https://fonts.google.com/specimen/Unbounded) (OFL).

## License

[AGPL-3.0](LICENSE). You may use, change and distribute eCoda. If you publish a modified version, you must publish its source code under the same license.

Versions up to and including 1.11.0 were released under MIT, and that still applies to them.

eCoda is an unofficial client, not affiliated with YouTube or Google, built for personal use. Respect YouTube's terms and your local laws.

Bug reports and ideas go to [Issues](https://github.com/erneywhite/eCoda/issues). If eCoda is useful to you, you can [buy me a coffee on Ko-fi](https://ko-fi.com/erneywhite).

<sub>Made with 🦝 by Erney White, 2026</sub>
