import type { IdCounters } from './browser'
import type { ReplayFailure, ReplaySession } from './replay'

/** How much of the parent history was verified when the fork was created. */
export type ForkVerification =
  /** Every parent event and the session footer verified. */
  | 'FULL_SESSION'
  /** Only the initial state and events 1..position verified; later parent events were not examined. */
  | 'PREFIX'

/** Where an alternative session came from. JSON-compatible; a claim until verified against its parent. */
export interface ForkLineage {
  format: 'navtrace.fork-lineage'
  version: 1
  /** Caller-provided instance identifier, or `fork-<fingerprint>` when derived (not unique: see idSource). */
  id: string
  idSource: 'CALLER' | 'DERIVED'
  label: string | null
  /** Deterministic content fingerprint of the fork point (independent of id and label). */
  fingerprint: string
  /** 1 for a fork of a root session; parent depth + 1 for a fork of an alternative. */
  depth: number
  parent: {
    /** The parent alternative's lineage id, a caller-supplied id for a root session, or null. */
    id: string | null
    initialStateDigest: string
    /** Fork position in the parent's timeline (0 = parent's initial state). */
    position: number
    /** The parent's eventDigest at `position` (its initial state digest at 0). */
    prefixEventDigest: string
    /** Events in the parent session when the fork was made. */
    eventCount: number
    verification: ForkVerification
    /** Highest parent position verified: eventCount for FULL_SESSION, position for PREFIX. */
    verifiedThrough: number
  }
  /** Digest of the fork state, which is the alternative's own initial state (event 0). */
  forkStateDigest: string
  /** Lineage of the parent when it was itself an alternative (nested forks), else null. */
  parentLineage: ForkLineage | null
}

/** A persisted alternative session: lineage plus an unchanged replay session record. */
export interface AlternativeSessionRecord {
  format: 'navtrace.alternative-session'
  formatVersion: 1
  lineage: ForkLineage
  session: ReplaySession
}

export interface ForkOptions {
  /** Fork position (0 … eventCount) or 'latest' (default). */
  position?: number | 'latest'
  /** Default FULL_SESSION. */
  verify?: ForkVerification
  /** Instance identifier for the alternative (1-200 characters). */
  id?: string
  label?: string
  /** Identifier to record for a root parent session (ignored for alternatives, which use their own id). */
  parentId?: string
}

export type ForkFailureCode = 'INVALID_OPTIONS' | 'INVALID_POSITION' | 'INVALID_LINEAGE' | 'SOURCE_UNVERIFIED'

export interface ForkFailure {
  code: ForkFailureCode
  message: string
  /** The replay failure when the source history could not be verified. */
  replayFailure?: ReplayFailure
  problems?: string[]
}

/** Identifier scope in comparisons: shared = inherited from the verified common ancestor. */
export type IdScope = 'shared' | 'left' | 'right'

export interface ScopedId {
  scope: IdScope
  id: string
}

export interface TabView {
  currentUrl: string
  currentEntry: ScopedId
  /** Active path, root first, including forward entries. */
  path: ScopedId[]
  pathUrls: string[]
  currentIndex: number
  backCount: number
  forwardCount: number
}

export interface TabComparison {
  tab: ScopedId
  presentIn: 'both' | 'left' | 'right'
  left: TabView | null
  right: TabView | null
  /** Same current entry by scoped identity (null unless present in both). */
  sameCurrentEntry: boolean | null
  /** Length of the common prefix of the two active paths by scoped identity (null unless present in both). */
  sharedPathLength: number | null
}

export interface EntrySummary {
  entry: ScopedId
  url: string
  tab: ScopedId
  parent: ScopedId | null
}

export interface SideSummary {
  /** Position compared (events applied in this side's own session). */
  position: number
  /** Events in this side's own (session-local) log. */
  eventCount: number
  stateDigest: string
  /** LIVE_ENGINE: state taken from an engine; REPLAY_VERIFIED: reconstructed and verified through `position`. */
  verification: 'LIVE_ENGINE' | 'REPLAY_VERIFIED'
  tabCount: number
  entryCount: number
  branchCount: number
  activeTab: ScopedId
  counters: IdCounters
  lineage: { id: string; depth: number; fingerprint: string } | null
}

export interface CommonAncestor {
  /** Which history the ancestor state was taken from. */
  source: 'left' | 'right' | `context:${number}`
  position: number
  stateDigest: string
  counters: IdCounters
}

/**
 * What establishes that the common history is genuinely shared ancestry:
 * SAME_SOURCE: both sides were given the same source object;
 * VERIFIED_LINEAGE: the sides' lineage chains meet in a history verified by content;
 * CLAIMED_COMMON_FORK: both lineages name the identical fork point and the fork states are content-equal
 *   (the parent itself was not supplied, so this rests on the lineage claims);
 * NOT_ESTABLISHED: only content is equal, which is not evidence of shared ancestry.
 */
export type AncestryEvidence = 'SAME_SOURCE' | 'VERIFIED_LINEAGE' | 'CLAIMED_COMMON_FORK' | 'NOT_ESTABLISHED'

export interface Relationship {
  /**
   * SHARED_HISTORY: a verified common history with established ancestry.
   * EQUIVALENT_CONTENT: a verified common content prefix without established ancestry.
   * UNRELATED: no verified common history.
   */
  kind: 'SHARED_HISTORY' | 'EQUIVALENT_CONTENT' | 'UNRELATED'
  /** CONTENT_PREFIX: identical verified start and shared events; LINEAGE: through verified fork anchors. */
  basis: 'CONTENT_PREFIX' | 'LINEAGE' | null
  ancestry: AncestryEvidence
  commonAncestor: CommonAncestor | null
  lineageEqual: boolean
  explanation: string
}

export interface SessionComparison {
  relationship: Relationship
  left: SideSummary
  right: SideSummary
  activeTab: { left: ScopedId; right: ScopedId; same: boolean }
  tabs: TabComparison[]
  entries: {
    shared: number
    /** Inherited entries no longer present on that side (e.g. their tab was closed after divergence). */
    removedOnLeft: ScopedId[]
    removedOnRight: ScopedId[]
    createdLeft: EntrySummary[]
    createdRight: EntrySummary[]
  }
  branches: {
    sharedUnchanged: string[]
    sharedChanged: string[]
    removedOnLeft: string[]
    removedOnRight: string[]
    createdLeft: ScopedId[]
    createdRight: ScopedId[]
  }
  /** Parent-child links of the entry trees, by scoped identity. */
  graph: { sharedEdges: number; leftOnlyEdges: number; rightOnlyEdges: number }
  /** Identity-free content view: current URLs of all open tabs. */
  currentUrls: { left: string[]; right: string[]; common: string[] }
}

