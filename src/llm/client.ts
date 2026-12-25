// Minimal OpenAI-compatible chat client. Works with a local MLX server
// (mlx_lm.server) or Ollama (/v1). No hosted keys needed.
//   LLM_BASE_URL  default http://127.0.0.1:8100/v1
//   LLM_MODEL     default mlx-community/Qwen2.5-7B-Instruct-4bit
//   LLM_API_KEY   optional, sent as a bearer token

export interface ChatMessage { role: "system" | "user" | "assistant"; content: string }
export interface ChatResult { content: string; promptTokens: number; completionTokens: number; ms: number; model: string }

export const llmConfig = () => ({
  baseUrl: (process.env.LLM_BASE_URL ?? "http://127.0.0.1:8100/v1").replace(/\/$/, ""),
  model: process.env.LLM_MODEL ?? "mlx-community/Qwen2.5-7B-Instruct-4bit",
  apiKey: process.env.LLM_API_KEY ?? "",
});

export async function chat(messages: ChatMessage[], opts: { maxTokens?: number; json?: boolean } = {}): Promise<ChatResult> {
  const cfg = llmConfig();
  const body: Record<string, unknown> = {
    model: cfg.model, messages, temperature: 0, seed: 7, max_tokens: opts.maxTokens ?? 200,
  };
  if (opts.json) body.response_format = { type: "json_object" };
  const started = performance.now();
  let lastErr: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const r = await fetch(`${cfg.baseUrl}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", ...(cfg.apiKey ? { authorization: `Bearer ${cfg.apiKey}` } : {}) },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(Number(process.env.LLM_TIMEOUT_MS ?? 180_000)),
      });
      if (!r.ok) throw new Error(`LLM ${r.status}: ${(await r.text()).slice(0, 200)}`);
      const j = (await r.json()) as { choices: { message: { content: string } }[]; usage?: { prompt_tokens?: number; completion_tokens?: number }; model?: string };
      return {
        content: j.choices[0]?.message?.content ?? "",
        promptTokens: j.usage?.prompt_tokens ?? 0,
        completionTokens: j.usage?.completion_tokens ?? 0,
        ms: performance.now() - started,
        model: j.model ?? cfg.model,
      };
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
    }
  }
  throw lastErr;
}
