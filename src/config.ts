import "dotenv/config";

/**
 * Runtime configuration, read only from the environment.
 * No secret, key or model name is hardcoded anywhere in this project.
 * See .env.example for the full list.
 */
export interface Config {
  /** GitHub personal access token (repo scope) or GitHub App token. */
  githubToken: string;
  /** Target repo in "owner/repo" form, e.g. "gunrflxtion/pr-oncall-agent". */
  repo: string;
  /** HMAC secret for webhook signature verification. Empty = verify skipped (dev only). */
  webhookSecret: string;
  /** OpenAI-compatible chat completions base URL, e.g. http://127.0.0.1:4000/v1 */
  llmBaseUrl: string;
  /** LLM API key. Empty = rule-based fallback, no LLM calls. */
  llmApiKey: string;
  /** LLM model name. Empty = rule-based fallback. */
  llmModel: string;
  /** HTTP port for the webhook server. */
  port: number;
  /** Polling interval in seconds (poll mode). */
  pollIntervalSec: number;
  /** Max agent comments per PR (guardrail). */
  maxCommentsPerPr: number;
  /** Directory where JSONL traces are written. */
  traceDir: string;
  /** Path of the kill-switch flag file. Presence = agent stopped. */
  killFile: string;
  /** Kill switch via env (1 = stopped). */
  killEnv: boolean;
  /** Dry run: compute decisions but perform no GitHub writes. */
  dryRun: boolean;
}

function env(name: string, fallback = ""): string {
  return process.env[name] ?? fallback;
}

function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export function loadConfig(overrides: Partial<Config> = {}): Config {
  const cfg: Config = {
    githubToken: env("GITHUB_TOKEN"),
    repo: env("GITHUB_REPO"),
    webhookSecret: env("GITHUB_WEBHOOK_SECRET"),
    llmBaseUrl: env("LLM_BASE_URL"),
    llmApiKey: env("LLM_API_KEY"),
    llmModel: env("LLM_MODEL"),
    port: envInt("PORT", 3000),
    pollIntervalSec: envInt("POLL_INTERVAL_SEC", 60),
    maxCommentsPerPr: envInt("MAX_COMMENTS_PER_PR", 3),
    traceDir: env("TRACE_DIR", "traces"),
    killFile: env("KILL_FILE", "KILL"),
    killEnv: env("PR_ONCALL_KILL") === "1",
    dryRun: env("DRY_RUN") === "1",
  };
  return { ...cfg, ...overrides };
}

/** True when an LLM is configured (all three values present). */
export function llmConfigured(cfg: Config): boolean {
  return cfg.llmBaseUrl !== "" && cfg.llmApiKey !== "" && cfg.llmModel !== "";
}
