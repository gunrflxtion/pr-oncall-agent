import type { Config } from "./config";

export interface ChatMessage {
  role: "system" | "user";
  content: string;
}

export interface LlmResult {
  /** Raw text returned by the model. */
  text: string;
  /** Model name that answered. */
  model: string;
  /** True when the call failed (caller should fall back to rules). */
  failed: boolean;
  error?: string;
}

const TIMEOUT_MS = 30_000;

/**
 * Minimal OpenAI-compatible chat completions client.
 * No retries here: the caller decides (retry + backoff live in pipeline).
 * Returns { failed: true } instead of throwing, so a dead LLM never
 * kills the agent loop — triage falls back to deterministic rules.
 */
export async function chatComplete(
  cfg: Config,
  messages: ChatMessage[],
  opts: { temperature?: number; maxTokens?: number } = {},
): Promise<LlmResult> {
  const url = cfg.llmBaseUrl.replace(/\/$/, "") + "/chat/completions";
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${cfg.llmApiKey}`,
      },
      body: JSON.stringify({
        model: cfg.llmModel,
        messages,
        temperature: opts.temperature ?? 0.2,
        max_tokens: opts.maxTokens ?? 800,
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      return {
        text: "",
        model: cfg.llmModel,
        failed: true,
        error: `LLM HTTP ${res.status}: ${body.slice(0, 200)}`,
      };
    }
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const text = data.choices?.[0]?.message?.content ?? "";
    if (!text) {
      return { text: "", model: cfg.llmModel, failed: true, error: "LLM empty reply" };
    }
    return { text, model: cfg.llmModel, failed: false };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { text: "", model: cfg.llmModel, failed: true, error: `LLM request failed: ${msg}` };
  } finally {
    clearTimeout(timer);
  }
}
