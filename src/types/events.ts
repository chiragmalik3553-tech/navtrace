import type { TabId } from './browser'
import type { BranchId } from './history'

export type CommandType =
  | 'VISIT'
  | 'BACK'
  | 'FORWARD'
  | 'OPEN_TAB'
  | 'CLOSE_TAB'
  | 'SWITCH_TAB'
  | 'NEXT_TAB'
  | 'PREVIOUS_TAB'
  | 'RESTORE_BRANCH'

export type Command =
  | { type: 'VISIT'; url: string }
  | { type: 'BACK' }
  | { type: 'FORWARD' }
  | { type: 'OPEN_TAB'; url?: string }
  | { type: 'CLOSE_TAB'; tabId?: TabId }
  | { type: 'SWITCH_TAB'; tabId: TabId }
  | { type: 'NEXT_TAB' }
  | { type: 'PREVIOUS_TAB' }
  /** Makes an archived branch of the active tab the active path (see docs/FEATURES.md). */
  | { type: 'RESTORE_BRANCH'; branchId: BranchId }

/** applied: state changed. noop: valid command with nothing to do. rejected: state unchanged because of an error. */
export type Outcome = 'applied' | 'noop' | 'rejected'

export type NoopReason =
  | 'BACK_STACK_EMPTY'
  | 'FORWARD_STACK_EMPTY'
  | 'SAME_URL_AS_CURRENT'
  | 'TAB_ALREADY_ACTIVE'
  | 'SINGLE_TAB_CYCLE'

export type RejectionReason =
  /** The state passed in already violated structural invariants. */
  | 'CORRUPTED_STATE'
  /** The command is not an object or has no string `type`. */
  | 'MALFORMED_COMMAND'
  | 'UNKNOWN_COMMAND_TYPE'
  | 'INVALID_URL'
  /** The tab ID is not of the form `tab-<positive integer>`. */
  | 'INVALID_TAB_ID'
  /** The tab ID is well-formed but no such tab is open. */
  | 'UNKNOWN_TAB'
  | 'CANNOT_CLOSE_LAST_TAB'
  /** The branch ID is not of the form `branch-<positive integer>`. */
  | 'INVALID_BRANCH_ID'
  /** The branch ID is well-formed but not in the archive (never created, consumed, or its tab was closed). */
  | 'UNKNOWN_BRANCH'
  /** The branch exists but belongs to a tab other than the active tab. */
  | 'BRANCH_NOT_IN_ACTIVE_TAB'
  /** The executed candidate failed structural or transition validation. */
  | 'INVARIANT_VIOLATION'
  /** The executor threw. */
  | 'EXECUTION_ERROR'

export type ReasonCode = NoopReason | RejectionReason

export type ViolationKind = 'structural' | 'transition'

export interface Violation {
  kind: ViolationKind
  code: string
  message: string
}

export interface ValidationReport {
  /** Result of validating the state the command was applied to. */
  preState: 'valid' | 'invalid'
  /** Result of validating the executed candidate; not-evaluated when nothing was executed. */
  candidate: 'valid' | 'invalid' | 'not-evaluated'
  violations: Violation[]
}

/** One audit-log record. Contains no timestamps or random values. */
export interface NavigationEvent {
  /** 1-based, contiguous, assigned in dispatch order. */
  seq: number
  /** The command type if recognizable, otherwise null. */
  commandType: CommandType | null
  /** JSON-safe copy of the command exactly as submitted (the replay input). */
  command: unknown
  tabs: {
    activeBefore: TabId | null
    /** The tab the command acted on (new tab for OPEN_TAB, closed tab for CLOSE_TAB, new active tab for cycling). */
    target: TabId | null
    activeAfter: TabId | null
  }
  outcome: Outcome
  reason: ReasonCode | null
  validation: ValidationReport
  /** Deterministic checksum of the logical state before and after the command. */
  stateDigestBefore: string
  stateDigestAfter: string
  /** Checksum of `command`, so a modified command payload can be identified on replay. */
  commandDigest: string
  /** Chained checksum over all other fields and the previous event's digest (see digest.ts). */
  eventDigest: string
}
