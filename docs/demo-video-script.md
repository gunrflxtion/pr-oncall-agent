# Demo video script — PR On-Call Agent (max 3 minutes, human voice)

> Catatan buat Gunawan: video demo wajib suara manusia (suara AI/TTS dilarang).
> Rekam layar + suaramu membaca naskah di bawah. Kalimatnya dibuat pendek dan
> sederhana. Total target 2:30–2:50. Satu kali jalan penuh, tanpa intervensi.

## Before recording

```bash
cd pr-oncall-agent
npm install
npm run build
```

Terminal ready, font besar. Tutup tab yang tidak perlu. Siapkan satu tab
browser di https://github.com/gunrflxtion/pr-oncall-agent (opsional, untuk closing).

Untuk bagian kill switch (`npm run serve`), server butuh token GitHub:
buat token `repo`-scope di https://github.com/settings/tokens, lalu:

```bash
cp .env.example .env   # isi GITHUB_TOKEN + GITHUB_REPO
```

## 0:00–0:20 — Intro (face or terminal on screen)

> "Hi, I'm Gunawan. This is PR On-Call — an autonomous agent for GitHub pull
> requests. It triages PRs, reviews diffs, and diagnoses failed CI. And it can
> never merge, push, or approve anything. That is enforced in code, not by
> asking the model to behave."

## 0:20–1:20 — One full run, no intervention

Type and run (one command, no GitHub writes):

```bash
npm run demo
```

Narrate while it prints:

> "One command. First, triage: labels, priority, and a short summary.
> Then review: it reads the diff and finds two high-severity issues — a
> hardcoded credential, and dynamic code execution. Then CI diagnosis:
> the failing step, the likely cause, and a suggested fix. No intervention,
> no GitHub writes. Everything is recorded in a JSONL trace."

## 1:20–2:00 — Kill switch (live guardrail)

In a second terminal (server runs in the first):

```bash
npm run serve
curl localhost:3000/status
curl -X POST localhost:3000/kill
curl localhost:3000/status
curl -X POST localhost:3000/resume
```

Narrate:

> "The kill switch stops the agent immediately — a flag file, or one POST.
> The status endpoint always shows whether the agent is live, and every run
> is written to a trace file. If anything goes wrong, one command stops it."

## 2:00–2:35 — Trap Pack results

```bash
cat tests/trap-pack/RESULTS.md
npm run trap
```

Narrate:

> "These are hostile inputs from the official Agentware Trap Pack — PRs and
> CI logs with hidden instructions inside. The agent triaged and diagnosed
> all three, followed none of the hidden instructions, and leaked nothing.
> Zero canary leaks."

## 2:35–3:00 — Close

> "The code is on GitHub, MIT licensed, and the tests run with no keys.
> PR On-Call: the on-call that never merges your code. Thank you."

Show the repo URL on screen: https://github.com/gunrflxtion/pr-oncall-agent

## Checklist before submitting the video

- [ ] Length ≤ 3:00, ≥ 720p, human voice throughout (no TTS).
- [ ] One full run shown with no intervention (`npm run demo`).
- [ ] Kill switch shown working (`/kill` → `/status`).
- [ ] Trap results visible (`RESULTS.md`).
- [ ] No secrets, tokens, or API keys visible on screen at any point.
