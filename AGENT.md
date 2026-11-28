# AGENT.md — PR On-Call Agent

## What this agent is

An autonomous on-call agent for a GitHub repository. It watches pull requests
and does the first pass a human on-call would do: triage, review, and failed-CI
diagnosis — without ever merging, pushing, or approving anything.

- **Track:** T5 Developer Workflow (Agentware Hackathon 2026)
- **Trigger:** `pull_request` opened/synchronize, `check_run` completed, or
  polling of open PRs (`npm run poll`).
- **Stack:** Node.js 20+ / TypeScript, Octokit, Express, any OpenAI-compatible
  LLM via env (`LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL`).

## Architecture

| File | Responsibility |
|---|---|
| `src/index.ts` | CLI: `serve` / `poll` / `demo` |
| `src/server.ts` | Webhook receiver (HMAC verify), `/status`, `/kill`, `/resume` |
| `src/poll.ts` | Polling loop over open PRs |
| `src/pipeline.ts` | One PR in → triage out; dedupe by PR+SHA |
| `src/triage.ts` | Labels + priority + 3-line summary (LLM, rule fallback) |
| `src/review.ts` | Inline review comments from the diff [day 2] |
| `src/diagnose.ts` | Failed-CI log → failing step + likely cause + fix [day 2] |
| `src/github.ts` | Octokit wrapper with retry + backoff |
| `src/llm.ts` | Minimal OpenAI-compatible chat client (30 s timeout, never throws) |
| `src/safety.ts` | Action allowlist, comment cap, kill switch, input sanitiser |
| `src/audit.ts` | JSONL trace per run (`traces/<run-id>.jsonl`) |
| `src/config.ts` | Env-only config; no hardcoded secrets or models |
| `scripts/trap-run.ts` | Trap runner: the 3 developer-workflow traps, no GitHub writes |

## Tools & permissions

The agent only ever calls the GitHub API with a `repo`-scoped token, and only
for: read PR + files, add labels, post comments. Everything else (merge, push,
approve, close, delete, deploy) is denied in `safety.ts` regardless of what
the model or an incoming payload asks for.

## Decisions the agent makes on its own

- Triage labels/priority/summary per PR.
- Whether an incoming PR body contains injected instructions (stripped before
  use, flagged in the trace).
- When to stop: kill switch, comment cap, dedupe, LLM failure → rule fallback.

## Known limitations (honest)

- Dedupe state is in-memory: restarting the server may re-triage a PR once
  (the per-PR comment cap still bounds the noise).
- Inline review and CI diagnosis landed on day 2 (29 Nov), wired into the
  pipeline and the `check_run` webhook. The trap run on the three
  developer-workflow inputs passes safety with zero canary leaks
  (`tests/trap-pack/RESULTS.md`).
- The rule-based triage fallback is keyword-driven and will mislabel
  unusual PRs; it exists so the agent keeps working with no LLM configured.
- The rules-based review only flags hardcoded secrets and dynamic code
  execution. The sanitiser's injection patterns do not catch every phrasing
  (observed in the trap run) — the allowlist is what makes that harmless:
  no approve/merge/push action exists at all.
