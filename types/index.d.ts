export type Track = {
  title: string
  artists: string
  album?: string
  uri?: string
  url?: string
  durationMs?: number
  progressMs?: number
  isPlaying: boolean
  device?: string
  /** In the person's Spotify library, as the connector reported it. */
  isSaved?: boolean
}

/** `missing`: no Spotify connector in the session, or it is turned off. */
export type PlaybackStatus = 'loading' | 'playing' | 'idle' | 'auth' | 'missing' | 'error'

export type Playback = {
  status: PlaybackStatus
  track: Track | null
  /** What the connector said, when it was not a track we could read. */
  message?: string
  /** When this was fetched, by $.clock.now(). */
  fetchedAt: number
  isSaved?: boolean
  /** Something plays, but its rights holder keeps the details from the API. */
  isRestricted?: boolean
  /** An error saying Spotify is getting too many requests. */
  isBusy?: boolean
  /** After an error, when Spotify is asked again, by $.clock.now(). */
  retryAt?: number
}

declare module 'claude-code' {
  interface PluginState {
    'now-playing': {
      playback: Shaped<Playback>
      now: number
      isHidden: boolean
      /** Nobody has been here for a while: Spotify isn't being asked. */
      isAway: boolean
      /** A newer version on GitHub than the one running, or null. */
      newer: string | null
    }
  }
}
