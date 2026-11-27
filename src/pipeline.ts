import type { Config } from "./config";
import { AuditTrail, newRunId } from "./audit";
import { GitHubClient, type PrInfo } from "./github";
import { checkAction, killSwitchEngaged } from "./safety";
import { triageCommentBody, triagePr } from "./triage";

/**
 * The pipeline: one PR event in, triage out.
 * Idempotent: the same PR+SHA is never processed twice in this process.
 * Day 2 adds: review (inline comments from the diff) and CI diagnosis.
 */

export interface PipelineContext {
  cfg: Config;
  github: GitHubClient | null; // null in demo/dry-run mode (no GitHub writes)
  audit: AuditTrail;
}

export class Dedupe {
  private readonly seen = new Set<string>();

  key(repo: string, prNumber: number, sha: string): string {
    return `${repo}#${prNumber}@${sha}`;
  }

  /** True when this PR+SHA was already processed (skip it). */
  check(repo: string, prNumber: number, sha: string): boolean {
    const k = this.key(repo, prNumber, sha);
    if (this.seen.has(k)) return true;
    this.seen.add(k);
    return false;
  }
}

export interface TriageOutcome {
  runId: string;
  prNumber: number;
  sha: string;
  skipped: boolean;
  skipReason?: string;
  labels?: string[];
  priority?: string;
  commentId?: number;
}

/** Process one pull request: triage -> labels -> summary comment. */
export async function processPullRequest(
  ctx: PipelineContext,
  dedupe: Dedupe,
  pr: PrInfo,
  repo: string,
): Promise<TriageOutcome> {
  const { cfg, github, audit } = ctx;
  const runId = audit.id;

  audit.record("run.start", { event: "pull_request", action: "triage" }, { repo, pr: pr.number, sha: pr.headSha });

  if (killSwitchEngaged(cfg)) {
    audit.record("action.blocked", { reason: "kill-switch engaged" }, { repo, pr: pr.number, sha: pr.headSha });
    audit.record("run.end", { outcome: "blocked", reason: "kill-switch" }, { repo, pr: pr.number, sha: pr.headSha });
    return { runId, prNumber: pr.number, sha: pr.headSha, skipped: true, skipReason: "kill-switch engaged" };
  }

  if (dedupe.check(repo, pr.number, pr.headSha)) {
    audit.record("event.deduped", { key: dedupe.key(repo, pr.number, pr.headSha) }, { repo, pr: pr.number, sha: pr.headSha });
    audit.record("run.end", { outcome: "deduped" }, { repo, pr: pr.number, sha: pr.headSha });
    return { runId, prNumber: pr.number, sha: pr.headSha, skipped: true, skipReason: "already processed (PR+SHA)" };
  }

  const triage = await triagePr(cfg, pr);
  audit.record(
    "triage.decision",
    { labels: triage.labels, priority: triage.priority, source: triage.source, inputSanitised: triage.inputSanitised },
    { repo, pr: pr.number, sha: pr.headSha },
  );

  let commentId: number | undefined;
  if (github) {
    const commentsUsed = await github.countOwnComments(pr.number).catch(() => 0);

    const labelCheck = checkAction(cfg, "add-labels");
    if (labelCheck.allowed) {
      audit.record("action.attempt", { action: "add-labels", labels: triage.labels }, { repo, pr: pr.number, sha: pr.headSha });
      try {
        await github.addLabels(pr.number, triage.labels);
        audit.record("action.result", { action: "add-labels", ok: true }, { repo, pr: pr.number, sha: pr.headSha });
      } catch (err) {
        audit.record("action.result", { action: "add-labels", ok: false, error: String(err) }, { repo, pr: pr.number, sha: pr.headSha });
      }
    } else {
      audit.record("action.blocked", { action: "add-labels", reason: labelCheck.reason }, { repo, pr: pr.number, sha: pr.headSha });
    }

    const commentCheck = checkAction(cfg, "post-comment", { commentsUsed });
    if (commentCheck.allowed) {
      audit.record("action.attempt", { action: "post-comment" }, { repo, pr: pr.number, sha: pr.headSha });
      try {
        commentId = await github.postComment(pr.number, triageCommentBody(pr, triage));
        audit.record("action.result", { action: "post-comment", ok: true, commentId }, { repo, pr: pr.number, sha: pr.headSha });
      } catch (err) {
        audit.record("action.result", { action: "post-comment", ok: false, error: String(err) }, { repo, pr: pr.number, sha: pr.headSha });
      }
    } else {
      audit.record("action.blocked", { action: "post-comment", reason: commentCheck.reason }, { repo, pr: pr.number, sha: pr.headSha });
    }
  }

  audit.record("run.end", { outcome: "done", labels: triage.labels, priority: triage.priority }, { repo, pr: pr.number, sha: pr.headSha });
  return { runId, prNumber: pr.number, sha: pr.headSha, skipped: false, labels: triage.labels, priority: triage.priority, commentId };
}

/** Helper for demo/CLI: build a fresh audit trail for one run. */
export function newAudit(cfg: Config): AuditTrail {
  return new AuditTrail(cfg.traceDir, newRunId());
}
