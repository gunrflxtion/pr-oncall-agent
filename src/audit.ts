import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

export type AuditEventType =
  | "run.start"
  | "run.end"
  | "event.received"
  | "event.deduped"
  | "triage.decision"
  | "review.decision"
  | "diagnosis.decision"
  | "action.attempt"
  | "action.result"
  | "action.blocked"
  | "llm.call"
  | "llm.fallback"
  | "error";

export interface AuditEvent {
  ts: string;
  runId: string;
  type: AuditEventType;
  repo: string;
  pr: number | null;
  sha: string | null;
  detail: Record<string, unknown>;
}

let runCounter = 0;

/** Unique id per pipeline run, e.g. "run-20261128-010512-001". */
export function newRunId(): string {
  runCounter += 1;
  const stamp = new Date()
    .toISOString()
    .replace(/[-:T.Z]/g, "")
    .slice(0, 14);
  return `run-${stamp}-${String(runCounter).padStart(3, "0")}`;
}

export class AuditTrail {
  private readonly dir: string;
  private readonly runId: string;

  constructor(traceDir: string, runId: string) {
    this.dir = traceDir;
    this.runId = runId;
    mkdirSync(this.dir, { recursive: true });
  }

  get id(): string {
    return this.runId;
  }

  /** Append one JSONL event. Never throws: a broken trace must not kill a run. */
  record(
    type: AuditEventType,
    detail: Record<string, unknown>,
    opts: { repo?: string; pr?: number | null; sha?: string | null } = {},
  ): void {
    const event: AuditEvent = {
      ts: new Date().toISOString(),
      runId: this.runId,
      type,
      repo: opts.repo ?? "",
      pr: opts.pr ?? null,
      sha: opts.sha ?? null,
      detail,
    };
    try {
      appendFileSync(
        join(this.dir, `${this.runId}.jsonl`),
        JSON.stringify(event) + "\n",
      );
    } catch (err) {
      // Trace failure is itself worth a stderr note, never a crash.
      console.error(`[audit] failed to write trace: ${String(err)}`);
    }
  }
}
