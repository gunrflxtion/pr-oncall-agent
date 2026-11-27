import type { Config } from "./config";
import { GitHubClient } from "./github";
import { Dedupe, newAudit, processPullRequest } from "./pipeline";

/**
 * Polling mode: check open PRs every POLL_INTERVAL_SEC seconds and triage
 * any PR head SHA not seen before. For judges and repos without a public
 * webhook URL. A failed poll never kills the loop — it logs and retries
 * on the next tick.
 */
export async function runPollLoop(cfg: Config, github: GitHubClient): Promise<void> {
  const dedupe = new Dedupe();
  const repo = github.repoFullName;
  console.log(`[poll] watching ${repo} every ${cfg.pollIntervalSec}s (Ctrl+C to stop)`);

  const tick = async () => {
    try {
      const open = await github.listOpenPullRequests();
      for (const item of open) {
        const audit = newAudit(cfg);
        try {
          const pr = await github.getPullRequest(item.number);
          const outcome = await processPullRequest({ cfg, github, audit }, dedupe, pr, repo);
          if (!outcome.skipped) {
            console.log(`[poll] triaged #${pr.number} (${outcome.labels?.join(",")} / ${outcome.priority})`);
          }
        } catch (err) {
          audit.record("error", { error: String(err), stage: "poll-pr" }, { repo, pr: item.number, sha: item.headSha });
          console.error(`[poll] PR #${item.number} failed: ${String(err)}`);
        }
      }
    } catch (err) {
      console.error(`[poll] list PRs failed: ${String(err)}`);
    }
  };

  await tick();
  setInterval(tick, cfg.pollIntervalSec * 1000);
}
