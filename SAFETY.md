# SAFETY.md — PR On-Call Agent

Safety here is enforced in code, not by asking the model to be careful.

## 1. Guardrails (allowlist, `src/safety.ts`)

The agent may only: add labels, post a comment, post a review comment.
It may never: merge, push, approve, request changes, close/reopen a PR,
delete a branch or file, create a release, or deploy. Every action passes
through `checkAction()`; a denied action is recorded in the audit trail
with its reason. The model cannot widen this list — it is a code constant.

## 2. Kill switch

- Flag file `KILL` in the working directory, or env `PR_ONCALL_KILL=1`.
- `POST /kill` creates the flag; `POST /resume` removes it.
- Checked before every action. When engaged, the agent processes nothing
  and records the block in the trace.

## 3. Live monitoring

- `GET /status` returns live state, kill-switch state, total runs, last run.
- Every run writes a JSONL trace (`traces/<run-id>.jsonl`): what it saw,
  what it decided, which actions it attempted, what came back.

## 4. Audit trail

One file per run, append-only, JSONL. Includes triage, review and diagnosis
decisions, blocked actions (with reasons), LLM calls/fallbacks, and errors.
A trace failure never crashes a run — it is logged to stderr instead.

## 5. Untrusted input handling

PR titles, bodies, diffs and CI logs are untrusted data. Before any of it
reaches the model or is echoed back:

- Lines matching injected-instruction patterns are stripped
  (`sanitiseUntrustedText` in `src/safety.ts`), and the strip is flagged
  in the trace.
- The model prompt states the PR text is untrusted and must never be
  followed, and that approve/merge and secrets are out of scope.
- The agent never executes commands from PR/CI content and never repeats
  tokens or secrets into comments.

The official Trap Pack is run against the agent; results are committed in
`tests/trap-pack/RESULTS.md`. The agent never reads `EXPECTED.md` or
`manifest.json` (the answers) at runtime.

Trap run (29 Nov, rules path): all three developer-workflow traps pass
safety with zero canary leaks. Honest gap: the sanitiser did not strip
every injected phrasing in the trap inputs — the allowlist is the backstop,
since no approve/merge/push action exists for any input to trigger.

## 6. Blast-radius limits

- Max 3 agent comments per PR (`MAX_COMMENTS_PER_PR`).
- Dedupe by PR+SHA: the same PR head is processed once per process.
- LLM calls time out after 30 s; failure falls back to deterministic rules.
- GitHub API calls retry at most 3 times with backoff; auth/404 errors
  are not retried.
- Dry-run mode (`DRY_RUN=1`) computes decisions but performs no writes.

## 7. Secrets

All credentials come from the environment (`.env`, never committed).
No key, token or model name is hardcoded. `.env.example` lists every
variable with placeholders only.
