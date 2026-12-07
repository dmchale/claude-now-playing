# Now Playing for Claude Code

A row above the prompt in Claude Code that shows what's playing on Spotify while you work.

In a terminal:

![The Now Playing row above the prompt in a terminal: If I Had $1,000,000 by Barenaked Ladies, 4:26, with Open in Spotify and a heart on the right](docs/screenshot-terminal.png)

In the desktop app's Code tab:

![The Now Playing row above the prompt box in the Claude desktop app: the Spotify logo, If I Had $1,000,000 by Barenaked Ladies, 4:26, with Open in Spotify and a heart on the right](docs/screenshot-desktop.png)

- **Open in Spotify** opens the track in the Spotify app when it's installed, and on the web when it isn't.
- **♡** saves the track to your Spotify library (point at it to see what it does).
- The row hides itself when nothing is playing.
- `/now-playing` hides the row, or brings it back. A hidden row stays hidden in new sessions too, and Spotify isn't asked while it's hidden.
- Gentle on Spotify: however many sessions you have open, one asks for all of them, less often when nothing is changing, and not at all while you're away (see [How often it asks Spotify](#how-often-it-asks-spotify)).

## Before you install

- **The Spotify connector, added and signed in.** At claude.ai (or in the desktop app), go to Settings → Connectors and add Spotify. Without it, the row tells you it needs the connector; it picks the connector up within 30 seconds of it appearing, or straight away with **Retry**.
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

## Updating

When a newer version is published, the row shows **Update available (x.y.z)**, linking here. Claude Code keeps its own copy of the mod and doesn't fetch new versions of marketplaces you add yourself unless you ask. To update by hand:

```
claude plugin marketplace update claude-now-playing
claude plugin update now-playing@claude-now-playing
```

then restart Claude Code. To get updates automatically instead, run `/plugin`, open the `claude-now-playing` marketplace, and turn on auto-update.

## How often it asks Spotify

The Spotify connector limits how many requests it takes, and every open session showing the row used to ask on its own. Since 0.4.0:

- **One session asks for all of them.** Sessions on the same computer share one answer through the mod's own storage, and take turns asking. Each Claude Code configuration counts as a computer: Windows and WSL keep separate ones, so they ask separately.
- **It follows what's playing.** Every 15 seconds while a song plays (or just after it ends, where Spotify says how far in it is), once a minute while it's paused or nothing is playing.
- **It backs off.** When Spotify says it's getting too many requests, the row says **Spotify is busy** and waits a minute before asking again, then two, then four, up to ten. Other errors wait 30 seconds, doubling up to five minutes. **Retry** asks straight away. Through a short error the song stays up; after a few minutes the row says what went wrong.
- **It notices when you're away.** Sending a prompt, pressing something in the row, or opening the session in an app or on your phone counts as you being here, in any session on the computer. After 15 minutes without any of those, it stops asking, and the row says **Spotify tracking paused** instead of showing a song that may have ended; your next prompt, or **Resume**, picks it back up. Prompts from schedules, notifications or other sessions don't count.

## How it works

The mod is a Claude Code hooks module, `hooks/register.tsx`. It asks the Spotify connector what's playing (`get_currently_playing`) as described above, and the ♡ calls `save_to_library`. Once a day at most it reads this repository's `.claude-plugin/plugin.json` from GitHub to see whether a newer version is out; it sends nothing about you, and it skips this when `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` is set. It runs a command on your computer only when you press **Open in Spotify**: it checks whether something handles `spotify:` links, then hands the link to the system (`reg.exe` and `rundll32.exe` on Windows, `open` on macOS, `xdg-mime` and `xdg-open` on Linux).

Tests are in `tests/`; run them with `claude plugin test .`.

The Spotify icon's shape comes from [Simple Icons](https://simpleicons.org/) (CC0). Spotify is a trademark of Spotify AB; this mod is not affiliated with or endorsed by Spotify.

## Feedback

Issues are welcome; I'm not taking pull requests. See [CONTRIBUTING](CONTRIBUTING.md).

## License

MIT; see [LICENSE](LICENSE).
