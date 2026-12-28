# QPlayer QQ Music source plugin

<p><a href="README.md">简体中文</a> · <b>English</b></p>

An independent, user-installed source plugin for QPlayer. It implements the public
QPlayer JavaScript plugin ABI (apiVersion 1.0) and keeps all QQ Music endpoints,
request transforms, login handling and credentials outside QPlayer core.

This project is not affiliated with, endorsed by or partnered with Tencent or QQ
Music. It distributes no audio, account credentials or copyrighted media. Users are
responsible for complying with the service terms and local law.

## Features

| Capability | Notes |
|---|---|
| `searchSongs` | song search (mobile endpoint, works anonymously) |
| `songDetails` | details by songmid |
| `playlistDetails` | playlist details and tracks, paged; private playlists need login |
| `artistDetails` / `albumDetails` | artist and album details |
| `home` | recommended playlists and songs; sign in for Daily 30 and personalised Radar recommendations |
| `userPlaylists` | own playlists (including Favourites) and followed playlists |
| `like` | read and update the Favourites list |
| `playlistMutation` | create/delete playlists, add/remove songs, follow/unfollow |
| `resolveStream` | M800/M500 MP3 stream URLs, **requires login** (anonymous vkeys were restricted from 2026) |
| `lyrics` | QQ Music, AMLL, and public fallback sources without signing in |
| `login` / `account` | QQ QR sign-in, web login (QQ/WeChat), pasted cookie |

The settings page also carries a plugin-owned **source unlock** switch: when a track
is unplayable or VIP-only on QQ Music, it matches a full stream from another source.
Right-click **Cache song** uses that unlocked URL, so any QQ track can be downloaded
into QPlayer's cache. The entry is declared by the plugin and rendered by QPlayer.

Two implementation notes: write endpoints (favourites, playlist edits) must send
`ct=26` in `comm` — `ct=24` is rejected by the server with `80105`/`1101` — and the
parameter is the camel-cased `dirId`, with Favourites fixed at directory 201.

The public ABI and package format are documented in the
[QPlayer plugin template](https://github.com/TIMER-err/qplayer-plugin-template/blob/main/docs/ABI.en.md).

## Login

Stream resolution requires login. Any of three methods:

- **QQ QR sign-in** — scan with the QQ app's own scanner (a real QQ scan, no
  WeChat involved).
- **QQ / WeChat login** — the official QQ Music login page opens in-app and
  `qm_keyst` is captured on completion.
- **Pasted cookie** — take the cookie containing `musickey`/`qm_keyst` from the QQ
  Music client or website request headers and paste it in.

App-launch login is not available.

The plugin extracts only the fields needed for playback and account display and
stores them through QPlayer's namespaced encrypted vault; vkey requests use the real
uin and musickey. Cookies must not be committed to source, issues, logs or build
artifacts.

## Build

Produce an unsigned development package:

```bash
./scripts/package.sh
python3 scripts/verify-package.py dist/*.qplug
```

The default output is unsigned and intended for local development and manual import
testing; QPlayer shows a security warning for untrusted code packages. Import the
generated `.qplug` from **Settings → Source plugins** in QPlayer.

Release builds are signed with a P-256 key kept outside the repository:

```bash
QPLAYER_PLUGIN_SIGNING_KEY=/secure/path/publisher-private.pem ./scripts/package.sh
```

`publisher-key.pub` is the publisher public key pinned by QPlayer's built-in source
list and cannot be changed; the signing key exists only in the maintainer's offline
backup and the repository secret.

## Releasing

Pushing a `v<version>` tag matching the version in `plugin.json` triggers the release
workflow, which signs, verifies and creates a GitHub Release. QPlayer reads the
installable version from this repository's latest release, so the release must carry
exactly one `.qplug` and must not be a draft or pre-release.

## Lyrics

The plugin uses track IDs to look up QQ Music lyrics and translations alongside [AMLL](https://hub.amll.dev/) TTML. It rejects unsynchronized lyrics and substantially incomplete excerpts, then ranks word timing, background vocals and duets, translation, romanization, and text length. It never mixes timelines from different sources.

When the primary sources lack lyrics or word timing, the plugin checks [LRCLIB](https://lrclib.net/), [Better Lyrics](https://docs.betterlyrics.org/), and [Lastwave Lyrics](https://clashgram.org/). It shares the track title, artist, album, and duration, not credentials. The Better Lyrics TTML cache is available without a key. Lastwave Lyrics is enabled only when QPlayer can show a link to the source.

The package is distributed independently and is neither bundled into nor hosted by
QPlayer. QQ Music is a trademark of its respective owner.
