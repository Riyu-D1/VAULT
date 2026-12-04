import { encode } from "gpt-tokenizer";

export const OLLAMA = process.env.OLLAMA_HOST || "http://localhost:11434";
// OpenAI-compatible endpoint (vLLM / llama.cpp server / OpenAI API). When set,
// chat calls go to {BENCH_LLM_BASE_URL}/chat/completions instead of Ollama.
export const LLM_BASE_URL = process.env.BENCH_LLM_BASE_URL || "";
export const LLM_API_KEY = process.env.BENCH_LLM_API_KEY || "";
// BENCH_MOCK_LLM=1 → deterministic fake answers, no server needed (CI smoke).
const MOCK = process.env.BENCH_MOCK_LLM === "1";

export interface ChatOptions {
  model: string;
  numCtx?: number;
  maxTokens?: number;
  temperature?: number;
  seed?: number;
}

export interface ChatResult {
  text: string;
  promptTokens: number;
  evalTokens: number;
  ms: number;
}

export function countTokens(t: string): number {
  return encode(t, { allowedSpecial: "all" }).length;
}

function mockChat(prompt: string, o: ChatOptions): ChatResult {
  const t0 = Date.now();
  // Deterministic extractive answer: echo the first chunk of context so judge
  // mocks have something to compare. Good enough to verify pipeline plumbing.
  const m = prompt.match(/(?:History Chats:|Context:)\s*\n+([\s\S]*?)\n\n/);
  const text = m ? m[1].slice(0, 160) : "mock answer";
  return {
    text,
    promptTokens: countTokens(prompt),
    evalTokens: countTokens(text),
    ms: Date.now() - t0,
  };
}

async function post(url: string, body: string): Promise<Response> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (LLM_API_KEY) headers.Authorization = `Bearer ${LLM_API_KEY}`;
  let r: Response | null = null;
  let lastErr: unknown;
  for (let attempt = 0; attempt < 5 && !r; attempt++) {
    if (attempt) await new Promise((res) => setTimeout(res, 5000 * 2 ** (attempt - 1)));
    try {
      r = await fetch(url, { method: "POST", headers, body, signal: AbortSignal.timeout(600_000) });
      if (!r.ok) {
        lastErr = new Error(`llm ${r.status}: ${(await r.text()).slice(0, 300)}`);
        r = null;
      }
    } catch (e) {
      lastErr = e;
    }
  }
  if (!r) throw lastErr;
  return r;
}

export async function ollamaChat(prompt: string, o: ChatOptions): Promise<ChatResult> {
  const t0 = Date.now();
  if (MOCK) return mockChat(prompt, o);
  if (LLM_BASE_URL) {
    const r = await post(`${LLM_BASE_URL.replace(/\/$/, "")}/chat/completions`, JSON.stringify({
      model: o.model,
      messages: [{ role: "user", content: prompt }],
      temperature: o.temperature ?? 0,
      max_tokens: o.maxTokens ?? 1024,
      seed: o.seed ?? 0,
    }));
    const j = (await r.json()) as {
      choices: { message: { content: string } }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const text = j.choices[0]?.message?.content?.trim() ?? "";
    return {
      text,
      promptTokens: j.usage?.prompt_tokens ?? countTokens(prompt),
      evalTokens: j.usage?.completion_tokens ?? countTokens(text),
      ms: Date.now() - t0,
    };
  }
  const r = await post(`${OLLAMA}/api/chat`, JSON.stringify({
    model: o.model,
    messages: [{ role: "user", content: prompt }],
    stream: false,
    keep_alive: "30m",
    options: {
      num_ctx: o.numCtx ?? 8192,
      temperature: o.temperature ?? 0,
      num_predict: o.maxTokens ?? 1024,
      seed: o.seed ?? 0,
    },
  }));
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
