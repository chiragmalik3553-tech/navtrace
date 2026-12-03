import type { NavigationEngine } from '../engine/engine'
import type { BrowserState } from './browser'
import type { Violation } from './events'
import type { ReplayFailure } from './replay'

/**
 * HEALTHY: the session verifies completely and the supplied current state (if any) equals the verified state.
 * FULLY_RECOVERED: the session verifies completely, the supplied current state is damaged or diverged, and
 *   the verified final state is available as its replacement. Not yet a live engine: see resumeRecovered.
 * PARTIAL_RECOVERY_AVAILABLE: only a prefix of the session verifies, or every event verifies but the footer
 *   is inconsistent. A continuation needs explicit approval (acceptPartialRecovery).
 * UNRECOVERABLE: the format, version, initial state or initial digest cannot be verified; nothing is trusted.
 */
export type RecoveryStatus = 'HEALTHY' | 'FULLY_RECOVERED' | 'PARTIAL_RECOVERY_AVAILABLE' | 'UNRECOVERABLE'

/** Where the problem was found. */
export type FailureScope =
  /** The supplied current-state snapshot (the session itself verified). */
  | 'CURRENT_STATE'
  /** A recorded event failed verification. */
  | 'EVENT'
  /** Footer metadata (eventCount, finalEventDigest) is inconsistent; every present event verified. */
  | 'ENVELOPE'
  /** The initial state is invalid or does not match its digest. */
  | 'INITIAL_STATE'
  /** Not a session record, a missing header field, or an unsupported version. */
  | 'SESSION_FORMAT'

export type RecoveryOption = 'RESUME_SESSION' | 'ACCEPT_VERIFIED_PREFIX'

/** Categories of structural violations found in a current-state snapshot. */
export type CorruptionKind =
  | 'TAB_LINKS'
  | 'ACTIVE_TAB'
  | 'ENTRIES'
  | 'HISTORY'
  | 'ANCESTRY'
  | 'NAVIGATION_CYCLE'
  | 'BRANCHES'
  | 'COUNTERS'
  | 'STRUCTURE'

export interface RecoveryFailure {
  scope: FailureScope
  /** A ReplayFailureCode, or STRUCTURALLY_INVALID / DIVERGED_FROM_HISTORY for CURRENT_STATE. */
  code: string
  message: string
  /** Failing event position, or null when not event-specific. */
  position: number | null
}

export interface SessionAssessment {
  eventsPresent: number
  verifiedEvents: number
  lastVerifiedPosition: number
  unverifiedEvents: number
  firstFailingPosition: number | null
  /** The replay failure that stopped verification (event or session level), or null. */
  replayFailure: ReplayFailure | null
  /** Footer inconsistency, reported separately from event failures. */
  footerFailure: ReplayFailure | null
}

export interface CurrentStateAssessment {
  supplied: boolean
  /** Structural violations of the snapshot, from the engine's validator. */
  structuralViolations: Violation[]
  corruptionKinds: CorruptionKind[]
  /** Whether the snapshot equals the verified state (null if no snapshot or nothing verified). */
  matchesVerifiedState: boolean | null
  /** Parts of the snapshot that differ from the verified state, compared field by field. */
  differences: string[]
}

/** Deterministic, JSON-compatible recovery audit report. No timestamps or random IDs. */
export interface RecoveryReport {
  status: RecoveryStatus
  failure: RecoveryFailure | null
  session: SessionAssessment
  currentState: CurrentStateAssessment
  /** True when resuming keeps every recorded event. */
  historyPreserved: boolean
  requiresApproval: boolean
  options: RecoveryOption[]
  decisions: string[]
  limitations: string[]
}

/** An event that was not verified, kept as an independent copy of the original record. */
export interface UnverifiedEvent {
  /** Index in the original record's events array. */
  index: number
  /** Deep-frozen JSON copy of the record, or null when the record is not JSON data. */
  record: unknown
  representable: boolean
}

export interface RecoveryResult {
  status: RecoveryStatus
  report: RecoveryReport
  /** Verified final state (HEALTHY, FULLY_RECOVERED), verified prefix state (PARTIAL), or null. */
  verifiedState: BrowserState | null
  verifiedPosition: number
  unverifiedEvents: readonly UnverifiedEvent[]
}

export interface PartialRecoveryApproval {
  /** Must be exactly true. */
  acceptHistoryLoss: true
  /** Must restate the reviewed result's verifiedPosition. */
  verifiedPosition: number
}

export interface AcceptedPartialRecovery {
  /** A live engine continuing the verified prefix: events 1..verifiedPosition, next seq verifiedPosition + 1. */
  engine: NavigationEngine
  report: RecoveryReport
  /** The events not carried into the continuation, unmodified. */
  unverifiedEvents: readonly UnverifiedEvent[]
}
