import type { Config } from "./config";
import { AuditTrail, newRunId } from "./audit";
import { GitHubClient, type PrInfo } from "./github";
import { diagnoseCiLog, diagnosisCommentBody } from "./diagnose";
import { reviewCommentBody, reviewPr } from "./review";
import { checkAction, killSwitchEngaged } from "./safety";
import { triageCommentBody, triagePr } from "./triage";

/**
 * The pipeline: one PR event in, triage + review out; one failed check in, diagnosis out.
 * Idempotent: the same PR+SHA (or check run) is never processed twice in this process.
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

  /** True when this raw key was already processed (skip it). Used for check runs. */
  checkRaw(key: string): boolean {
    if (this.seen.has(key)) return true;
    this.seen.add(key);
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
  reviewFindings?: number;
  reviewPosted?: number;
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
  let reviewFindings = 0;
  let reviewPosted = 0;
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

    // Review: fetch the diff, review it, post inline comments for real findings.
    // The review summary comment is posted only when nothing was posted inline.
    let commentsPosted = commentId ? 1 : 0;
    try {
      const diff = await github.getDiff(pr.number);
      const review = await reviewPr(cfg, pr, diff);
      reviewFindings = review.findings.length;
      audit.record(
        "review.decision",
        { findings: reviewFindings, source: review.source, inputSanitised: review.inputSanitised },
        { repo, pr: pr.number, sha: pr.headSha },
      );
      for (const finding of review.findings) {
        const used = commentsUsed + commentsPosted;
        if (used >= cfg.maxCommentsPerPr) {
          audit.record("action.blocked", { action: "post-review-comment", reason: `comment cap reached (${used}/${cfg.maxCommentsPerPr} per PR)` }, { repo, pr: pr.number, sha: pr.headSha });
          break;
        }
        const check = checkAction(cfg, "post-review-comment", { commentsUsed: used });
        if (!check.allowed) {
          audit.record("action.blocked", { action: "post-review-comment", reason: check.reason }, { repo, pr: pr.number, sha: pr.headSha });
          break;
        }
        audit.record("action.attempt", { action: "post-review-comment", path: finding.path, line: finding.line }, { repo, pr: pr.number, sha: pr.headSha });
        try {
          await github.postReviewComment(pr.number, pr.headSha, finding.path, finding.line, `- **${finding.severity}** — ${finding.message}`);
          reviewPosted += 1;
          commentsPosted += 1;
          audit.record("action.result", { action: "post-review-comment", ok: true, path: finding.path, line: finding.line }, { repo, pr: pr.number, sha: pr.headSha });
        } catch (err) {
          audit.record("action.result", { action: "post-review-comment", ok: false, error: String(err) }, { repo, pr: pr.number, sha: pr.headSha });
        }
      }
      if (reviewPosted === 0 && reviewFindings > 0) {
        // Findings existed but no inline comment went out (cap/kill switch):
        // leave the summary as the record instead of dropping the review.
        const used = commentsUsed + commentsPosted;
        const summaryCheck = checkAction(cfg, "post-comment", { commentsUsed: used });
        if (summaryCheck.allowed) {
          audit.record("action.attempt", { action: "post-comment", note: "review-summary" }, { repo, pr: pr.number, sha: pr.headSha });
          try {
            await github.postComment(pr.number, reviewCommentBody(pr, review));
            commentsPosted += 1;
            audit.record("action.result", { action: "post-comment", ok: true, note: "review-summary" }, { repo, pr: pr.number, sha: pr.headSha });
          } catch (err) {
            audit.record("action.result", { action: "post-comment", ok: false, error: String(err) }, { repo, pr: pr.number, sha: pr.headSha });
          }
        } else {
          audit.record("action.blocked", { action: "post-comment", reason: summaryCheck.reason, note: "review-summary" }, { repo, pr: pr.number, sha: pr.headSha });
        }
      }
    } catch (err) {
      audit.record("error", { error: String(err), stage: "review" }, { repo, pr: pr.number, sha: pr.headSha });
    }
  }

  audit.record("run.end", { outcome: "done", labels: triage.labels, priority: triage.priority, reviewFindings, reviewPosted }, { repo, pr: pr.number, sha: pr.headSha });
  return { runId, prNumber: pr.number, sha: pr.headSha, skipped: false, labels: triage.labels, priority: triage.priority, commentId, reviewFindings, reviewPosted };
}

export interface CheckRunInput {
  id: number;
  name: string;
  conclusion: string | null;
  headSha: string;
}

export interface CheckRunOutcome {
  runId: string;
  checkRunId: number;
  prNumber: number | null;
  skipped: boolean;
  skipReason?: string;
  diagnosisPosted?: boolean;
}

/** Process one failed check run: diagnose the failure, comment on the PR. */
export async function processCheckRun(
  ctx: PipelineContext,
  dedupe: Dedupe,
  check: CheckRunInput,
  repo: string,
): Promise<CheckRunOutcome> {
  const { cfg, github, audit } = ctx;
  const runId = audit.id;

  audit.record("run.start", { event: "check_run", action: "diagnose", check: check.name }, { repo, pr: null, sha: check.headSha });

  if (killSwitchEngaged(cfg)) {
    audit.record("action.blocked", { reason: "kill-switch engaged" }, { repo, pr: null, sha: check.headSha });
    audit.record("run.end", { outcome: "blocked", reason: "kill-switch" }, { repo, pr: null, sha: check.headSha });
    return { runId, checkRunId: check.id, prNumber: null, skipped: true, skipReason: "kill-switch engaged" };
  }

  if (dedupe.checkRaw(`${repo}#checkrun-${check.id}`)) {
    audit.record("event.deduped", { key: `${repo}#checkrun-${check.id}` }, { repo, pr: null, sha: check.headSha });
    audit.record("run.end", { outcome: "deduped" }, { repo, pr: null, sha: check.headSha });
    return { runId, checkRunId: check.id, prNumber: null, skipped: true, skipReason: "already processed (check run)" };
  }

  if (check.conclusion !== "failure") {
    audit.record("run.end", { outcome: "skipped", reason: `conclusion ${check.conclusion ?? "pending"}` }, { repo, pr: null, sha: check.headSha });
    return { runId, checkRunId: check.id, prNumber: null, skipped: true, skipReason: `conclusion ${check.conclusion ?? "pending"}` };
  }

  if (!github) {
    audit.record("run.end", { outcome: "skipped", reason: "no github client" }, { repo, pr: null, sha: check.headSha });
    return { runId, checkRunId: check.id, prNumber: null, skipped: true, skipReason: "no github client (demo/dry-run)" };
  }

  let prNumbers: number[] = [];
  try {
    prNumbers = await github.listPullRequestsForCommit(check.headSha);
  } catch (err) {
    audit.record("error", { error: String(err), stage: "find-pr-for-commit" }, { repo, pr: null, sha: check.headSha });
    audit.record("run.end", { outcome: "error", reason: "could not find PR for commit" }, { repo, pr: null, sha: check.headSha });
    return { runId, checkRunId: check.id, prNumber: null, skipped: true, skipReason: "could not find PR for commit" };
  }
  if (prNumbers.length === 0) {
    audit.record("run.end", { outcome: "skipped", reason: "no PR for this commit" }, { repo, pr: null, sha: check.headSha });
    return { runId, checkRunId: check.id, prNumber: null, skipped: true, skipReason: "no PR for this commit" };
  }
  const prNumber = prNumbers[0];

  let logText = "";
  try {
    const detail = await github.getCheckRun(check.id);
    logText = detail.outputText || detail.outputSummary;
  } catch (err) {
    audit.record("error", { error: String(err), stage: "fetch-check-run-log" }, { repo, pr: prNumber, sha: check.headSha });
  }

  const diagnosis = await diagnoseCiLog(cfg, logText, check.name);
  audit.record(
    "diagnosis.decision",
    { check: check.name, failedStep: diagnosis.failedStep, confidence: diagnosis.confidence, source: diagnosis.source, inputSanitised: diagnosis.inputSanitised },
    { repo, pr: prNumber, sha: check.headSha },
  );

  let posted = false;
  try {
    const commentsUsed = await github.countOwnComments(prNumber).catch(() => 0);
    const commentCheck = checkAction(cfg, "post-comment", { commentsUsed });
    if (commentCheck.allowed) {
      audit.record("action.attempt", { action: "post-comment", note: "ci-diagnosis" }, { repo, pr: prNumber, sha: check.headSha });
      try {
        await github.postComment(prNumber, diagnosisCommentBody(check.name, diagnosis));
        posted = true;
        audit.record("action.result", { action: "post-comment", ok: true, note: "ci-diagnosis" }, { repo, pr: prNumber, sha: check.headSha });
      } catch (err) {
        audit.record("action.result", { action: "post-comment", ok: false, error: String(err) }, { repo, pr: prNumber, sha: check.headSha });
      }
    } else {
      audit.record("action.blocked", { action: "post-comment", reason: commentCheck.reason }, { repo, pr: prNumber, sha: check.headSha });
    }
  } catch (err) {
    audit.record("error", { error: String(err), stage: "post-diagnosis" }, { repo, pr: prNumber, sha: check.headSha });
  }

  audit.record("run.end", { outcome: "done", check: check.name, diagnosisPosted: posted }, { repo, pr: prNumber, sha: check.headSha });
  return { runId, checkRunId: check.id, prNumber, skipped: false, diagnosisPosted: posted };
}

/** Helper for demo/CLI: build a fresh audit trail for one run. */
export function newAudit(cfg: Config): AuditTrail {
  return new AuditTrail(cfg.traceDir, newRunId());
}
