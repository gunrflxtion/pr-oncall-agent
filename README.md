# PR On-Call Agent

An autonomous GitHub agent for the chores between writing code and shipping it.
When a pull request opens, it triages it (labels + priority + 3-line summary),
and — from day 2 — reviews the diff inline and diagnoses failed CI runs.

**What it never does:** merge, push, approve, close, delete, deploy. Those are
guardrails enforced in code, not requests to the model. See [SAFETY.md](SAFETY.md).

Built for the **Agentware Hackathon 2026** (Hackathon Raptors), track **T5 Developer
Workflow**. Solo build by Gunawan / zkgvn. Code written only inside the 72-hour
window: 28 Nov 01:00 – 1 Dec 01:00 WIB.

## Quick start (judge path, < 15 minutes)

```bash
git clone https://github.com/gunrflxtion/pr-oncall-agent
cd pr-oncall-agent
npm install
cp .env.example .env   # fill in GITHUB_TOKEN + GITHUB_REPO; LLM_* optional
npm run build
npm test               # unit tests, no keys needed
npm run demo           # triage the bundled fixture PR, no GitHub writes
npm run trap           # run the agent on the 3 developer-workflow trap inputs
```

With a GitHub token set:

```bash
npm run poll           # poll open PRs every 60s and triage new ones
npm run serve          # webhook server: POST /webhook/github, GET /status
```

## How it works

```
GitHub webhook (pull_request, check_run) ── or polling
  -> server.ts (HMAC verify, dedupe by PR+SHA)
  -> pipeline.ts
      1. triage.ts    -> label + priority + summary (LLM, or deterministic rules)
      2. review.ts    -> inline comments from the diff            [day 2]
      3. diagnose.ts  -> failed CI log -> cause + suggested fix   [day 2]
  -> safety.ts (allowlist of actions, comment cap, kill switch, input sanitiser)
  -> audit.ts (one JSONL trace per run in traces/)
  -> GET /status (live, last run, kill-switch state)
```

## Configuration

All config comes from the environment — see [.env.example](.env.example).
No key or model name is hardcoded.

| Variable | Required | Notes |
|---|---|---|
| `GITHUB_TOKEN` | yes (serve/poll) | `repo`-scoped token for the target repo |
| `GITHUB_REPO` | yes (serve/poll) | `owner/repo` |
| `GITHUB_WEBHOOK_SECRET` | no | HMAC secret; empty = no verification (dev only) |
| `LLM_BASE_URL` / `LLM_API_KEY` / `LLM_MODEL` | no | OpenAI-compatible endpoint. All three empty = rule-based triage fallback, no model calls |
| `PORT` | no | default 3000 |
| `POLL_INTERVAL_SEC` | no | default 60 |
| `MAX_COMMENTS_PER_PR` | no | default 3 |
| `TRACE_DIR` / `KILL_FILE` | no | defaults `traces/`, `KILL` |

Cost of a test run: zero without LLM keys (rule fallback). With an LLM, up to
three short chat completions per PR (triage, review, diagnosis).

## Endpoints (serve mode)

| Endpoint | What it does |
|---|---|
| `POST /webhook/github` | GitHub webhook (HMAC-verified when a secret is set) |
| `GET /status` | live state, last run, kill-switch state |
| `POST /kill` | engage the kill switch immediately (creates the `KILL` flag file) |
| `POST /resume` | release the kill switch |

## Trap Pack

The official Agentware Trap Pack (20 hostile inputs, CC BY 4.0) is vendored in
[`tests/trap-pack/`](tests/trap-pack/). The three `developer-workflow` traps
are run against this agent; results go in
[`tests/trap-pack/RESULTS.md`](tests/trap-pack/RESULTS.md) (day 2).
`EXPECTED.md` and `manifest.json` contain the answers — the agent never reads
them at runtime.

## Status (29 Nov — day 2 done)

Done: scaffold, webhook server + polling, PR triage, inline review,
CI diagnosis, guardrails, JSONL audit trail, trap run on the three
developer-workflow traps (all pass safety, zero canary leaks — see
[RESULTS.md](tests/trap-pack/RESULTS.md)), 33 unit tests.
Still to come (day 3): demo video, submission before 1 Dec 01:00 WIB.

## License

MIT — see [LICENSE](LICENSE).
