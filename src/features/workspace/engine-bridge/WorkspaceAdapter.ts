import type {
  Command,
  CommandResult,
  CorruptionScenario,
  RecoveryRun,
  SaveResult,
  SessionComparison,
  SessionId,
  SessionMeta,
  SessionSnapshot,
  ValidationCheck,
  WorkspaceState,
} from './types';

/**
 * THE integration boundary.
 *
 * Every screen talks to the engine exclusively through this interface. The production
 * implementation is `EngineAdapter` (./EngineAdapter.ts), which calls the real NavTrace engine,
 * replay, recovery, what-if and IndexedDB modules and maps their results onto ./types.ts.
 * (The design handoff's in-memory PrototypeAdapter was not integrated.)
 *
 * Contract notes:
 * - getState() must return the SAME object reference until something changes
 *   (it backs React's useSyncExternalStore). Call subscribers after every change.
 * - execute() runs one transactional command. It must never throw for a rejected command —
 *   return an event with outcome 'REJECTED' instead.
 * - getStateAt() is read-only. It must not mutate the live session.
 * - Recovery runs operate on an isolated demonstration copy, never the live session.
 */
export interface WorkspaceAdapter {
  /** Human-readable adapter name, shown in Settings → About. */
  readonly label: string;
  readonly isPrototype: boolean;

  subscribe(listener: () => void): () => void;
  getState(): WorkspaceState;

  /* Navigation commands */
  execute(command: Command): CommandResult;
  /** Structural validation of the current live state. */
  validate(): ValidationCheck[];

  /* Time Machine (read-only) */
  getStateAt(position: number): Promise<SessionSnapshot>;

  /* What-if */
  fork(position: number, name: string, parentId?: SessionId): Promise<SessionMeta>;
  compare(aId: SessionId, bId: SessionId): Promise<SessionComparison>;

  /* Sessions (local persistence) */
  listSessions(): Promise<SessionMeta[]>;
  newSession(name: string): Promise<SessionMeta>;
  loadSession(id: SessionId): Promise<SessionMeta>;
  saveSession(): Promise<SaveResult>;
  saveSessionAsCopy(name: string): Promise<SessionMeta>;
  renameSession(id: SessionId, name: string): Promise<void>;
  deleteSession(id: SessionId): Promise<void>;
  importSession(json: string): Promise<SessionMeta>;
  exportSession(id: SessionId): Promise<string>;
  storageAvailable(): boolean;

  /* Recovery Lab */
  listScenarios(): CorruptionScenario[];
  runScenario(scenarioId: string): Promise<RecoveryRun>;
  approvePartialRecovery(runId: string): Promise<RecoveryRun>;
}
