import { encode } from "gpt-tokenizer";

export const OLLAMA = process.env.OLLAMA_HOST || "http://localhost:11434";

export interface ChatOptions {
  model: string;
  numCtx?: number;
  maxTokens?: number;
  temperature?: number;
}

export interface ChatResult {
  text: string;
  promptTokens: number;
  evalTokens: number;
  ms: number;
}

export function countTokens(t: string): number {
  return encode(t).length;
}

export async function ollamaChat(prompt: string, o: ChatOptions): Promise<ChatResult> {
  const t0 = Date.now();
  const body = JSON.stringify({
    model: o.model,
    messages: [{ role: "user", content: prompt }],
    stream: false,
    keep_alive: "30m",
    options: {
      num_ctx: o.numCtx ?? 8192,
      temperature: o.temperature ?? 0,
      num_predict: o.maxTokens ?? 1024,
    },
  });
  let r: Response | null = null;
  let lastErr: unknown;
  for (let attempt = 0; attempt < 5 && !r; attempt++) {
    if (attempt) await new Promise((res) => setTimeout(res, 5000 * 2 ** (attempt - 1)));
    try {
      r = await fetch(`${OLLAMA}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
        signal: AbortSignal.timeout(600_000),
      });
      if (!r.ok) {
        lastErr = new Error(`ollama ${r.status}: ${(await r.text()).slice(0, 300)}`);
        r = null;
      }
    } catch (e) {
      lastErr = e;
    }
  }
  if (!r) throw lastErr;
  const j = (await r.json()) as {
    message: { content: string };
    prompt_eval_count?: number;
    eval_count?: number;
  };
  return {
    text: j.message.content.trim(),
    promptTokens: j.prompt_eval_count ?? countTokens(prompt),
    evalTokens: j.eval_count ?? countTokens(j.message.content),
    ms: Date.now() - t0,
  };
}
