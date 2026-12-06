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

/**
 * Stands in for the engine and Spotify's connector, answering with `answer`,
 * on a local Windows machine where `hasApp` says whether Spotify's app is
 * installed. Returns the commands the mod ran on that machine.
 */
function engine(
  on: On,
  answer: McpToolResult,
  hasApp = true,
  connector: 'connected' | 'missing' | 'off' = 'connected',
  stored: Record<string, unknown> = {},
) {
  const ran: string[][] = []
  mock.clock(on, { now: 1_000 })
  mock.store(on, stored)
  on('command.register', () => ({ value: { command: 'now-playing' } }))
  on('ui.panes', () => ({ value: [] }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.info', () => ({
    value: { transcriptPath: '/t.jsonl', platform: 'windows', isHosted: false },
  }))
  on('tool.list', () => ({ value: [] }))
  on('mcp.connect', (_, e) => ({
    value:
      connector === 'connected'
        ? { isConnected: true, server: e.server }
        : connector === 'off'
          ? { isConnected: false, reason: 'disabled', message: 'The server is turned off.' }
          : { isConnected: false, reason: 'unlisted', message: 'No such server.' },
  }))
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
  return ran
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
  const ran = engine(on, { content: [{ type: 'text', text: PLAYING }], isError: false })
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
  const ran = engine(on, { content: [{ type: 'text', text: PLAYING }], isError: false }, false)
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

test('without the Spotify connector, the row says where to add it', async ($, on) => {
  engine(on, { content: [], isError: false }, true, 'missing')
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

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
  engine(on, playing, true, 'connected', { isHidden: true })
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
