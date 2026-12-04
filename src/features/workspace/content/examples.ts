/**
 * Example INPUTS for the workspace: URLs offered as clickable links in the
 * modeled page, the guided demo's pages and the starter session's command
 * script. Nothing here is a result. Every command below is dispatched to the
 * real NavTrace engine, which decides its outcome (applied, no-op or rejected).
 *
 * Adapted from the design handoff's prototype fixtures; the prototype adapter,
 * its simulation and its scenario list were not integrated.
 */
import type { Command } from '../engine-bridge/types';

const MDN = 'https://developer.mozilla.org/en-US/docs/Web/API';

/**
 * Starter session dispatched through the real engine when the workspace opens:
 * three tabs, archived branches, one rejected command (an invalid URL) and
 * one no-op. Tab ids are the engine's (`tab-1`, …).
 */
export const STARTER_SESSION: Command[] = [
  { type: 'VISIT', url: `${MDN}/History_API` },
  { type: 'VISIT', url: `${MDN}/History/pushState` },
  { type: 'VISIT', url: `${MDN}/Window/popstate_event` },
  { type: 'BACK' },
  { type: 'BACK' },
  { type: 'VISIT', url: `${MDN}/Navigation_API` },
  { type: 'OPEN_TAB' },
  { type: 'VISIT', url: 'https://github.com/xyflow/xyflow' },
  { type: 'VISIT', url: 'https://github.com/xyflow/xyflow/issues' },
  { type: 'VISIT', url: 'htp:/broken link' },
  { type: 'BACK' },
  { type: 'VISIT', url: 'https://github.com/xyflow/xyflow/releases' },
  { type: 'OPEN_TAB' },
  { type: 'VISIT', url: 'https://en.wikipedia.org/wiki/Linked_list' },
  { type: 'VISIT', url: 'https://en.wikipedia.org/wiki/Doubly_linked_list' },
  { type: 'PREVIOUS_TAB' },
  { type: 'FORWARD' },
  { type: 'SWITCH_TAB', tabId: 'tab-1' },
  { type: 'VISIT', url: `${MDN}/Navigation/navigate_event` },
  { type: 'BACK' },
];

/** Links offered inside the modeled page viewport, by domain. */
export const SITE_LINKS: Record<string, string[]> = {
  'developer.mozilla.org': [
    `${MDN}/History_API`,
    `${MDN}/History/pushState`,
    `${MDN}/History/replaceState`,
    `${MDN}/Navigation_API`,
    `${MDN}/Window/popstate_event`,
  ],
  'github.com': [
    'https://github.com/xyflow/xyflow',
    'https://github.com/xyflow/xyflow/issues',
    'https://github.com/xyflow/xyflow/releases',
    'https://github.com/lucide-icons/lucide',
  ],
  'en.wikipedia.org': [
    'https://en.wikipedia.org/wiki/Linked_list',
    'https://en.wikipedia.org/wiki/Doubly_linked_list',
    'https://en.wikipedia.org/wiki/Stack_(abstract_data_type)',
    'https://en.wikipedia.org/wiki/Hash_table',
  ],
  'html.spec.whatwg.org': ['https://html.spec.whatwg.org/multipage/nav-history-apis.html'],
};

export const NEW_TAB_SUGGESTIONS = [
  `${MDN}/History_API`,
  'https://github.com/xyflow/xyflow',
  'https://en.wikipedia.org/wiki/Stack_(abstract_data_type)',
  'https://news.ycombinator.com',
];

/** Guided demo pages. */
export const DEMO_PAGES = {
  a: 'https://en.wikipedia.org/wiki/Stack_(abstract_data_type)',
  b: 'https://en.wikipedia.org/wiki/Linked_list',
  c: 'https://en.wikipedia.org/wiki/Doubly_linked_list',
  d: 'https://en.wikipedia.org/wiki/Hash_table',
  e: 'https://en.wikipedia.org/wiki/Tree_(data_structure)',
};
