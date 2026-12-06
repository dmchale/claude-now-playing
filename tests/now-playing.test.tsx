import { expect, mock, test } from 'claude-code/testing'
import type { Mounted } from 'claude-code/testing'
import type { McpToolResult, On } from 'claude-code'

// What Spotify's connector answered for a playing track (trimmed).
const PLAYING = JSON.stringify({
  currently_playing_entity: {
    uri: 'spotify:track:0KeDuUqEX3P0cKzRD5pEom',
    entity_type: 'MUSIC',
    name: 'If I Had $1,000,000',
    creators: [{ name: 'Barenaked Ladies', uri: 'spotify:artist:0dEvJpkqhrcn64d3oI8v79' }],
    url: 'https://open.spotify.com/track/0KeDuUqEX3P0cKzRD5pEom',
    parent: { uri: 'spotify:album:42U1vGhrWUN6TeM5mwN691', entity_type: 'COLLECTION', name: 'Gordon' },
    playback: { status: 'PLAYABLE', duration_ms: '266733' },
    library_status: 'NOT_SAVED',
  },
})
const RESTRICTED = JSON.stringify({
  is_error: true,
  error: {
    title: 'Content not available',
    message: 'The currently playing content cannot be displayed.',
    error_code: 'LICENSOR_RESTRICTED',
  },
})

const band = (surface: 'desktop' | 'terminal') =>
  ({
    plugin: 'now-playing',
    component: 'AbovePrompt',
    surface,
    props: {
      hasSurvey: false,
      isCollapsed: false,
      isWorking: false,
      maxRows: 6,
      bodyColumns: 80,
      scroll: { offset: 0, bodyRows: 6 },
      view: {},
    },
  }) as const

type Extra = {
  /** What the mod's store holds from earlier sessions. */
  stored?: Record<string, unknown>
  /** The version in the mod's own plugin.json. */
  installed?: string
  /** The version GitHub publishes; null when GitHub answers 404. */
  published?: string | null
  env?: Record<string, string>
  /** Collects each URL the mod fetched. */
  fetched?: string[]
}

/**
 * Stands in for the engine and Spotify's connector, answering with `answer`,
 * on a local Windows machine where `hasApp` says whether Spotify's app is
 * installed. Returns the commands the mod ran on that machine.
 */
type Connector = 'connected' | 'missing' | 'off'

function engine(
  on: On,
  answer: McpToolResult,
  hasApp = true,
  /** How the Spotify connector stands; a function for one that changes. */
  connector: Connector | (() => Connector) = 'connected',
  extra: Extra = {},
) {
  const { stored = {}, installed = '0.3.0', published = installed, env = {}, fetched } = extra
  const ran: string[][] = []
  const clock = mock.clock(on, { now: 1_000 })
  mock.store(on, stored)
  mock.env(on, env)
  // The one file the mod reads: its own plugin.json (the path in the host's own spelling).
  on('fs.read', (_, e) => ({
    value: /plugin\.json$/.test(e.path) ? JSON.stringify({ version: installed }) : '',
  }))
  on('http.fetch', (_, e) => {
    fetched?.push(e.url)
    return {
      value:
        published === null
          ? { status: 404, ok: false, headers: {}, text: '404: Not Found' }
          : { status: 200, ok: true, headers: {}, text: JSON.stringify({ version: published }) },
    }
  })
  on('command.register', () => ({ value: { command: 'now-playing' } }))
  on('ui.panes', () => ({ value: [] }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.info', () => ({
    value: { transcriptPath: '/t.jsonl', platform: 'windows', isHosted: false },
  }))
  on('tool.list', () => ({ value: [] }))
  on('mcp.connect', (_, e) => {
    const now = typeof connector === 'function' ? connector() : connector
    return {
      value:
        now === 'connected'
          ? { isConnected: true, server: e.server }
          : now === 'off'
            ? { isConnected: false, reason: 'disabled', message: 'The server is turned off.' }
            : { isConnected: false, reason: 'unlisted', message: 'No such server.' },
    }
  })
  on('mcp.call', () => ({ value: answer }))
  on('process.run', (_, e) => {
    ran.push([...e.argv])
    const isAppCheck = e.argv[0] === 'reg.exe'
    return {
      value: {
        exitCode: isAppCheck && !hasApp ? 1 : 0,
        stdout: '',
        stderr: '',
        isStdoutTruncated: false,
        isStderrTruncated: false,
      },
    }
  })
  return { ran, clock }
}

const TRACK_URI = 'spotify:track:0KeDuUqEX3P0cKzRD5pEom'
const TRACK_URL = 'https://open.spotify.com/track/0KeDuUqEX3P0cKzRD5pEom'
const HANDOFF = ['rundll32.exe', 'url.dll,FileProtocolHandler']

test('a playing track shows as one row: title, artist and length', async ($, on) => {
  engine(on, { content: [{ type: 'text', text: PLAYING }], isError: false })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  for (const surface of ['desktop', 'terminal'] as const) {
    const ui = await $.ui.mount(band(surface))
    expect((await ui.find({ type: 'Text', text: /If I Had/ }))?.text).toBe('If I Had $1,000,000')
    expect((await ui.find({ type: 'Text', text: /Barenaked/ }))?.text).toBe(' · Barenaked Ladies · 4:26')
    expect(await ui.find({ type: 'Button', key: 'save' })).toBeTruthy()
    // The heart's label waits hidden; hovering the heart reveals it (the
    // surface applies `hover`, which the kit's found props don't carry).
    const hint = await ui.find({ type: 'Box', key: 'save-hint' })
    expect(hint?.props.display).toBe('none')
    expect(hint?.text).toBe('Save to your Spotify library')
    await expectLogo(ui, surface)
    await ui.unmount()
  }
})

/** Spotify's icon on a surface that draws SVG; its green note on the terminal. */
async function expectLogo(
  ui: Mounted<'desktop' | 'terminal', 'AbovePrompt'>,
  surface: 'desktop' | 'terminal',
) {
  if (surface === 'desktop') {
    const icon = await ui.find({ type: 'Svg' })
    expect(icon?.props.alt).toBe('Spotify')
    expect(String(icon?.props.source)).toContain('#1ED760')
  } else {
    expect((await ui.find({ type: 'Text', text: /♫/ }))?.text).toBe('♫')
  }
}

test('Open in Spotify opens the app when it is installed', async ($, on) => {
  const { ran } = engine(on, { content: [{ type: 'text', text: PLAYING }], isError: false })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount(band('desktop'))
  await ui.press({ key: 'open' })
  expect(ran).toEqual([
    ['reg.exe', 'query', 'HKCR\\spotify\\shell\\open\\command'],
    [...HANDOFF, TRACK_URI],
  ])
  await ui.unmount()
})

test('Open in Spotify falls back to the web without the app', async ($, on) => {
  const { ran } = engine(on, { content: [{ type: 'text', text: PLAYING }], isError: false }, false)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount(band('desktop'))
  await ui.press({ key: 'open' })
  expect(ran.at(-1)).toEqual([...HANDOFF, TRACK_URL])
  await ui.unmount()
})

test('a phone gets the plain web link, which it opens in its own app', async ($, on) => {
  engine(on, { content: [{ type: 'text', text: PLAYING }], isError: false })
  await $.session.start({ cwd: '/', surface: 'mobile', isInteractive: true })

  const ui = await $.ui.mount({ ...band('desktop'), surface: 'mobile' })
  expect(await ui.find({ type: 'Button', key: 'open' })).toBeFalsy()
  expect((await ui.find({ type: 'Link' }))?.props.href).toBe(TRACK_URL)
  await ui.unmount()
})

const STARTUP_GRACE_MS = 30_000

test('while the session starts, a connector not listed yet reads as connecting', async ($, on) => {
  const { clock } = engine(on, { content: [], isError: false }, true, 'missing')
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.settle()

  for (const surface of ['desktop', 'terminal'] as const) {
    const ui = await $.ui.mount(band(surface))
    expect((await ui.find({ type: 'Text', text: /Spotify/ }))?.text).toBe('Connecting to Spotify…')
    expect(await ui.find({ type: 'Text', text: /needs the Spotify connector/ })).toBeFalsy()
    await expectLogo(ui, surface)
    await ui.unmount()
  }
})

test('a connector that joins a few seconds in goes straight to the track', async ($, on) => {
  let connector: Connector = 'missing'
  const playing = { content: [{ type: 'text' as const, text: PLAYING }], isError: false }
  const { clock } = engine(on, playing, true, () => connector)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.settle()

  connector = 'connected'
  await clock.advance(2_000) // The next quick look, well before the 10-second poll.
  const ui = await $.ui.mount(band('desktop'))
  expect((await ui.find({ type: 'Text', text: /If I Had/ }))?.text).toBe('If I Had $1,000,000')
  await ui.unmount()
})

test('without the Spotify connector, the row says where to add it', async ($, on) => {
  const { clock } = engine(on, { content: [], isError: false }, true, 'missing')
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  // Past the startup wait: by now a connector would have joined.
  await clock.advance(STARTUP_GRACE_MS + 1_000)

  for (const surface of ['desktop', 'terminal'] as const) {
    const ui = await $.ui.mount(band(surface))
    expect((await ui.find({ type: 'Text', text: /connector/ }))?.text).toBe(
      'Now Playing needs the Spotify connector · add it at claude.ai → Settings → Connectors',
    )
    expect(await ui.find({ type: 'Button', key: 'retry' })).toBeTruthy()
    await expectLogo(ui, surface)
    await ui.unmount()
  }
})

test('with the connector turned off, the row asks to turn it on', async ($, on) => {
  engine(on, { content: [], isError: false }, true, 'off')
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount(band('desktop'))
  expect((await ui.find({ type: 'Text', text: /connector/ }))?.text).toBe(
    'Turn on the Spotify connector for this session to see Now Playing',
  )
  await ui.unmount()
})

// The person typing /now-playing at the prompt.
const TYPED = {
  command: 'now-playing',
  args: '',
  origin: { kind: 'composer' },
  presentation: { isFullscreen: false, columns: 80 },
} as const

test('/now-playing hides the row and shows it again', async ($, on) => {
  engine(on, { content: [{ type: 'text', text: PLAYING }], isError: false })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  expect((await $.command.run(TYPED)).text).toMatch(/hidden, here and in new sessions/)
  const hidden = await $.ui.mount(band('desktop'))
  expect(await hidden.find({ type: 'Text', text: /If I Had/ })).toBeFalsy()
  await hidden.unmount()

  expect((await $.command.run(TYPED)).text).toMatch(/shown/)
  const shown = await $.ui.mount(band('desktop'))
  expect(await shown.find({ type: 'Text', text: /If I Had/ })).toBeTruthy()
  await shown.unmount()
})

test('a row hidden in an earlier session stays hidden until /now-playing', async ($, on) => {
  const playing = { content: [{ type: 'text' as const, text: PLAYING }], isError: false }
  engine(on, playing, true, 'connected', { stored: { isHidden: true } })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const hidden = await $.ui.mount(band('desktop'))
  expect(await hidden.find({ type: 'Text', text: /If I Had/ })).toBeFalsy()
  await hidden.unmount()

  // Shown again, with the track filled in straight away.
  expect((await $.command.run(TYPED)).text).toMatch(/shown/)
  const shown = await $.ui.mount(band('desktop'))
  expect(await shown.find({ type: 'Text', text: /If I Had/ })).toBeTruthy()
  await shown.unmount()
})

const PLAYING_RESULT: McpToolResult = { content: [{ type: 'text', text: PLAYING }], isError: false }
const LATEST_URL =
  'https://raw.githubusercontent.com/dmchale/claude-now-playing/main/.claude-plugin/plugin.json'
const DAY_MS = 24 * 60 * 60 * 1000

test('a newer version on GitHub puts an update link in the row', async ($, on) => {
  const fetched: string[] = []
  const { clock } = engine(on, PLAYING_RESULT, true, 'connected', { installed: '0.3.0', published: '0.4.0', fetched })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.settle() // The check runs in the background after start.

  for (const surface of ['desktop', 'terminal'] as const) {
    const ui = await $.ui.mount(band(surface))
    const link = await ui.find({ type: 'Link' })
    expect(link?.props.label).toBe('Update available (0.4.0)')
    expect(link?.props.href).toBe('https://github.com/dmchale/claude-now-playing#updating')
    await ui.unmount()
  }
  expect(fetched).toEqual([LATEST_URL])
})

for (const [published, why] of [
  ['0.3.0', 'the same version'],
  ['0.2.9', 'an older version'],
  [null, 'no answer from GitHub'],
] as const) {
  test(`${why} on GitHub adds no update link`, async ($, on) => {
    const { clock } = engine(on, PLAYING_RESULT, true, 'connected', { installed: '0.3.0', published })
    await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
    await clock.settle()
    const ui = await $.ui.mount(band('desktop'))
    expect(await ui.find({ type: 'Text', text: /If I Had/ })).toBeTruthy()
    expect(await ui.find({ type: 'Link' })).toBeFalsy()
    await ui.unmount()
  })
}

test('GitHub is asked at most once a day, across sessions', async ($, on) => {
  const fetched: string[] = []
  const { clock } = engine(on, PLAYING_RESULT, true, 'connected', {
    installed: '0.3.0',
    published: '0.9.0', // What GitHub would say now; the stored answer stands.
    stored: { updateCheck: { checkedAt: 1_000 - DAY_MS / 2, latest: '0.4.0' } },
    fetched,
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.settle()

  const ui = await $.ui.mount(band('desktop'))
  expect((await ui.find({ type: 'Link' }))?.props.label).toBe('Update available (0.4.0)')
  await ui.unmount()
  expect(fetched).toEqual([])
})

test('no update check where Claude Code keeps to essential traffic', async ($, on) => {
  const fetched: string[] = []
  const { clock } = engine(on, PLAYING_RESULT, true, 'connected', {
    installed: '0.3.0',
    published: '0.4.0',
    env: { CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' },
    fetched,
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.settle()

  const ui = await $.ui.mount(band('desktop'))
  expect(await ui.find({ type: 'Link' })).toBeFalsy()
  await ui.unmount()
  expect(fetched).toEqual([])
})

test('a track Spotify restricts says so instead of showing the error', async ($, on) => {
  engine(on, { content: [{ type: 'text', text: RESTRICTED }], isError: true })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  for (const surface of ['desktop', 'terminal'] as const) {
    const ui = await $.ui.mount(band(surface))
    expect((await ui.find({ type: 'Text', text: /Spotify/ }))?.text).toBe(
      "Spotify isn't allowed to tell us what's playing ·",
    )
    await expectLogo(ui, surface)
    const link = await ui.find({ type: 'Link' })
    expect(link?.props.href).toBe('https://support.spotify.com/article/suggest-feature/')
    expect(link?.props.label).toBe('let them know this makes you sad')
    await ui.unmount()
  }
})

test('nothing playing leaves the row out', async ($, on) => {
  engine(on, { content: [{ type: 'text', text: '{}' }], isError: false })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount(band('desktop'))
  expect(await ui.find({ type: 'Text', text: /Spotify|♫/ })).toBeFalsy()
  expect(await ui.find({ type: 'Svg' })).toBeFalsy()
  await ui.unmount()
})
