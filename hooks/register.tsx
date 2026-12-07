import { atom, read, update } from 'claude-code'
import type { EngineInterface, McpToolResult, Register } from 'claude-code'

import type { Playback, Track } from '../types'

// The side-panel pane versions before the row opened; closed if still up.
const OLD_PANE = 'now-playing'
const TICK_MS = 1_000

// Every session on a computer shares one answer from Spotify, kept in $.store
// with when Spotify is next due to be asked; whichever session's turn it is
// asks, and the rest read the answer. Each session looks at it this often (a
// file on this computer: no request to Spotify).
const SYNC_MS = 2_000
const FEED_KEY = 'feed'
// The asking session holds the others back this long at most, should it close mid-ask.
const LEASE_MS = 20_000
// How long until Spotify is asked again: while a song plays, while it is
// paused or nothing plays, and while it wants a sign-in.
const PLAYING_MS = 15_000
const QUIET_MS = 60_000
const AUTH_MS = 5 * 60_000
// After an error, a wait that doubles with each one in a row, up to its most:
// longer when Spotify says it is getting too many requests.
const BUSY_MS = 60_000
const BUSY_MAX_MS = 10 * 60_000
const ERROR_MS = 30_000
const ERROR_MAX_MS = 5 * 60_000
const BUSY = /rate.?limit|too many requests|\b429\b/i
// Through an error, the song Spotify showed this recently stays up.
const KEEP_MS = 2 * 60_000
// An answer older than this is not shown when a session starts.
const STALE_MS = 11 * 60_000

// Whether anyone is here: the last prompt sent, row press or app joining, on
// any session on this computer. Quiet this long, Spotify isn't asked until
// someone is back, and the row says so rather than show a song that may
// have ended long ago.
const SEEN_KEY = 'seenAt'
const SEEN_WRITE_MS = 30_000
const AWAY_AFTER_MS = 15 * 60_000
const PAUSED = "Spotify tracking paused · resumes when you're back in Claude"
// Prompts that mean a person is at the keyboard (or the phone), not a
// schedule, a notification or another session.
const PRESENT: ReadonlySet<string> = new Set(['composer', 'bridge', 'sdk'])
// Spotify's "Suggest a feature" page, which leads to its Ideas board; no
// country in the path, so Spotify picks the reader's.
const FEEDBACK_URL = 'https://support.spotify.com/article/suggest-feature/'
// Spotify's icon (path from Simple Icons, CC0) in Spotify's green, as their
// branding guidelines ask of apps that show Spotify content.
const SPOTIFY_GREEN = '#1ED760'
const SPOTIFY_ICON =
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="${SPOTIFY_GREEN}" d="` +
  'M12 0C5.4 0 0 5.4 0 12s5.4 12 12 12 12-5.4 12-12S18.66 0 12 0zm5.521 17.34c-.24.359-.66.48-1.021.24-2.82-1.74-6.36-2.101-10.561-1.141-.418.122-.779-.179-.899-.539-.12-.421.18-.78.54-.9 4.56-1.021 8.52-.6 11.64 1.32.42.18.479.659.301 1.02zm1.44-3.3c-.301.42-.841.6-1.262.3-3.239-1.98-8.159-2.58-11.939-1.38-.479.12-1.02-.12-1.14-.6-.12-.48.12-1.021.6-1.141C9.6 9.9 15 10.561 18.72 12.84c.361.181.54.78.241 1.2zm.12-3.36C15.24 8.4 8.82 8.16 5.16 9.301c-.6.179-1.2-.181-1.38-.721-.18-.601.18-1.2.72-1.381 4.26-1.26 11.28-1.02 15.721 1.621.539.3.719 1.02.419 1.56-.299.421-1.02.599-1.559.3z' +
  '"/></svg>'
// The hover group that shows the heart's label while the pointer is on it.
const SAVE_HINT = 'save-hint'
// The names the Spotify connector may be listed under in /mcp.
const SERVER_NAMES = ['claude.ai Spotify', 'Spotify']
// Where the newest published version is read from, and where the update steps are.
const LATEST_URL =
  'https://raw.githubusercontent.com/dmchale/claude-now-playing/main/.claude-plugin/plugin.json'
const UPDATING_URL = 'https://github.com/dmchale/claude-now-playing#updating'
// GitHub is asked once a day at most, across sessions; the answer waits in $.store.
const UPDATE_CHECK_KEY = 'updateCheck'
const UPDATE_CHECK_MS = 24 * 60 * 60 * 1000

// Change the tag when Playback's fields change: it declines what an earlier
// version stored, which outlives a reload.
const playback = atom(
  { plugin: 'now-playing', key: 'playback' } as const,
  { status: 'loading', track: null, fetchedAt: 0 } as Playback,
  { shape: 'playback-3' },
)
const now = atom({ plugin: 'now-playing', key: 'now' } as const, 0)
const isHidden = atom({ plugin: 'now-playing', key: 'isHidden' } as const, false)
// Nobody here for a while: Spotify isn't asked, and the row says so.
const isAway = atom({ plugin: 'now-playing', key: 'isAway' } as const, false)
// A newer version on GitHub than the one running, or null.
const newer = atom({ plugin: 'now-playing', key: 'newer' } as const, null as string | null)

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): string | undefined =>
  typeof v === 'string' && v.trim() !== '' ? v : undefined
// Spotify's connector sends some numbers as strings ("duration_ms": "266733").
const num = (v: unknown): number | undefined => {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v
  return typeof n === 'number' && Number.isFinite(n) ? n : undefined
}
const obj = (v: unknown): Obj => (isObj(v) ? v : {})

function names(v: unknown): string | undefined {
  if (Array.isArray(v)) {
    const list = v
      .map(a => (isObj(a) ? str(a.name) : str(a)))
      .filter((a): a is string => a !== undefined)
    return list.length > 0 ? list.join(', ') : undefined
  }
  return isObj(v) ? str(v.name) : str(v)
}

/**
 * Reads a track out of whatever object the connector returned. Spotify's
 * connector sends { currently_playing_entity: { name, creators, parent,
 * playback: { duration_ms }, library_status, url, uri } } with no position;
 * the Web API's { item: { name, artists, album, duration_ms }, progress_ms }
 * is read too.
 */
function trackFrom(o: Obj): Track | null {
  const listed = Array.isArray(o.entities) ? o.entities.find(isObj) : undefined
  const item =
    [
      o.currently_playing_entity,
      o.item,
      o.track,
      o.currently_playing,
      o.episode,
      o.entity,
      o.content,
      listed,
    ].find(isObj) ?? o
  const title = str(item.name) ?? str(item.title) ?? str(o.track_name) ?? str(o.title)
  if (title === undefined) return null

  const show = isObj(item.show) ? item.show : undefined
  const parent = obj(item.parent)
  const album = isObj(item.album) ? str(item.album.name) : str(item.album)
  const urls = obj(item.external_urls)
  const play = obj(item.playback)
  const outer = obj(o.playback)
  const device = isObj(o.device) ? str(o.device.name) : str(o.device)
  const state = str(o.state) ?? str(outer.state) ?? str(play.state)
  const isPlaying =
    o.is_playing ?? o.isPlaying ?? o.playing ?? outer.is_playing ?? play.is_playing ??
    (state ? /play/i.test(state) && !/pause/i.test(state) : undefined)
  const saved = str(item.library_status)

  return {
    title,
    artists:
      names(item.creators) ??
      names(item.artists) ??
      names(item.artist) ??
      names(o.artists) ??
      names(o.artist) ??
      (show ? str(show.name) : undefined) ??
      '',
    album: album ?? str(parent.name) ?? (show ? str(show.publisher) : undefined),
    uri: str(item.uri) ?? str(o.uri),
    url: str(urls.spotify) ?? str(item.url) ?? str(o.url),
    durationMs:
      num(item.duration_ms) ?? num(play.duration_ms) ?? num(item.durationMs) ?? num(o.duration_ms),
    progressMs:
      num(o.progress_ms) ?? num(o.progressMs) ?? num(o.position_ms) ??
      num(outer.progress_ms) ?? num(outer.position_ms) ??
      num(play.progress_ms) ?? num(play.position_ms) ?? num(item.progress_ms),
    isPlaying: typeof isPlaying === 'boolean' ? isPlaying : true,
    device,
    isSaved: saved === undefined ? undefined : saved === 'SAVED',
  }
}

function textOf(result: McpToolResult): string {
  return result.content
    .map(block => (block.type === 'text' ? (block.text ?? '') : ''))
    .join('\n')
    .trim()
}

/**
 * Reads an error the connector sent, often as JSON:
 * { "error": { "title", "message", "error_code" } }.
 */
function fromError(text: string, fetchedAt: number): Playback {
  let code: string | undefined
  let message: string | undefined
  try {
    const o: unknown = JSON.parse(text)
    const err = isObj(o) ? (isObj(o.error) ? o.error : o) : undefined
    if (err) {
      code = str(err.error_code) ?? str(err.code)
      message = str(err.message) ?? str(err.title)
    }
  } catch {
    // Plain text: used as written.
  }

  // Something plays, but its rights holder keeps the details from the API.
  if (code === 'LICENSOR_RESTRICTED') {
    return { status: 'playing', track: null, fetchedAt, isRestricted: true }
  }
  const said = message ?? text
  // Too many requests: the wait before the next ask is set from this.
  if (BUSY.test(said) || BUSY.test(text)) {
    return { status: 'error', track: null, fetchedAt, message: said, isBusy: true }
  }
  if (/requires authentication|sign.?in|not authenticated|unauthori[sz]ed|login/i.test(said)) {
    return { status: 'auth', track: null, fetchedAt, message: said }
  }
  return { status: 'error', track: null, fetchedAt, message: said || 'Spotify returned an error.' }
}

function parse(result: McpToolResult, fetchedAt: number): Playback {
  const text = textOf(result)

  if (result.isError) return fromError(text, fetchedAt)

  const candidates: unknown[] = [result.structuredContent]
  try {
    candidates.push(JSON.parse(text))
  } catch {
    // Not JSON: read as prose below.
  }
  const objects = candidates.filter(isObj)
  for (const c of objects) {
    const track = trackFrom(c)
    if (track) return { status: 'playing', track, fetchedAt }
  }

  // JSON with no track in it ({} when Spotify has no active playback): idle.
  if (objects.length > 0 || text === '' || /nothing (is )?(currently )?playing|no active|not playing|no playback/i.test(text)) {
    return { status: 'idle', track: null, fetchedAt }
  }
  // Prose we could not read as a track: show it as the connector wrote it.
  return { status: 'playing', track: null, fetchedAt, message: text.slice(0, 400) }
}

function clockText(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const m = Math.floor(total / 60)
  const s = total % 60
  return `${m}:${String(s).padStart(2, '0')}`
}

/** How long until `at`, in words for the row: "in 40s", "in 2m". */
function untilText(at: number | undefined, t: number): string {
  if (at === undefined || at <= t) return 'shortly'
  const s = Math.ceil((at - t) / 1000)
  return s < 60 ? `in ${s}s` : `in ${Math.ceil(s / 60)}m`
}

// The module's own variables start over on each reload; $.state does not.
let server: string | undefined
let isSyncing = false
// When this session (or this load of the mod) started, by $.clock.now().
let startedAt = 0
// Until when this session leaves looking for its connector alone.
let lookAgainAt = 0
// The last time anyone was here, on any session (as this one knows it), and
// when this session last wrote it down for the others.
let seenAt = 0
let seenWrittenAt = -Infinity
// A prompt arrived: the next look records it (a prompt's own path stays quick).
let isSeenPending = false
// Retry was pressed: the next look asks Spotify whatever the schedule says.
let isAskPending = false
// The shared answer this session shows, by when it was asked.
let adoptedAt = 0

// Claude Code joins claude.ai connectors a few seconds into a session, and
// until then Spotify's isn't listed. So for a while after start, a connector
// not listed yet or not answering yet reads as connecting, looked for often.
const STARTUP_GRACE_MS = 30_000
const STARTUP_POLL_MS = 2_000
// After that, a missing connector is looked for this often.
const LOOK_MS = 30_000
const CONNECTING = 'Connecting to Spotify…'

/** `isUnlisted`: no Spotify connector listed at all (yet). */
type Found =
  | { server: string }
  | { auth: string }
  | { missing: string; isUnlisted: boolean }
  | { error: string }

// What the row says when the person has no Spotify connector, or has it off.
// claude.ai's settings, not the app's: the terminal has no Settings to open.
const NO_CONNECTOR = 'Now Playing needs the Spotify connector · add it at claude.ai → Settings → Connectors'
// The $.store key that keeps the row hidden in later sessions too.
const HIDDEN_KEY = 'isHidden'
const CONNECTOR_OFF = 'Turn on the Spotify connector for this session to see Now Playing'

/** Finds the name the Spotify connector answers to, once per load. */
async function findServer($: EngineInterface): Promise<Found> {
  if (server) return { server }
  // A connector's tools may be spelled by its id (mcp__<id>__get_currently_playing):
  // find that spelling too, which $.mcp.call accepts as the server's name.
  const tools = await $.tool.list()
  const spelled = tools
    .filter(t => t.mcp && /spotify/i.test(t.description))
    .map(t => /^mcp__(.+)__get_currently_playing$/.exec(t.name)?.[1])
    .filter((s): s is string => s !== undefined)

  let isListed = spelled.length > 0
  let isOff = false
  let lastReason = 'The Spotify connector did not answer.'
  for (const name of [...SERVER_NAMES, ...spelled]) {
    const got = await $.mcp.connect(name)
    if (got.isConnected) {
      server = got.server
      return { server: got.server }
    }
    if (got.reason === 'auth') return { auth: got.message }
    if (got.reason === 'unlisted') continue
    isListed = true
    if (got.reason === 'disabled') isOff = true
    else lastReason = got.message
  }
  if (!isListed) return { missing: NO_CONNECTOR, isUnlisted: true }
  if (isOff) return { missing: CONNECTOR_OFF, isUnlisted: false }
  return { error: lastReason }
}

/** Shows "connecting" while the session starts, keeping any track already shown. */
async function stillConnecting($: EngineInterface, fetchedAt: number) {
  await update($, playback, (prev): Playback =>
    prev.track ? prev : { status: 'loading', track: null, fetchedAt },
  )
}

/** The answer every session on this computer shares, kept in $.store. */
type Feed = {
  playback: Playback | null
  /** When Spotify was last asked, by any session. */
  askedAt: number
  /** When Spotify is next due to be asked. */
  nextAt: number
  /** A session is asking until then; the others wait. */
  askingUntil: number
  /** Errors in a row, for the wait after the next one. */
  failures: number
  /** Times Spotify was asked, all told. */
  asks: number
}

/** Reads the shared answer, as stored; nothing usable reads as never asked. */
function feedFrom(v: unknown): Feed {
  const o = obj(v)
  const p = obj(o.playback)
  const isPlayback = typeof p.status === 'string' && typeof p.fetchedAt === 'number' && 'track' in p
  return {
    playback: isPlayback ? (p as unknown as Playback) : null,
    askedAt: num(o.askedAt) ?? 0,
    nextAt: num(o.nextAt) ?? 0,
    askingUntil: num(o.askingUntil) ?? 0,
    failures: num(o.failures) ?? 0,
    asks: num(o.asks) ?? 0,
  }
}

/** When Spotify is next due: never while nobody has been here. */
function dueAt(feed: Feed, t: number): number {
  return t - seenAt >= AWAY_AFTER_MS ? Infinity : feed.nextAt
}

/** When to ask Spotify again after it answered `p` at `t`. */
function nextAfter(p: Playback, failures: number, t: number): number {
  if (p.status === 'error') {
    const [first, most] = p.isBusy ? [BUSY_MS, BUSY_MAX_MS] : [ERROR_MS, ERROR_MAX_MS]
    return t + Math.min(most, first * 2 ** Math.max(0, failures - 1))
  }
  if (p.status === 'auth') return t + AUTH_MS
  if (p.status === 'playing' && (p.track?.isPlaying ?? true)) {
    const track = p.track
    // Where Spotify says how far in the song is, ask again just after it ends.
    const left =
      track?.durationMs !== undefined && track.progressMs !== undefined
        ? track.durationMs - track.progressMs + 2_000
        : Infinity
    return t + Math.max(2_000, Math.min(PLAYING_MS, left))
  }
  return t + QUIET_MS // Paused, or nothing playing.
}

/** Notes that someone is here, for every session on this computer. */
async function markSeen($: EngineInterface, t: number) {
  seenAt = Math.max(seenAt, t)
  await update($, isAway, () => false)
  if (t - seenWrittenAt < SEEN_WRITE_MS) return
  seenWrittenAt = t
  try {
    await $.store.set(SEEN_KEY, t)
  } catch {
    seenWrittenAt = -Infinity // The store was busy: the next one writes it.
  }
}

/** Shows the shared answer when it is newer than what this session shows. */
async function adopt($: EngineInterface, feed: Feed, t: number) {
  const p = feed.playback
  if (!p || feed.askedAt <= adoptedAt || t - feed.askedAt > STALE_MS) return
  adoptedAt = feed.askedAt
  await update($, playback, prev => ({
    ...p,
    // Spotify's word on the library, kept lit if the person just saved it.
    isSaved:
      (prev.track?.uri !== undefined && prev.track.uri === p.track?.uri && prev.isSaved) ||
      p.track?.isSaved,
  }))
}

/**
 * This session's way to Spotify, or undefined after the row says why not
 * (unless another session's answer is showing).
 */
async function connectorFor($: EngineInterface, t: number, feed: Feed): Promise<string | undefined> {
  if (server) return server
  if (t < lookAgainAt) return undefined
  const isStarting = t - startedAt < STARTUP_GRACE_MS
  lookAgainAt = t + (isStarting ? STARTUP_POLL_MS : LOOK_MS)
  const found = await findServer($)
  if ('server' in found) return found.server
  // Another session's answer is current: that shows, not this one's trouble.
  if (feed.playback && t - feed.askedAt < 2 * PLAYING_MS) return undefined
  // Not listed or not answering yet may only mean not joined yet; off is certain.
  if (isStarting && ('error' in found || ('missing' in found && found.isUnlisted))) {
    await stillConnecting($, t)
    return undefined
  }
  const said: Playback =
    'auth' in found
      ? { status: 'auth', track: null, fetchedAt: t, message: found.auth }
      : 'missing' in found
        ? { status: 'missing', track: null, fetchedAt: t, message: found.missing }
        : { status: 'error', track: null, fetchedAt: t, message: found.error }
  await update($, playback, (): Playback => said)
  return undefined
}

// Marks this load's claims, where the store can't write on a condition.
const TOKEN = Math.random().toString(36).slice(2)


/**
 * Takes this session's turn to ask Spotify, answering the shared answer as it
 * stood; undefined when another session has the turn or it isn't due.
 */
async function takeTurn($: EngineInterface, t: number, isForced: boolean): Promise<Feed | undefined> {
  // $.store's versioned read and conditional write are newer than some Claude
  // Code builds, whose get and set take no options (hence the ts-ignores):
  // there the read answers the plain value, and the plain way below runs.
  let held: unknown
  try {
    // @ts-ignore: no options on earlier builds' $.store.get.
    held = await $.store.get(FEED_KEY, { isVersioned: true })
  } catch {
    held = undefined // The store was busy, or keeps no versions: the plain way below.
  }
  const version = isObj(held) && typeof held.version === 'number' ? held.version : undefined
  const feed = feedFrom(version !== undefined && isObj(held) ? held.value : await $.store.get(FEED_KEY))
  if (feed.askingUntil > t || (!isForced && t < dueAt(feed, t))) return undefined
  const mine = { ...feed, askingUntil: t + LEASE_MS, askedBy: TOKEN }
  if (version !== undefined) {
    // Lands only if no other session wrote since the read.
    // @ts-ignore: no options on earlier builds' $.store.set.
    const landed = obj(await $.store.set(FEED_KEY, mine, { ifVersion: version }))
    return landed.isSet === true ? feed : undefined
  }
  // A Claude Code without versioned writes: write, then read back whose turn it is.
  await $.store.set(FEED_KEY, mine)
  return obj(await $.store.get(FEED_KEY)).askedBy === TOKEN ? feed : undefined
}

/** Asks Spotify what plays, once; an error thrown comes back as its text. */
async function ask($: EngineInterface, srv: string, t: number) {
  try {
    return { fresh: parse(await $.mcp.call(srv, 'get_currently_playing', {}), t), isThrown: false }
  } catch (err) {
    return { fresh: fromError(err instanceof Error ? err.message : String(err), t), isThrown: true }
  }
}

/**
 * Looks at the shared answer and shows it; when Spotify is due and no other
 * session is asking, takes the turn and asks. One at a time per session.
 */
async function sync($: EngineInterface) {
  if (isSyncing) return
  // Hidden: no row to feed, so this session neither asks nor takes a turn.
  if (await read($, isHidden)) return
  isSyncing = true
  try {
    const t = await $.clock.now()
    if (isSeenPending) {
      isSeenPending = false
      await markSeen($, t)
    }
    const isForced = isAskPending
    isAskPending = false
    seenAt = Math.max(seenAt, num(await $.store.get(SEEN_KEY)) ?? 0)
    let feed = feedFrom(await $.store.get(FEED_KEY))
    await adopt($, feed, t)
    const due = isForced ? t : dueAt(feed, t)
    await update($, isAway, () => due === Infinity)
    if (t < due || feed.askingUntil > t) return

    const srv = await connectorFor($, t, feed)
    if (!srv) return

    const claimed = await takeTurn($, t, isForced)
    if (!claimed) return
    feed = claimed

    const { fresh, isThrown } = await ask($, srv, t)
    if (isThrown && fresh.status === 'error' && !fresh.isBusy) {
      server = undefined // Look the connector up again next time.
      if (t - startedAt < STARTUP_GRACE_MS) {
        // Still settling into the session: give the turn back and look again soon.
        lookAgainAt = t + STARTUP_POLL_MS
        await $.store.set(FEED_KEY, { ...feed, askingUntil: 0 })
        await stillConnecting($, t)
        return
      }
    }
    const isFailure = fresh.status === 'error' || fresh.status === 'auth'
    const failures = isFailure ? feed.failures + 1 : 0
    const nextAt = nextAfter(fresh, failures, t)
    const prev = feed.playback
    const shown: Playback =
      fresh.status !== 'error'
        ? fresh
        : prev?.track && t - prev.fetchedAt < KEEP_MS
          ? prev // A passing error: the song stays up.
          : { ...fresh, retryAt: nextAt }
    const answered: Feed = {
      playback: shown,
      askedAt: t,
      nextAt,
      askingUntil: 0,
      failures,
      asks: feed.asks + 1,
    }
    await adopt($, answered, t)
    await $.store.set(FEED_KEY, answered)
  } catch {
    // The store was busy, or the session is closing: the next look tries again.
  } finally {
    isSyncing = false
  }
}

/** Advances the progress bar between asks while a track plays, or a countdown. */
async function tick($: EngineInterface) {
  const p = await read($, playback)
  if (
    (p.status === 'playing' && p.track?.isPlaying && p.track.progressMs !== undefined) ||
    p.retryAt !== undefined
  ) {
    const t = await $.clock.now()
    await update($, now, () => t)
  }
}

/** Saves the playing track to the person's Spotify library. */
async function save($: EngineInterface, track: Track) {
  await markSeen($, await $.clock.now())
  if (!track.uri) return
  // The song may have come from another session's ask: find this one's connector.
  const found = server ? { server } : await findServer($)
  if (!('server' in found)) {
    $.ui.toast("Couldn't reach Spotify's connector from this session")
    return
  }
  const result = await $.mcp.call(found.server, 'save_to_library', { uri: track.uri })
  if (result.isError) {
    $.ui.toast(`Couldn't save: ${textOf(result).slice(0, 120)}`)
    return
  }
  await update($, playback, prev => ({ ...prev, isSaved: true }))
  $.ui.toast(`Saved "${track.title}" to your Spotify library`)
}

/** Asks Spotify now, whatever the schedule, from a fresh look-up of the connector. */
async function refresh($: EngineInterface) {
  await markSeen($, await $.clock.now())
  await update($, playback, (prev): Playback =>
    prev.track ? prev : { ...prev, status: 'loading' },
  )
  server = undefined
  lookAgainAt = 0
  isAskPending = true // Taken by this look, or the next if one is under way.
  await sync($)
}

/** Back after being away: Spotify is asked again as usual. */
async function resume($: EngineInterface) {
  await markSeen($, await $.clock.now())
  await sync($)
}

type Platform = 'macos' | 'windows' | 'wsl' | 'linux' | 'unknown'

// The machine this session runs on, read once per load at session.start.
let host: { platform: Platform; isHosted: boolean } | undefined
// Whether that machine has Spotify's app to take spotify: links; asked once.
let hasApp: boolean | undefined

/** The command that hands `target` (a spotify: or https: link) to the OS. */
function opener(platform: Platform, target: string): string[] | undefined {
  switch (platform) {
    case 'windows':
    case 'wsl': // Windows programs run from WSL by their .exe names.
      return ['rundll32.exe', 'url.dll,FileProtocolHandler', target]
    case 'macos':
      return ['open', target]
    case 'linux':
      return ['xdg-open', target]
    default:
      return undefined
  }
}

/** Asks the OS whether something handles spotify: links (Spotify's app). */
async function findApp($: EngineInterface, platform: Platform): Promise<boolean> {
  try {
    switch (platform) {
      case 'windows':
      case 'wsl':
        return (await $.process.run(['reg.exe', 'query', 'HKCR\\spotify\\shell\\open\\command'])).exitCode === 0
      case 'macos':
        return (await $.process.run(['open', '-Ra', 'Spotify'])).exitCode === 0
      case 'linux': {
        const asked = await $.process.run(['xdg-mime', 'query', 'default', 'x-scheme-handler/spotify'])
        return asked.exitCode === 0 && asked.stdout.trim() !== ''
      }
      default:
        return false
    }
  } catch {
    return false // The check could not run: the web will do.
  }
}

/** Whether a press on `surface` reaches the computer the session runs on. */
function canOpenHere(surface: string): boolean {
  return host !== undefined && !host.isHosted && host.platform !== 'unknown' && surface !== 'mobile'
}

/** Opens the track in Spotify's app when this computer has it, else on the web. */
async function openTrack($: EngineInterface, track: Track) {
  await markSeen($, await $.clock.now())
  const platform = host?.platform ?? 'unknown'
  if (hasApp === undefined) hasApp = await findApp($, platform)

  const targets = [hasApp ? track.uri : undefined, track.url].filter(
    (t): t is string => t !== undefined,
  )
  for (const target of targets) {
    const argv = opener(platform, target)
    if (!argv) break
    try {
      if ((await $.process.run(argv)).exitCode === 0) return
    } catch {
      // Try the next way in.
    }
  }
  $.ui.toast("Couldn't open Spotify from here")
}

/** Closes the side-panel pane an earlier version of this mod opened. */
async function closeOldPane($: EngineInterface) {
  const panes = await $.ui.panes()
  if (panes.some(pane => pane.id === OLD_PANE)) await $.ui.close({ id: OLD_PANE })
}

/** A version's numbers, from "1.2.3" (a leading "v" allowed). */
function versionParts(v: string): number[] | undefined {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(v.trim())
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : undefined
}

/** Whether `latest` is a later version than `current`. */
function isNewer(latest: string, current: string): boolean {
  const a = versionParts(latest)
  const b = versionParts(current)
  if (!a || !b) return false
  for (let i = 0; i < 3; i++) {
    const x = a[i] ?? 0
    const y = b[i] ?? 0
    if (x !== y) return x > y
  }
  return false
}

/** The version this copy of the mod was installed at, from its own plugin.json. */
async function ownVersion($: EngineInterface): Promise<string | undefined> {
  const text = await $.fs.read(`${$.plugin.root}/.claude-plugin/plugin.json`)
  return typeof text === 'string' ? str(obj(JSON.parse(text)).version) : undefined
}

/**
 * Notes a newer published version for the row. Asks GitHub once a day at
 * most; sends nothing about the person. Skipped where Claude Code is told to
 * keep to essential traffic.
 */
async function checkForUpdate($: EngineInterface) {
  try {
    if (await $.env.get('CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC')) return
    const current = await ownVersion($)
    if (!current) return
    const t = await $.clock.now()
    const held = obj(await $.store.get(UPDATE_CHECK_KEY))
    let latest: string | undefined
    if (typeof held.checkedAt === 'number' && t - held.checkedAt < UPDATE_CHECK_MS) {
      latest = str(held.latest)
    } else {
      const res = await $.http.fetch(LATEST_URL)
      if (!res.ok) return
      latest = str(obj(JSON.parse(res.text)).version)
      await $.store.set(UPDATE_CHECK_KEY, { checkedAt: t, latest: latest ?? null })
    }
    const found = latest !== undefined && isNewer(latest, current) ? latest : null
    await update($, newer, () => found)
  } catch {
    // Offline, or GitHub didn't answer: the next check tries again.
  }
}

/** Whether the person hid the row in an earlier session. */
async function wasHidden($: EngineInterface): Promise<boolean> {
  try {
    return (await $.store.get(HIDDEN_KEY)) === true
  } catch {
    return false
  }
}

/** Shows or hides the row, in this session and later ones; answers what it did. */
async function toggle($: EngineInterface) {
  const hidden = await update($, isHidden, was => !was)
  let isKept = true
  try {
    await $.store.set(HIDDEN_KEY, hidden)
  } catch {
    isKept = false // The store was busy: this session still follows the command.
  }
  if (!hidden) {
    await sync($) // This session didn't look while hidden: fill the row now.
    return 'Now Playing row shown.'
  }
  return isKept
    ? 'Now Playing row hidden, here and in new sessions. /now-playing brings it back.'
    : 'Now Playing row hidden for this session. /now-playing brings it back.'
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'now-playing',
      description: 'Show or hide the Spotify Now Playing row above the prompt',
    })

    const info = await $.session.info()
    host = { platform: info.platform ?? 'unknown', isHosted: info.isHosted ?? false }
    hasApp = undefined
    // Hidden in an earlier session: stays hidden until /now-playing.
    const isStillHidden = await wasHidden($)
    await update($, isHidden, () => isStillHidden)

    startedAt = await $.clock.now()
    lookAgainAt = 0
    adoptedAt = 0
    // Starting a session is someone being here.
    await markSeen($, startedAt)
    $.clock.every(TICK_MS, () => void tick($))
    $.clock.every(SYNC_MS, () => void sync($))
    // Long sessions look again; the store keeps GitHub to once a day.
    $.clock.every(UPDATE_CHECK_MS / 4, () => void checkForUpdate($))
    void sync($)
    void closeOldPane($)
    void checkForUpdate($)

    return next(e)
  })

  // A prompt the person sent (not a schedule's, a notification's or another
  // session's) says they're here; the next look writes it down.
  on('prompt.submit', ($, e, next) => {
    if (PRESENT.has(e.origin.kind)) isSeenPending = true
    return next(e)
  })

  // So does an app or a phone joining the session.
  on('session.attach', ($, e, next) => {
    isSeenPending = true
    return next(e)
  })

  on('command.run', { command: 'now-playing' }, async $ => ({ text: await toggle($) }))

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const p = await read($, playback)
    // Nothing to say, or a survey holds the band: leave the row out.
    if (
      e.props.hasSurvey ||
      (await read($, isHidden)) ||
      p.status === 'idle'
    ) {
      return next(e)
    }

    const table = $.ui.resolve(e)
    const { Box, Text, Button, Link } = table
    // Spotify's icon leads every row: the data is theirs, and it's no control.
    // The terminal draws no SVG, so it gets a note in Spotify's green.
    const logo =
      e.surface !== 'terminal' && 'Svg' in table ? (
        <table.Svg source={SPOTIFY_ICON} alt="Spotify" width={16} height={16} />
      ) : (
        <Text color={SPOTIFY_GREEN}>♫</Text>
      )

    if (await read($, isAway)) {
      // Nobody here for a while: Spotify isn't being asked, so no song is shown.
      // The button keeps its chrome, `[ Resume ]` in a terminal: drawn plain, it
      // read as the sentence's last word. It sits at the right edge, as the
      // track row's actions do.
      return (
        <Box flexDirection="row" alignItems="center" justifyContent="space-between" width="100%" gap={1}>
          <Box key="said" flexDirection="row" alignItems="center" gap={1} flexShrink={1} minWidth={0}>
            {logo}
            <Text dimColor wrap="truncate-end">
              {PAUSED}
            </Text>
          </Box>
          <Box key="actions" flexShrink={0}>
            <Button key="resume" label="Resume" onPress={() => resume($)} />
          </Box>
        </Box>
      )
    }

    if (p.status === 'loading') {
      // The first look, or the connector still joining the session.
      return (
        <Box flexDirection="row" alignItems="center" gap={1}>
          {logo}
          <Text dimColor wrap="truncate-end">
            {CONNECTING}
          </Text>
        </Box>
      )
    }

    if (p.status === 'auth' || p.status === 'error' || p.status === 'missing') {
      const t = Math.max(await read($, now), p.fetchedAt)
      const reason = p.message?.replace(/\s+/g, ' ').trim()
      const said =
        p.status === 'missing'
          ? (p.message ?? NO_CONNECTOR)
          : p.status === 'auth'
            ? 'Spotify needs you to sign in'
            : p.isBusy
              ? `Spotify is busy · trying again ${untilText(p.retryAt, t)}`
              : reason
                ? `Spotify unavailable · ${reason}`
                : 'Spotify unavailable'
      // Laid out as the paused row: what went wrong, and `[ Retry ]` at the right.
      return (
        <Box flexDirection="row" alignItems="center" justifyContent="space-between" width="100%" gap={1}>
          <Box key="said" flexDirection="row" alignItems="center" gap={1} flexShrink={1} minWidth={0}>
            {logo}
            <Text dimColor wrap="truncate-end">
              {said}
            </Text>
          </Box>
          <Box key="actions" flexShrink={0}>
            <Button key="retry" label="Retry" onPress={() => refresh($)} />
          </Box>
        </Box>
      )
    }

    const track = p.track
    if (!track && p.isRestricted) {
      // Playing, but the track's rights holder keeps its details from the API.
      return (
        <Box flexDirection="row" alignItems="center" gap={1}>
          {logo}
          <Text dimColor wrap="truncate-end">
            Spotify isn't allowed to tell us what's playing ·
          </Text>
          <Link href={FEEDBACK_URL} label="let them know this makes you sad" />
        </Box>
      )
    }
    if (!track) {
      // Playing, in words we could not read as a track: show them as sent.
      return (
        <Box flexDirection="row" alignItems="center" gap={1}>
          {logo}
          <Text dimColor wrap="truncate-end">
            {p.message ?? 'Playing on Spotify'}
          </Text>
        </Box>
      )
    }

    const duration = track.durationMs
    const t = Math.max(await read($, now), p.fetchedAt)
    const progress =
      track.progressMs === undefined
        ? undefined
        : Math.min(
            duration ?? Infinity,
            track.progressMs + (track.isPlaying ? Math.max(0, t - p.fetchedAt) : 0),
          )
    // Spotify's connector sends a track's length but not where in it you are.
    const time =
      duration === undefined
        ? ''
        : progress === undefined
          ? ` · ${clockText(duration)}`
          : ` · ${clockText(progress)} / ${clockText(duration)}`
    const by = `${track.artists ? ` · ${track.artists}` : ''}${time}${track.isPlaying ? '' : ' · paused'}`
    const latest = await read($, newer)

    return (
      <Box flexDirection="row" alignItems="center" justifyContent="space-between" width="100%" gap={1}>
        {/* The track, from the left edge; it gives way first when room runs out. */}
        <Box key="track" flexDirection="row" alignItems="center" gap={1} flexShrink={1} minWidth={0}>
          {logo}
          <Box flexShrink={1}>
            <Text weight="semibold" wrap="truncate-end">
              {track.title}
            </Text>
          </Box>
          <Box flexShrink={2}>
            <Text dimColor wrap="truncate-end">
              {by}
            </Text>
          </Box>
        </Box>
        {/* The actions, held to the right edge. */}
        <Box key="actions" flexDirection="row" alignItems="center" gap={1} flexShrink={0}>
          {latest && <Link key="update" href={UPDATING_URL} label={`Update available (${latest})`} />}
          {track.uri && (
            // Hidden until the pointer is on the heart, which shares its group.
            // It sits left of the buttons, so showing it moves neither.
            <Box key={SAVE_HINT} display="none" hover={{ scope: SAVE_HINT, display: 'flex' }}>
              <Text dimColor italic>
                {p.isSaved ? 'In your Spotify library' : 'Save to your Spotify library'}
              </Text>
            </Box>
          )}
          {
            // On this computer: a press opens Spotify's app (the web without it).
            // A phone, or a session on someone else's machine, gets the web link,
            // which a phone hands to its Spotify app by itself.
            canOpenHere(e.surface) && (track.uri || track.url) ? (
              <Button key="open" label="Open in Spotify" plain onPress={() => openTrack($, track)} />
            ) : (
              track.url && <Link href={track.url} label="Open in Spotify" />
            )
          }
          {track.uri && (
            <Button
              key="save"
              label={p.isSaved ? '♥' : '♡'}
              plain
              dimColor={!p.isSaved}
              hover={{ scope: SAVE_HINT }}
              onPress={() => save($, track)}
            />
          )}
        </Box>
      </Box>
    )
  })
}
