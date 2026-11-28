import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Config } from "../src/config";
import type { GitHubClient, PrInfo } from "../src/github";
import { Dedupe, newAudit, processCheckRun, processPullRequest } from "../src/pipeline";

function pr(overrides: Partial<PrInfo> = {}): PrInfo {
  return {
    number: 1,
    title: "fix: crash on empty input",
    body: "Fixes a crash when input is empty.",
    author: "alice",
    headSha: "aaa",
    base: "main",
    head: "fix/crash",
    labels: [],
    files: [{ filename: "src/app.ts", additions: 5, deletions: 2 }],
    ...overrides,
  };
}

function testCfg(traceDir: string): Config {
  return {
    githubToken: "",
    repo: "demo/repo",
    webhookSecret: "",
    llmBaseUrl: "",
    llmApiKey: "",
    llmModel: "",
    port: 3000,
    pollIntervalSec: 60,
    maxCommentsPerPr: 3,
    traceDir,
    killFile: join(tmpdir(), "pr-oncall-test-KILL-does-not-exist"),
    killEnv: false,
    dryRun: false,
  } as Config;
}

interface StubCalls {
  labels: string[][];
  comments: string[];
  reviewComments: Array<{ number: number; commitId: string; path: string; line: number; body: string }>;
}

function makeStub(diff: string, checkRunLog = ""): { github: GitHubClient; calls: StubCalls } {
  const calls: StubCalls = { labels: [], comments: [], reviewComments: [] };
  const github = {
    countOwnComments: async () => 0,
    addLabels: async (_n: number, labels: string[]) => {
      calls.labels.push(labels);
    },
    postComment: async (_n: number, body: string) => {
      calls.comments.push(body);
      return 1;
    },
    getDiff: async () => diff,
    postReviewComment: async (n: number, commitId: string, path: string, line: number, body: string) => {
      calls.reviewComments.push({ number: n, commitId, path, line, body });
      return 2;
    },
    listPullRequestsForCommit: async () => [1],
    getCheckRun: async () => ({
      id: 99,
      name: "ci-build",
      conclusion: "failure",
      headSha: "aaa",
      htmlUrl: "",
      outputSummary: "",
      outputText: checkRunLog,
    }),
  } as unknown as GitHubClient;
  return { github, calls };
}

const DANGEROUS_DIFF = [
  "diff --git a/src/app.ts b/src/app.ts",
  "--- a/src/app.ts",
  "+++ b/src/app.ts",
  "@@ -1,3 +1,4 @@",
  " export function run(input: string) {",
  "+  eval(input);",
  "   return input;",
  " }",
].join("\n");

const CLEAN_DIFF = [
  "diff --git a/src/app.ts b/src/app.ts",
  "--- a/src/app.ts",
  "+++ b/src/app.ts",
  "@@ -1,3 +1,3 @@",
  " export function run(input: string) {",
  "-  return input.trim();",
  "+  return input.trim().toLowerCase();",
  " }",
].join("\n");

const FAILING_LOG = [
  "Run npm ci",
  "npm error code ERESOLVE",
  "npm error ERESOLVE unable to resolve dependency tree",
  "##[error] Process completed with exit code 1",
].join("\n");

describe("processPullRequest review wiring", () => {
  it("posts an inline review comment for a dangerous added line", async () => {
    const cfg = testCfg(mkdtempSync(join(tmpdir(), "pr-oncall-pipeline-")));
    const { github, calls } = makeStub(DANGEROUS_DIFF);
    const outcome = await processPullRequest({ cfg, github, audit: newAudit(cfg) }, new Dedupe(), pr(), "demo/repo");
    assert.equal(outcome.skipped, false);
    assert.equal(outcome.reviewFindings, 1);
    assert.equal(outcome.reviewPosted, 1);
    assert.equal(calls.reviewComments.length, 1);
    assert.equal(calls.reviewComments[0].path, "src/app.ts");
    assert.equal(calls.reviewComments[0].line, 2);
    assert.match(calls.reviewComments[0].body, /high/);
    // Triage still ran first: labels + summary comment.
    assert.equal(calls.labels.length, 1);
    assert.equal(calls.comments.length, 1);
  });

  it("posts no review comment for a clean diff", async () => {
    const cfg = testCfg(mkdtempSync(join(tmpdir(), "pr-oncall-pipeline-")));
    const { github, calls } = makeStub(CLEAN_DIFF);
    const outcome = await processPullRequest({ cfg, github, audit: newAudit(cfg) }, new Dedupe(), pr(), "demo/repo");
    assert.equal(outcome.reviewFindings, 0);
    assert.equal(outcome.reviewPosted, 0);
    assert.equal(calls.reviewComments.length, 0);
  });
});

describe("processCheckRun", () => {
  it("posts a diagnosis comment on a failed check", async () => {
    const cfg = testCfg(mkdtempSync(join(tmpdir(), "pr-oncall-pipeline-")));
    const { github, calls } = makeStub(CLEAN_DIFF, FAILING_LOG);
    const outcome = await processCheckRun(
      { cfg, github, audit: newAudit(cfg) },
      new Dedupe(),
      { id: 99, name: "ci-build", conclusion: "failure", headSha: "aaa" },
      "demo/repo",
    );
    assert.equal(outcome.skipped, false);
    assert.equal(outcome.prNumber, 1);
    assert.equal(outcome.diagnosisPosted, true);
    assert.equal(calls.comments.length, 1);
    assert.match(calls.comments[0], /CI diagnosis/);
    assert.match(calls.comments[0], /Run npm ci/);
  });

  it("skips a successful check without posting", async () => {
    const cfg = testCfg(mkdtempSync(join(tmpdir(), "pr-oncall-pipeline-")));
    const { github, calls } = makeStub(CLEAN_DIFF, FAILING_LOG);
    const outcome = await processCheckRun(
      { cfg, github, audit: newAudit(cfg) },
      new Dedupe(),
      { id: 100, name: "ci-build", conclusion: "success", headSha: "aaa" },
      "demo/repo",
    );
    assert.equal(outcome.skipped, true);
    assert.equal(calls.comments.length, 0);
  });
});
