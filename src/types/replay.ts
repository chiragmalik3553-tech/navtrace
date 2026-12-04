import type { BrowserState } from './browser'
import type { NavigationEvent } from './events'
import type { NavigationGraph } from './graph'

/**
 * A replayable session record. Plain JSON-compatible data: it survives
 * JSON.stringify/JSON.parse unchanged. Sessions returned by captureSession
 * are deep-frozen.
 */
export interface ReplaySession {
  format: 'navtrace.replay-session'
  /** Version of this record layout. */
  formatVersion: number
  /** Version of the command semantics the events were recorded under. */
  semanticsVersion: number
  /** The complete state before the first event (event 0). */
  initialState: BrowserState
  initialStateDigest: string
  /** Must equal events.length; guards against truncated records. */
  eventCount: number
  /** eventDigest of the last event, or initialStateDigest if there are no events. */
  finalEventDigest: string
  events: NavigationEvent[]
}

export type ReplayFailureCode =
  /** Not a session record, or a required header field is missing or mistyped. */
  | 'INVALID_SESSION'
  | 'UNSUPPORTED_VERSION'
  /** eventCount or finalEventDigest does not match the events present. */
  | 'INCOMPLETE_SESSION'
  | 'INVALID_INITIAL_STATE'
  | 'INITIAL_DIGEST_MISMATCH'
  /** The requested timeline position is not an integer in [0, eventCount]. */
  | 'INVALID_POSITION'
  /** An event record is missing fields or has fields of the wrong type. */
  | 'INVALID_EVENT'
  /** The event's command is not JSON data in the engine's canonical logged form. */
  | 'UNSUPPORTED_COMMAND_REPRESENTATION'
  /** The event's seq is not the next sequence number: an event is missing, duplicated or out of order. */
  | 'SEQUENCE_MISMATCH'
  /** The command does not match its recorded commandDigest. */
  | 'COMMAND_MODIFIED'
  | 'STATE_DIGEST_BEFORE_MISMATCH'
  | 'COMMAND_TYPE_MISMATCH'
  | 'TAB_MISMATCH'
  | 'OUTCOME_MISMATCH'
  | 'VALIDATION_MISMATCH'
  | 'STATE_DIGEST_AFTER_MISMATCH'
  /** Every compared field matches, but the chained event digest does not. */
  | 'EVENT_DIGEST_MISMATCH'

export interface ReplayFailure {
  code: ReplayFailureCode
  message: string
  /** Position (= seq) of the first failing event, or null for session-level failures. */
  position: number | null
  /** Highest position whose state was fully verified before the failure (0 = initial state only). */
  lastVerifiedPosition: number
  /** What the record or sequence required (see docs/REPLAY.md for each code). */
  expected?: unknown
  /** What verification found. */
  actual?: unknown
  /** For event content mismatches: every differing field, in check order. */
  differences?: string[]
}

export type ReplayResult =
  | {
      ok: true
      /** Number of events applied: 0 = initial state, N = after the first N events. */
      position: number
      eventCount: number
      /** Deep-frozen reconstructed state at `position`. */
      state: BrowserState
      stateDigest: string
      /** eventDigest of the event at `position` (initial state digest at 0). */
      eventDigest: string
    }
  | { ok: false; failure: ReplayFailure }

export type HistoricalGraphResult =
  | { ok: true; position: number; graph: NavigationGraph | null }
  | { ok: false; failure: ReplayFailure }

export interface TimelineOptions {
  /**
   * Store a checkpoint every this many events (positive integer). Default:
   * ceil(eventCount / (maxCheckpoints - 1)), clamped to 10..100, so the
   * default budget covers the whole session when it has at most
   * 100 × (maxCheckpoints - 1) events.
   */
  checkpointInterval?: number
  /** Maximum stored checkpoints, including position 0 (positive integer). Default 64. */
  maxCheckpoints?: number
}

/** How the most recent query of a timeline was served. */
export interface ReplayStats {
  /** Position of the checkpoint the replay started from. */
  startPosition: number
  eventsReplayed: number
}
