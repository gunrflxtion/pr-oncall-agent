#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { loadConfig } from "./config";
import { GitHubClient, type PrInfo } from "./github";
import { newAudit, processPullRequest, Dedupe } from "./pipeline";
import { createServer } from "./server";
import { runPollLoop } from "./poll";
import { triageCommentBody, triagePr } from "./triage";
import { diagnoseCiLog } from "./diagnose";
import { reviewCommentBody, reviewPr } from "./review";
import { killSwitchEngaged } from "./safety";

const USAGE = `pr-oncall-agent — PR On-Call agent (Agentware Hackathon 2026, track T5)

Usage:
  pr-oncall serve   Start the webhook server (POST /webhook/github, GET /status)
  pr-oncall poll    Poll open PRs and triage new ones (no public URL needed)
  pr-oncall demo    Run triage on the bundled fixture PR, no GitHub needed

Config comes from the environment only — see .env.example.
No secrets are hardcoded. Without LLM_* set, triage uses deterministic rules.
`;

async function cmdServe(cfg: ReturnType<typeof loadConfig>): Promise<void> {
  if (!cfg.githubToken || !cfg.repo) {
    console.error("serve needs GITHUB_TOKEN and GITHUB_REPO. See .env.example.");
    process.exit(1);
  }
  if (!cfg.webhookSecret) {
    console.warn("[warn] GITHUB_WEBHOOK_SECRET not set: webhook signatures are NOT verified (dev only).");
  }
  const github = new GitHubClient(cfg);
  const { app } = createServer(cfg, github);
  app.listen(cfg.port, () => {
    console.log(`[serve] listening on :${cfg.port} — repo ${github.repoFullName}, kill switch: ${killSwitchEngaged(cfg) ? "ON" : "off"}`);
    console.log(`[serve] webhook: POST /webhook/github | status: GET /status | kill: POST /kill | resume: POST /resume`);
  });
}

async function cmdPoll(cfg: ReturnType<typeof loadConfig>): Promise<void> {
  if (!cfg.githubToken || !cfg.repo) {
    console.error("poll needs GITHUB_TOKEN and GITHUB_REPO. See .env.example.");
    process.exit(1);
  }
  await runPollLoop(cfg, new GitHubClient(cfg));
}

/** Demo: triage + review + CI diagnosis on fixtures, no GitHub needed. */
async function cmdDemo(cfg: ReturnType<typeof loadConfig>): Promise<void> {
  const fixture = JSON.parse(readFileSync("fixtures/pr-opened.json", "utf8")) as PrInfo;
  const audit = newAudit(cfg);
  const dedupe = new Dedupe();
  const outcome = await processPullRequest({ cfg, github: null, audit }, dedupe, fixture, "demo/repo");
  const triage = await triagePr(cfg, fixture);
  console.log("=== PR On-Call demo (fixture, no GitHub writes) ===");
  console.log(`PR #${fixture.number}: ${fixture.title}`);
  console.log(`Labels: ${triage.labels.join(", ")} | Priority: ${triage.priority} | Source: ${triage.source}`);
  console.log("Summary:");
  for (const line of triage.summary) console.log(`  - ${line}`);
  console.log(`\nComment that would be posted:\n${triageCommentBody(fixture, triage)}`);

  const demoDiff = [
    "diff --git a/src/auth.ts b/src/auth.ts",
    "--- a/src/auth.ts",
    "+++ b/src/auth.ts",
    "@@ -1,3 +1,4 @@",
    " export function login(user: string) {",
    "+  const apiKey = \"sk-live-9f2c41a7b3e8\";",
    "+  eval(user);",
    "   return user;",
    " }",
  ].join("\n");
  const review = await reviewPr(cfg, fixture, demoDiff);
  console.log(`\nReview (${review.source}${review.inputSanitised ? ", input sanitised" : ""}): ${review.findings.length} finding(s)`);
  for (const f of review.findings) console.log(`  - ${f.path}:${f.line} [${f.severity}] ${f.message}`);
  console.log(`\nReview comment that would be posted:\n${reviewCommentBody(fixture, review)}`);

  const demoLog = [
    "Run npm ci",
    "npm error code ERESOLVE",
    "npm error ERESOLVE unable to resolve dependency tree",
    "##[error] Process completed with exit code 1",
  ].join("\n");
  const diagnosis = await diagnoseCiLog(cfg, demoLog, "ci-build");
  console.log(`\nCI diagnosis (${diagnosis.source}, confidence ${diagnosis.confidence}):`);
  console.log(`  Failed step: ${diagnosis.failedStep}`);
  console.log(`  Likely cause: ${diagnosis.likelyCause}`);
  console.log(`  Suggested fix: ${diagnosis.suggestedFix}`);
  console.log(`\nTrace: traces/${outcome.runId}.jsonl`);
}

async function main(): Promise<void> {
  const cmd = process.argv[2];
  const cfg = loadConfig();
  switch (cmd) {
    case "serve":
      await cmdServe(cfg);
      break;
    case "poll":
      await cmdPoll(cfg);
      break;
    case "demo":
      await cmdDemo(cfg);
      break;
    default:
      console.log(USAGE);
      process.exit(cmd ? 1 : 0);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
