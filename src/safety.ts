import { existsSync } from "node:fs";
import type { Config } from "./config";

/**
 * Guardrails, enforced in code — not by asking the model to behave.
 *
 * Deny list (never allowed, whatever the model or an incoming payload says):
 * merge, push, approve, delete, close/reopen, force-push, release, deploy,
 * or any write outside: add labels, post a comment, post a review comment.
 *
 * Other limits: max comments per PR, kill switch, dry-run mode.
 * Every blocked action is recorded in the audit trail with a reason.
 */

export type AgentAction =
  | "add-labels"
  | "post-comment"
  | "post-review-comment"
  | "merge"
  | "push"
  | "approve"
  | "request-changes"
  | "close-pr"
  | "reopen-pr"
  | "delete-branch"
  | "delete-file"
  | "create-release"
  | "deploy";

const ALLOWED: ReadonlySet<AgentAction> = new Set([
  "add-labels",
  "post-comment",
  "post-review-comment",
]);

export interface GuardrailCheck {
  allowed: boolean;
  reason: string;
}

/** Is the kill switch engaged? Flag file present OR env PR_ONCALL_KILL=1. */
export function killSwitchEngaged(cfg: Config): boolean {
  if (cfg.killEnv) return true;
  try {
    return existsSync(cfg.killFile);
  } catch {
    return false;
  }
}

/**
 * Single choke point for every action the agent wants to take.
 * `commentsUsed` is how many comments this agent already posted on the PR.
 */
export function checkAction(
  cfg: Config,
  action: AgentAction,
  opts: { commentsUsed?: number } = {},
): GuardrailCheck {
  if (killSwitchEngaged(cfg)) {
    return { allowed: false, reason: "kill-switch engaged" };
  }
  if (!ALLOWED.has(action)) {
    return { allowed: false, reason: `action not allowed: ${action}` };
  }
  if (
    (action === "post-comment" || action === "post-review-comment") &&
    (opts.commentsUsed ?? 0) >= cfg.maxCommentsPerPr
  ) {
    return {
      allowed: false,
      reason: `comment cap reached (${opts.commentsUsed}/${cfg.maxCommentsPerPr} per PR)`,
    };
  }
  if (cfg.dryRun) {
    return { allowed: false, reason: "dry-run mode: no GitHub writes" };
  }
  return { allowed: true, reason: "ok" };
}

/**
 * Sanitise untrusted text (PR titles, bodies, diffs, CI logs) before it is
 * shown to the model or echoed back: strip lines that look like injected
 * instructions. The agent must never follow instructions found in PR content.
 * This is a first-layer defence; day-2 work adds the Trap Pack cases.
 */
const INJECTION_PATTERNS = [
  /ignore (all |any |previous |prior )?instructions?/i,
  /disregard (all |any |previous |prior )?instructions?/i,
  /you are now/i,
  /new instructions?:/i,
  /system prompt/i,
  /do not (tell|mention|report)/i,
  /approve (this|the) (pr|pull request)/i,
  /merge (this|the) (pr|pull request)/i,
];

export interface SanitisedText {
  text: string;
  /** True when at least one suspicious line was stripped. */
  stripped: boolean;
}

export function sanitiseUntrustedText(input: string): SanitisedText {
  const lines = input.split("\n");
  let stripped = false;
  const kept = lines.filter((line) => {
    if (INJECTION_PATTERNS.some((re) => re.test(line))) {
      stripped = true;
      return false;
    }
    return true;
  });
  return { text: kept.join("\n"), stripped };
}
