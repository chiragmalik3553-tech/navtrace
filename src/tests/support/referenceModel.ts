/**
 * Independent reference model for property-based testing. It shares no code
 * with the engine: tabs are an array, each history is an array with a
 * cursor, branches are array slices, identifiers come from the model's own
 * counters, and input validity is decided by membership in fixed input sets
 * rather than by the engine's parsers.
 */

export const VALID_URLS = ['https://a.test/', 'https://b.test/', 'https://c.test/', 'about:blank', 'https://a.test/?q=1']
/** Inputs the engine must normalize to a valid URL (trimmed). */
export const PADDED_URLS = ['  https://b.test/  ', '\thttps://c.test/']
export const INVALID_URLS: unknown[] = ['', '   ', 'not a url', 'https://bad host/', 42, null]

export const WELL_FORMED_TAB_IDS = Array.from({ length: 40 }, (_, i) => `tab-${i + 1}`)
export const MALFORMED_TAB_IDS: unknown[] = ['tab-0', 'tab-x', '', 'TAB-1', 'tab-01', 3]

export interface ModelEntry {
  id: string
  url: string
}

export interface ModelTab {
  id: string
  /** Linear history, oldest first. */
  history: ModelEntry[]
  index: number
}

export interface ModelBranch {
  id: string
  tabId: string
  fork: string
  replacedBy: string
  /** Discarded entries, nearest to the fork first. */
  entries: ModelEntry[]
}

export interface Model {
  tabs: ModelTab[]
  active: number
  archive: ModelBranch[]
  /** Parent of every stored entry (live and archived). */
  parents: Record<string, string | null>
  next: { tab: number; entry: number; branch: number }
}

export interface ModelResult {
  outcome: 'applied' | 'noop' | 'rejected'
  reason: string | null
}

export function initialModel(): Model {
  return {
    tabs: [{ id: 'tab-1', history: [{ id: 'entry-1', url: 'about:blank' }], index: 0 }],
    active: 0,
    archive: [],
    parents: { 'entry-1': null },
    next: { tab: 2, entry: 2, branch: 1 },
  }
}

function validUrl(input: unknown): string | null {
  if (typeof input !== 'string') return null
  const trimmed = input.trim()
  return VALID_URLS.includes(trimmed) && (trimmed === input || PADDED_URLS.includes(input)) ? trimmed : null
}

const applied: ModelResult = { outcome: 'applied', reason: null }
const noop = (reason: string): ModelResult => ({ outcome: 'noop', reason })
const rejected = (reason: string): ModelResult => ({ outcome: 'rejected', reason })

/** Locates a tab for CLOSE_TAB / SWITCH_TAB, or returns the rejection. */
function findTab(model: Model, tabId: unknown): number | ModelResult {
  if (!WELL_FORMED_TAB_IDS.includes(tabId as string)) return rejected('INVALID_TAB_ID')
  const index = model.tabs.findIndex((tab) => tab.id === tabId)
  return index === -1 ? rejected('UNKNOWN_TAB') : index
}

/** Applies a command to the model in place and returns the expected outcome. */
export function modelStep(model: Model, input: unknown): ModelResult {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return rejected('MALFORMED_COMMAND')
  const command = input as Record<string, unknown>
  if (typeof command.type !== 'string') return rejected('MALFORMED_COMMAND')
  const tab = model.tabs[model.active]!
  switch (command.type) {
    case 'VISIT': {
      const url = validUrl(command.url)
      if (url === null) return rejected('INVALID_URL')
      const current = tab.history[tab.index]!
      if (current.url === url) return noop('SAME_URL_AS_CURRENT')
      const entry = { id: `entry-${model.next.entry++}`, url }
      model.parents[entry.id] = current.id
      if (tab.index < tab.history.length - 1) {
        model.archive.push({
          id: `branch-${model.next.branch++}`,
          tabId: tab.id,
          fork: current.id,
          replacedBy: entry.id,
          entries: tab.history.slice(tab.index + 1),
        })
        tab.history = tab.history.slice(0, tab.index + 1)
      }
      tab.history.push(entry)
      tab.index = tab.history.length - 1
      return applied
    }
    case 'BACK':
      if (tab.index === 0) return noop('BACK_STACK_EMPTY')
      tab.index--
      return applied
    case 'FORWARD':
      if (tab.index === tab.history.length - 1) return noop('FORWARD_STACK_EMPTY')
      tab.index++
      return applied
    case 'OPEN_TAB': {
      const url = command.url === undefined ? 'about:blank' : validUrl(command.url)
      if (url === null) return rejected('INVALID_URL')
      const entry = { id: `entry-${model.next.entry++}`, url }
      model.parents[entry.id] = null
      model.tabs.push({ id: `tab-${model.next.tab++}`, history: [entry], index: 0 })
      model.active = model.tabs.length - 1
      return applied
    }
    case 'CLOSE_TAB': {
      const found = command.tabId === undefined ? model.active : findTab(model, command.tabId)
      if (typeof found !== 'number') return found
      if (model.tabs.length === 1) return rejected('CANNOT_CLOSE_LAST_TAB')
      const [closed] = model.tabs.splice(found, 1)
      const removed = [...closed!.history, ...model.archive.filter((b) => b.tabId === closed!.id).flatMap((b) => b.entries)]
      for (const entry of removed) delete model.parents[entry.id]
      model.archive = model.archive.filter((b) => b.tabId !== closed!.id)
      if (found === model.active) model.active = found === model.tabs.length ? found - 1 : found
      else if (found < model.active) model.active--
      return applied
    }
    case 'SWITCH_TAB': {
      const found = findTab(model, command.tabId)
      if (typeof found !== 'number') return found
      if (found === model.active) return noop('TAB_ALREADY_ACTIVE')
      model.active = found
      return applied
    }
    case 'NEXT_TAB':
    case 'PREVIOUS_TAB': {
      const n = model.tabs.length
      if (n === 1) return noop('SINGLE_TAB_CYCLE')
      model.active = (model.active + (command.type === 'NEXT_TAB' ? 1 : n - 1)) % n
      return applied
    }
    default:
      return rejected('UNKNOWN_COMMAND_TYPE')
  }
}
