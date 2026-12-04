/**
 * Deterministic benchmark workloads. A seeded PRNG (mulberry32) chooses
 * commands; branch and tab targets are read from the engine's current state,
 * so the same seed and length always produce the same command sequence and
 * the same session (the final event digest identifies it).
 *
 * Benchmark-only code: it uses public engine APIs and is not part of the
 * engine. Nothing here calls Math.random or the clock.
 */
import { NavigationEngine } from '../engine/engine'
import type { BrowserState } from '../types/browser'

export type WorkloadKind = 'mixed' | 'deep'

/** mulberry32: small, fast, deterministic 32-bit PRNG. */
export function prng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const SITES = ['news', 'docs', 'shop', 'mail', 'wiki', 'video', 'maps', 'bank', 'blog', 'forum', 'search', 'music']

function url(random: () => number): string {
  const site = SITES[Math.floor(random() * SITES.length)]!
  return `https://${site}.example/${Math.floor(random() * 40)}`
}

function tabIds(state: BrowserState): string[] {
  return state.tabs.buckets.flat().map((entry) => entry.key).sort()
}

function currentUrl(state: BrowserState): string {
  const tab = state.tabs.buckets.flat().find((entry) => entry.key === state.activeTabId)!.value
  return state.entries.buckets.flat().find((entry) => entry.key === tab.history.current)!.value.url
}

/**
 * Next command of the `mixed` workload: repeated navigation, back/forward,
 * several tabs opened, switched, cycled and closed, branch restoration, and
 * a share of rejected and no-op commands.
 */
function mixedCommand(state: BrowserState, random: () => number): unknown {
  const r = random() * 100
  const tabs = tabIds(state)
  if (r < 38) return { type: 'VISIT', url: url(random) }
  if (r < 52) return { type: 'BACK' }
  if (r < 61) return { type: 'FORWARD' }
  if (r < 66) return tabs.length < 8 ? { type: 'OPEN_TAB', url: url(random) } : { type: 'NEXT_TAB' }
  if (r < 68) {
    const others = tabs.filter((id) => id !== state.activeTabId)
    return others.length > 2 ? { type: 'CLOSE_TAB', tabId: others[Math.floor(random() * others.length)] } : { type: 'PREVIOUS_TAB' }
  }
  if (r < 73) return { type: 'SWITCH_TAB', tabId: tabs[Math.floor(random() * tabs.length)] }
  if (r < 80) return { type: random() < 0.5 ? 'NEXT_TAB' : 'PREVIOUS_TAB' }
  if (r < 88) {
    const own = state.archive.filter((branch) => branch.tabId === state.activeTabId)
    return own.length > 0 ? { type: 'RESTORE_BRANCH', branchId: own[Math.floor(random() * own.length)]!.id } : { type: 'BACK' }
  }
  if (r < 94) {
    // Rejected: invalid URL, unknown tab, unknown branch, malformed input.
    const pick = Math.floor(random() * 4)
    if (pick === 0) return { type: 'VISIT', url: 'not a url' }
    if (pick === 1) return { type: 'SWITCH_TAB', tabId: 'tab-9999' }
    if (pick === 2) return { type: 'RESTORE_BRANCH', branchId: 'branch-9999' }
    return { type: 'RELOAD' }
  }
  // No-op: same URL as current, or a tab switch to the active tab.
  return random() < 0.5 ? { type: 'VISIT', url: currentUrl(state) } : { type: 'SWITCH_TAB', tabId: state.activeTabId }
}

/**
 * Next command of the `deep` workload: one long-lived tab whose history
 * and branch archive only grow (no tab closes), the worst case for the
 * per-command cost, which is proportional to state size.
 */
function deepCommand(state: BrowserState, random: () => number): unknown {
  const r = random() * 100
  if (r < 60) return { type: 'VISIT', url: url(random) }
  if (r < 80) return { type: 'BACK' }
  if (r < 90) return { type: 'FORWARD' }
  const own = state.archive.filter((branch) => branch.tabId === state.activeTabId)
  return own.length > 0 ? { type: 'RESTORE_BRANCH', branchId: own[Math.floor(random() * own.length)]!.id } : { type: 'BACK' }
}

export interface Workload {
  kind: WorkloadKind
  seed: number
  /** The commands, in dispatch order (resolved against the engine as it ran). */
  commands: readonly unknown[]
  /** Engine that executed exactly `commands`. */
  engine: NavigationEngine
}

/** Generates `length` commands of the given kind by driving a fresh engine (extending `engine` if given). */
export function generateWorkload(kind: WorkloadKind, length: number, seed: number, engine: NavigationEngine = new NavigationEngine()): Workload {
  const random = prng(seed)
  const next = kind === 'mixed' ? mixedCommand : deepCommand
  const commands: unknown[] = []
  for (let i = 0; i < length; i++) {
    const command = next(engine.state, random)
    commands.push(command)
    engine.dispatch(command)
  }
  return { kind, seed, commands, engine }
}

/** Shape of a workload's final state, reported next to its timings. */
export function describeState(state: BrowserState): { tabs: number; entries: number; branches: number } {
  return { tabs: state.tabs.size, entries: state.entries.size, branches: state.archive.length }
}
