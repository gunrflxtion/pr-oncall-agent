import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, rmSync } from "node:fs";
import { AuditTrail, newRunId } from "../src/audit";
import { Dedupe } from "../src/pipeline";

describe("AuditTrail", () => {
  it("writes one JSON object per line and never throws", () => {
    const dir = "/tmp/pr-oncall-test-traces";
    if (existsSync(dir)) rmSync(dir, { recursive: true });
    const runId = newRunId();
    const audit = new AuditTrail(dir, runId);
    audit.record("triage.decision", { labels: ["bug"], priority: "high" }, { repo: "a/b", pr: 1, sha: "abc" });
    audit.record("run.end", { outcome: "done" }, { repo: "a/b", pr: 1, sha: "abc" });
    const path = `${dir}/${runId}.jsonl`;
    assert.ok(existsSync(path));
    const lines = readFileSync(path, "utf8").trim().split("\n");
    assert.equal(lines.length, 2);
    const first = JSON.parse(lines[0]) as { type: string; runId: string; pr: number };
    assert.equal(first.type, "triage.decision");
    assert.equal(first.runId, runId);
    assert.equal(first.pr, 1);
    rmSync(dir, { recursive: true });
  });
});

describe("Dedupe", () => {
  it("processes a PR+SHA once and skips repeats", () => {
    const d = new Dedupe();
    assert.equal(d.check("a/b", 7, "sha1"), false);
    assert.equal(d.check("a/b", 7, "sha1"), true);
    assert.equal(d.check("a/b", 7, "sha2"), false); // new push -> new run
    assert.equal(d.check("a/b", 8, "sha1"), false); // different PR
  });
});
