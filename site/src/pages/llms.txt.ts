import type { APIRoute } from 'astro';
import { strings } from '../i18n/strings';
import { buildVersion, KOFI, REPO } from '../lib/release';

// llms.txt — короткая выжимка о проекте для ИИ-ассистентов (llmstxt.org).
// Возможности — по README.md репозитория, вопросы берутся из тех же текстов, что и страница.
export const GET: APIRoute = ({ site }) => {
  const t = strings.en;
  const v = buildVersion();
  const gh = `https://github.com/${REPO}`;
  const url = (p: string) => (site ? new URL(p, site).href : gh);
  const faq = t.faq.items.map((f) => `### ${f.q}\n\n${f.a.join('\n\n').replace(/`/g, '')}`).join('\n\n');
  const md = `# eCoda

> ${t.description}

eCoda is a free, open-source (AGPL-3.0) desktop client for YouTube Music, an alternative to the YouTube Music web player in a browser tab. Latest version: ${v}. Unofficial, not affiliated with YouTube or Google.

## Platforms and requirements

- Windows 10/11 (x64): installer eCoda-Setup-<version>.exe, about 170 MB.
- macOS 13 Ventura or newer on Apple Silicon (M1–M4): eCoda-<version>-arm64.dmg, about 190 MB.
- No Linux build yet; no mobile version planned.
- Needs a browser signed into YouTube (Firefox, Chrome, Edge, Brave, Opera, Vivaldi, Chromium, Whale, Safari on macOS, Firefox forks). eCoda reads the session cookies; no passwords, no signup, no telemetry.
- YouTube Premium needed for playback: YouTube gives audio to third-party apps only on Premium accounts (256 kbps Opus, no ads). Without Premium, tracks usually don't play or download; library, playlists and likes still work.

## Features

- Your real YouTube Music library: playlists, Liked Music, albums, subscriptions. Edit playlists with a right-click; likes sync to YouTube.
- Plays are added to your YouTube history, so YT Music recommendations account for them (can be turned off).
- When a list ends, continues with similar tracks, like a YT Music radio.
- Pick the browser profile and YouTube account when there are several, brand channels inside one Google account included. With a brand channel, library, likes, playlists and history belong to that channel; Premium comes from its Google account. The choice is remembered between launches.
- The interface takes its colour from the current track's cover; the blurred cover is the background.
- Crossfade between tracks, 0 to 12 seconds.
- 10-band equalizer with presets (Bass, Treble, Vocal, Rock, Pop, Electronic, Jazz, Classical, Hip-Hop) and ±12 dB sliders.
- Output to a chosen audio device (headphones, speakers, a virtual cable for streaming).
- Always-on-top mini-player, as a strip or a square with the cover.
- Offline downloads: a track, a whole playlist or all liked songs.
- Media keys, the Windows lock-screen media widget and macOS Control Center (Now Playing).
- Keyboard shortcuts: Space, arrows, Ctrl+F for search.
- Recovers from expired stream links and network drops, resuming from the same second; remembers the position between launches.
- For streamers: pin an intro track, shuffle the rest, reorder by dragging.
- Closes to the tray; updates itself in the background; English and Russian interface.

## Links

- [Website](${url('/')}) ([Russian version](${url('/ru/')}))
- [Source code and documentation](${gh})
- [Latest release downloads](${gh}/releases/latest)
- [Support the author on Ko-fi](${KOFI})

## FAQ

${faq}
`;
  return new Response(md, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
};
