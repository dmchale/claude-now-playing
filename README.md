# Now Playing for Claude Code

A row above the prompt in Claude Code that shows what's playing on Spotify while you work:

**[Spotify logo] If I Had $1,000,000** · Barenaked Ladies · 4:26  Open in Spotify  ♡

- **Open in Spotify** opens the track in the Spotify app when it's installed, and on the web when it isn't.
- **♡** saves the track to your Spotify library (point at it to see what it does).
- The row hides itself when nothing is playing.
- `/now-playing` hides the row, or brings it back.

## Before you install

- **The Spotify connector, added and signed in.** In Claude, go to Settings → Connectors and add Spotify. Without it, the row tells you it needs the connector.
- **Claude Code**, in a terminal or in the desktop app's Code tab.

Spotify keeps the details of some tracks from its connector for licensing reasons. For those, the row says it can't tell you what's playing, with a link to Spotify's feature-suggestion page.

## Install

At the prompt of a terminal session:

```
/plugin install now-playing --marketplace dmchale/claude-now-playing
```

Answer `y` to add the marketplace, then pick a scope. The user scope loads the mod in every session you start.

From a shell:

```
claude plugin install now-playing --marketplace dmchale/claude-now-playing
```

In the desktop app, where `/plugin` does not run: click + next to the prompt box, then Plugins, Add marketplace with `dmchale/claude-now-playing`, then Add plugin.

## How it works

The mod is a Claude Code hooks module, `hooks/register.tsx`. Every 10 seconds it asks the Spotify connector what's playing (`get_currently_playing`), and the ♡ calls `save_to_library`. It runs a command on your computer only when you press **Open in Spotify**: it checks whether something handles `spotify:` links, then hands the link to the system (`reg.exe` and `rundll32.exe` on Windows, `open` on macOS, `xdg-mime` and `xdg-open` on Linux).

Tests are in `tests/`; run them with `claude plugin test .`.

The Spotify icon's shape comes from [Simple Icons](https://simpleicons.org/) (CC0). Spotify is a trademark of Spotify AB; this mod is not affiliated with or endorsed by Spotify.

## License

MIT; see [LICENSE](LICENSE).
