/**
 * JSON export and import of stored sessions. Pure: no IndexedDB access.
 * Imported text is only ever parsed with JSON.parse; nothing is evaluated.
 */
import type { ExportDocument, StorageError, StorageLimits, StoredSessionRecord } from '../types/storage'
import { buildRecord, checkStoredRecord, copyJson, isRecord, verifyRecordContent } from './records'

export const EXPORT_FORMAT = 'navtrace.export'
export const EXPORT_VERSION = 1
const DOCUMENT_KEYS = ['format', 'exportVersion', 'records']

/** An independently owned, JSON-compatible export document for the given records. */
export function buildExportDocument(records: readonly StoredSessionRecord[]): ExportDocument {
  return { format: EXPORT_FORMAT, exportVersion: EXPORT_VERSION, records: copyJson([...records]) }
}

export function serializeExport(document: ExportDocument): string {
  return JSON.stringify(document)
}

/**
 * Parses and fully verifies an import document before anything is
 * written: size limit, JSON syntax, exact envelope and record structure,
 * versions, duplicate IDs, per-record limits, lineage consistency and full
 * replay verification of every session. Returns canonical records (as
 * re-captured from the verified sessions) or the first error.
 */
export function parseImportDocument(json: unknown, limits: StorageLimits): { ok: true; records: StoredSessionRecord[] } | { ok: false; error: StorageError } {
  const fail = (error: StorageError) => ({ ok: false, error }) as const
  if (typeof json !== 'string') return fail({ code: 'INVALID_JSON', message: 'import input must be a JSON string' })
  if (json.length > limits.maxImportCharacters) {
    return fail({ code: 'INPUT_TOO_LARGE', message: `import is ${json.length} characters; the limit is ${limits.maxImportCharacters}` })
  }
  let document: unknown
  try {
    document = JSON.parse(json)
  } catch (error) {
    return fail({ code: 'INVALID_JSON', message: `malformed JSON: ${error instanceof Error ? error.message : String(error)}` })
  }
  if (!isRecord(document) || document.format !== EXPORT_FORMAT) return fail({ code: 'INVALID_DOCUMENT', message: `not a ${EXPORT_FORMAT} document` })
  if (document.exportVersion !== EXPORT_VERSION) {
    return fail({ code: 'UNSUPPORTED_EXPORT_VERSION', message: `exportVersion ${String(document.exportVersion)} is not supported (expected ${EXPORT_VERSION})` })
  }
  const unexpected = Object.keys(document).filter((key) => !DOCUMENT_KEYS.includes(key))
  if (unexpected.length > 0 || !Array.isArray(document.records)) {
    return fail({ code: 'INVALID_DOCUMENT', message: unexpected.length > 0 ? `unexpected properties: ${unexpected.join(', ')}` : 'records must be an array' })
  }
  const raw = document.records as unknown[]
  if (raw.length > limits.maxRecordsPerImport) {
    return fail({ code: 'LIMIT_EXCEEDED', message: `${raw.length} records exceed the limit of ${limits.maxRecordsPerImport}` })
  }

  const seen = new Set<string>()
  const records: StoredSessionRecord[] = []
  for (const [index, value] of raw.entries()) {
    const checked = checkStoredRecord(value, limits)
    if (!checked.ok) {
      const recordId = isRecord(value) && typeof value.id === 'string' ? value.id : undefined
      return fail({ code: checked.code, recordId, message: `record ${index}: ${checked.problems.join('; ')}`, details: checked.problems })
    }
    const record = checked.record
    if (seen.has(record.id)) return fail({ code: 'DUPLICATE_ID', recordId: record.id, message: `record ID ${record.id} appears more than once` })
    seen.add(record.id)
    const verified = verifyRecordContent(record)
    if (!verified.ok) return fail(verified.error)
    records.push(buildRecord(verified.content, record))
  }
  return { ok: true, records }
}
