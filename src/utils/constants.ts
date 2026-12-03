/** URL given to a tab opened without an explicit URL. */
export const NEW_TAB_URL = 'about:blank'

/** Upper bound on accepted URL length (after trimming). */
export const MAX_URL_LENGTH = 2048

/** Bucket count of a newly created hash map. Must be a positive integer. */
export const HASH_MAP_INITIAL_CAPACITY = 8

/** The hash map doubles its bucket count when size / capacity exceeds this. */
export const HASH_MAP_MAX_LOAD_FACTOR = 0.75
