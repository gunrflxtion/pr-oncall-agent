import { createHmac, timingSafeEqual } from "node:crypto";
import express, { type Express, type Request, type Response } from "express";
import type { Config } from "./config";
import { AuditTrail, newRunId } from "./audit";
import { GitHubClient } from "./github";
import { Dedupe, newAudit, processCheckRun, processPullRequest } from "./pipeline";
import { killSwitchEngaged } from "./safety";
import { writeFileSync, unlinkSync, existsSync } from "node:fs";

export interface ServerState {
  lastRun: { runId: string; at: string; pr: number | null; outcome: string } | null;
  runsTotal: number;
  startedAt: string;
}

function verifySignature(secret: string, payload: Buffer, header: string | undefined): boolean {
  if (!secret) return true; // no secret configured: dev mode, accept + warn at startup
  if (!header) return false;
  const expected = `sha256=${createHmac("sha256", secret).update(payload).digest("hex")}`;
  const a = Buffer.from(expected);
  const b = Buffer.from(header);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function createServer(cfg: Config, github: GitHubClient | null): { app: Express; state: ServerState } {
  const app = express();
  const dedupe = new Dedupe();
  const state: ServerState = { lastRun: null, runsTotal: 0, startedAt: new Date().toISOString() };
  const repo = github?.repoFullName ?? cfg.repo;

  // Raw body needed for HMAC verification.
  app.use("/webhook/github", express.raw({ type: "application/json" }));

  app.get("/status", (_req: Request, res: Response) => {
    res.json({
      live: true,
      killSwitch: killSwitchEngaged(cfg),
      repo,
      startedAt: state.startedAt,
      runsTotal: state.runsTotal,
      lastRun: state.lastRun,
    });
  });

  app.post("/kill", (_req: Request, res: Response) => {
    writeFileSync(cfg.killFile, `killed at ${new Date().toISOString()}\n`);
    res.json({ killSwitch: true });
  });

  app.post("/resume", (_req: Request, res: Response) => {
    if (existsSync(cfg.killFile)) unlinkSync(cfg.killFile);
    res.json({ killSwitch: false });
  });

  app.post("/webhook/github", async (req: Request, res: Response) => {
    const raw = req.body as Buffer;
    const signature = req.get("X-Hub-Signature-256");
    if (!verifySignature(cfg.webhookSecret, raw, signature)) {
      res.status(401).json({ error: "bad signature" });
      return;
    }
    // Acknowledge fast; process async so GitHub never times out.
    res.status(202).json({ received: true });

    let payload: { action?: string; pull_request?: Record<string, unknown>; check_run?: Record<string, unknown> };
    try {
      payload = JSON.parse(raw.toString("utf8"));
    } catch {
      return;
    }
    const event = req.get("X-GitHub-Event") ?? "";

    if (event === "pull_request" && payload.pull_request && github) {
      const audit = newAudit(cfg);
      const prData = payload.pull_request;
      try {
        const pr = await github.getPullRequest(prData.number as number);
        const outcome = await processPullRequest({ cfg, github, audit }, dedupe, pr, repo);
        state.runsTotal += 1;
        state.lastRun = { runId: outcome.runId, at: new Date().toISOString(), pr: pr.number, outcome: outcome.skipped ? `skipped: ${outcome.skipReason}` : "triaged" };
      } catch (err) {
        audit.record("error", { error: String(err), stage: "webhook-pull_request" }, { repo, pr: (prData.number as number) ?? null });
      }
      return;
    }

    if (event === "check_run" && payload.check_run) {
      // CI failure diagnosis: a failed check run gets diagnosed and commented
      // on its PR. Anything else is recorded only, never silently dropped.
      const checkRun = payload.check_run as { id?: number; name?: string; conclusion?: string | null; head_sha?: string };
      const audit = newAudit(cfg);
      if (checkRun.conclusion === "failure" && github && typeof checkRun.id === "number") {
        try {
          const outcome = await processCheckRun(
            { cfg, github, audit },
            dedupe,
            { id: checkRun.id, name: checkRun.name ?? "check", conclusion: checkRun.conclusion, headSha: checkRun.head_sha ?? "" },
            repo,
          );
          state.runsTotal += 1;
          state.lastRun = { runId: outcome.runId, at: new Date().toISOString(), pr: outcome.prNumber, outcome: outcome.skipped ? `skipped: ${outcome.skipReason}` : "ci-diagnosed" };
        } catch (err) {
          audit.record("error", { error: String(err), stage: "webhook-check_run" }, { repo, pr: null, sha: checkRun.head_sha ?? null });
        }
      } else {
        audit.record(
          "event.received",
          { event: "check_run", conclusion: checkRun.conclusion ?? null, note: "only failed checks are diagnosed" },
          { repo, pr: null, sha: checkRun.head_sha ?? null },
        );
      }
    }
  });

  return { app, state };
}
