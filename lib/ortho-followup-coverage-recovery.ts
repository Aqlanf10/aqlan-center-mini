import {
  parseFollowupCoverageCommand,
  type FollowupCoverageCommand,
  type FollowupCoverageRevision,
} from "./ortho-followup-coverage";

export interface FollowupCoverageJournalCommand {
  kind: "ortho-followup-coverage";
  key: string;
  original: string;
  payload: string;
}

export interface FollowupCoverageJournal {
  revision: number;
  command: FollowupCoverageJournalCommand | null;
}

export interface FollowupCoverageAttempt {
  actor: string;
  patientId: number;
  orthoCaseId: number;
  command: FollowupCoverageCommand;
}

const DB_NAME = "aqlan-ortho-followup-coverage-recovery";
const STORE_NAME = "case-commands";
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

const sameCommand = (value: unknown, expected: FollowupCoverageCommand) => {
  const parsed = parseFollowupCoverageCommand(value);
  return parsed !== null && JSON.stringify(parsed) === JSON.stringify(expected);
};

export function followupCoverageJournal(attempt: FollowupCoverageAttempt): FollowupCoverageJournalCommand {
  const original = JSON.stringify(attempt);
  return {
    kind: "ortho-followup-coverage",
    key: attempt.command.commandId,
    original,
    payload: original,
  };
}

export function restoreFollowupCoverage(
  command: FollowupCoverageJournalCommand,
  actor: string,
  patientId: number,
): FollowupCoverageAttempt | null {
  if (command.kind !== "ortho-followup-coverage" || command.original !== command.payload) return null;
  try {
    const value: unknown = JSON.parse(command.original);
    if (!record(value) || value.actor !== actor || value.patientId !== patientId || Object.keys(value).length !== 4) {
      return null;
    }
    const parsed = parseFollowupCoverageCommand(value.command);
    if (
      !parsed ||
      parsed.commandId !== command.key ||
      parsed.source.patientId !== patientId ||
      parsed.source.orthoCaseId !== value.orthoCaseId
    ) {
      return null;
    }
    const attempt: FollowupCoverageAttempt = {
      actor,
      patientId,
      orthoCaseId: parsed.source.orthoCaseId,
      command: parsed,
    };
    return followupCoverageJournal(attempt).original === command.original ? attempt : null;
  } catch {
    return null;
  }
}

/** A key alone is not proof: every immutable source/decision field must match. */
export function readFollowupCoverageReceipt(
  value: unknown,
  attempt: FollowupCoverageAttempt,
): FollowupCoverageRevision | null {
  if (!record(value) || !record(value.source)) return null;
  const c = attempt.command;
  const source = value.source;
  if (
    typeof value.id !== "string" ||
    !/^[1-9]\d{0,18}$/.test(value.id) ||
    !Number.isSafeInteger(value.version) ||
    (value.version as number) < 1 ||
    value.supersedesRevisionId !== c.expectedRevisionId ||
    (c.expectedRevisionId === null ? value.version !== 1 : value.version === 1) ||
    value.commandId !== c.commandId ||
    value.sourceFingerprint !== c.expectedSourceFingerprint ||
    value.decision !== c.decision ||
    value.reason !== c.reason ||
    value.createdBy !== attempt.actor ||
    typeof value.createdAt !== "string" ||
    !Number.isFinite(Date.parse(value.createdAt)) ||
    Object.entries(c.source).some(([key, id]) => source[key] !== id)
  ) {
    return null;
  }
  return value as unknown as FollowupCoverageRevision;
}

/** Only a status read's exact durable tombstone may retire a rejected command. */
export function isFollowupCoverageRejection(
  value: unknown,
  attempt: FollowupCoverageAttempt,
): boolean {
  if (!record(value) || value.state !== "rejected" || !record(value.rejection)) return false;
  const r = value.rejection;
  return (
    r.terminal === true &&
    r.commandId === attempt.command.commandId &&
    r.actor === attempt.actor &&
    r.patientId === attempt.patientId &&
    r.orthoCaseId === attempt.orthoCaseId &&
    ["source_changed", "stale_coverage", "case_closed"].includes(String(r.code)) &&
    typeof r.message === "string" &&
    r.message.trim().length > 0 &&
    typeof r.rejectedAt === "string" &&
    Number.isFinite(Date.parse(r.rejectedAt)) &&
    sameCommand(r.command, attempt.command)
  );
}

interface StoredRow extends FollowupCoverageJournal {
  scope: string;
  actor: string;
  patientId: number;
}

function openCoverageDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB unavailable"));
      return;
    }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE_NAME)) {
        req.result.createObjectStore(STORE_NAME, { keyPath: "scope" });
      }
    };
    req.onerror = () => reject(new Error("IndexedDB open failed"));
    req.onsuccess = () => resolve(req.result);
  });
}

function scopeKey(actor: string, patientId: number): string {
  return JSON.stringify([actor, patientId]);
}

export async function readCoverageJournal(scope: {
  actor: string;
  patientId: number;
}): Promise<FollowupCoverageJournal> {
  const db = await openCoverageDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).get(scopeKey(scope.actor, scope.patientId));
      req.onsuccess = () => {
        const row = req.result as StoredRow | undefined;
        resolve(row ? { revision: row.revision, command: row.command } : { revision: 0, command: null });
      };
      tx.onabort = () => reject(new Error("IndexedDB read aborted"));
      tx.onerror = () => reject(new Error("IndexedDB read failed"));
    });
  } finally {
    db.close();
  }
}

export async function readCoverageJournalsForActor(
  actor: string,
): Promise<Array<{ scope: { actor: string; patientId: number }; journal: FollowupCoverageJournal }>> {
  const db = await openCoverageDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => {
        const rows = (req.result as StoredRow[] | undefined) ?? [];
        resolve(
          rows
            .filter((r) => r.actor === actor && r.command !== null)
            .map((r) => ({
              scope: { actor: r.actor, patientId: r.patientId },
              journal: { revision: r.revision, command: r.command },
            })),
        );
      };
      tx.onabort = () => reject(new Error("IndexedDB list aborted"));
      tx.onerror = () => reject(new Error("IndexedDB list failed"));
    });
  } finally {
    db.close();
  }
}

export async function reserveCoverageCommand(
  scope: { actor: string; patientId: number },
  revision: number,
  command: FollowupCoverageJournalCommand,
): Promise<FollowupCoverageJournal> {
  const db = await openCoverageDb();
  try {
    return await new Promise((resolve, reject) => {
      const key = scopeKey(scope.actor, scope.patientId);
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      let next: StoredRow = { scope: key, actor: scope.actor, patientId: scope.patientId, revision, command };
      const req = store.get(key);
      req.onsuccess = () => {
        const existing = req.result as StoredRow | undefined;
        if (existing?.command) {
          next = existing;
          return;
        }
        const curRev = existing?.revision ?? 0;
        if (curRev !== revision) {
          tx.abort();
          return;
        }
        next = { scope: key, actor: scope.actor, patientId: scope.patientId, revision: curRev, command };
        store.put(next);
      };
      tx.oncomplete = () => resolve({ revision: next.revision, command: next.command });
      tx.onabort = () => reject(new Error("Coverage command reservation conflict"));
      tx.onerror = () => reject(new Error("Coverage command reservation failed"));
    });
  } finally {
    db.close();
  }
}

export async function acknowledgeCoverageCommand(
  scope: { actor: string; patientId: number },
  command: FollowupCoverageJournalCommand,
): Promise<FollowupCoverageJournal> {
  const db = await openCoverageDb();
  try {
    return await new Promise((resolve, reject) => {
      const key = scopeKey(scope.actor, scope.patientId);
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      let next: FollowupCoverageJournal = { revision: 0, command: null };
      const req = store.get(key);
      req.onsuccess = () => {
        const existing = req.result as StoredRow | undefined;
        if (!existing?.command || existing.command.original !== command.original) {
          next = existing ? { revision: existing.revision, command: existing.command } : { revision: 0, command: null };
          return;
        }
        const updated: StoredRow = {
          scope: key,
          actor: scope.actor,
          patientId: scope.patientId,
          revision: existing.revision + 1,
          command: null,
        };
        store.put(updated);
        next = { revision: updated.revision, command: null };
      };
      tx.oncomplete = () => resolve(next);
      tx.onabort = () => reject(new Error("Coverage command acknowledge aborted"));
      tx.onerror = () => reject(new Error("Coverage command acknowledge failed"));
    });
  } finally {
    db.close();
  }
}
