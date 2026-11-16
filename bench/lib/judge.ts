// Judge prompts, verbatim from LongMemEval's official evaluate_qa.py
// (github.com/xiaowu0162/LongMemEval, MIT). LoCoMo has no canonical judge —
// we reuse the binary yes/no pattern and report F1 alongside.

import { ollamaChat, countTokens } from "./llm.js";

export function lmeJudgePrompt(
  task: string,
  question: string,
  answer: string,
  response: string,
  abstention: boolean
): string {
  if (abstention) {
    return `I will give you an unanswerable question, an explanation, and a response from a model. Please answer yes if the model correctly identifies the question as unanswerable. The model could say that the information is incomplete, or some other information is given but the asked information is not.\n\nQuestion: ${question}\n\nExplanation: ${answer}\n\nModel Response: ${response}\n\nDoes the model correctly identify the question as unanswerable? Answer yes or no only.`;
  }
  switch (task) {
    case "temporal-reasoning":
      return `I will give you a question, a correct answer, and a response from a model. Please answer yes if the response contains the correct answer. Otherwise, answer no. If the response is equivalent to the correct answer or contains all the intermediate steps to get the correct answer, you should also answer yes. If the response only contains a subset of the information required by the answer, answer no. In addition, do not penalize off-by-one errors for the number of days. If the question asks for the number of days/weeks/months, etc., and the model makes off-by-one errors (e.g., predicting 19 days when the answer is 18), the model's response is still correct. \n\nQuestion: ${question}\n\nCorrect Answer: ${answer}\n\nModel Response: ${response}\n\nIs the model response correct? Answer yes or no only.`;
    case "knowledge-update":
      return `I will give you a question, a correct answer, and a response from a model. Please answer yes if the response contains the correct answer. Otherwise, answer no. If the response contains some previous information along with an updated answer, the response should be considered as correct as long as the updated answer is the required answer.\n\nQuestion: ${question}\n\nCorrect Answer: ${answer}\n\nModel Response: ${response}\n\nIs the model response correct? Answer yes or no only.`;
    case "single-session-preference":
      return `I will give you a question, a rubric for desired personalized response, and a response from a model. Please answer yes if the response satisfies the desired response. Otherwise, answer no. The model does not need to reflect all the points in the rubric. The response is correct as long as it recalls and utilizes the user's personal information correctly.\n\nQuestion: ${question}\n\nRubric: ${answer}\n\nModel Response: ${response}\n\nIs the model response correct? Answer yes or no only.`;
    default:
      return `I will give you a question, a correct answer, and a response from a model. Please answer yes if the response contains the correct answer. Otherwise, answer no. If the response is equivalent to the correct answer or contains all the intermediate steps to get the correct answer, you should also answer yes. If the response only contains a subset of the information required by the answer, answer no. \n\nQuestion: ${question}\n\nCorrect Answer: ${answer}\n\nModel Response: ${response}\n\nIs the model response correct? Answer yes or no only.`;
  }
}

export function locomoJudgePrompt(
  question: string,
  answer: string,
  response: string
): string {
  return `I will give you a question, a correct answer, and a response from a model. Please answer yes if the response contains the correct answer. Otherwise, answer no. If the response is equivalent to the correct answer or contains all the intermediate steps to get the correct answer, you should also answer yes. If the response only contains a subset of the information required by the answer, answer no.\n\nQuestion: ${question}\n\nCorrect Answer: ${answer}\n\nModel Response: ${response}\n\nIs the model response correct? Answer yes or no only.`;
}

/** Token-level F1 between prediction and reference (classic LoCoMo metric). */
export function f1(pred: string, ref: string): number {
  const norm = (s: string) => s.toLowerCase().replace(/[^\w\s]/g, " ").split(/\s+/).filter(Boolean);
  const p = norm(pred);
  const r = norm(ref);
  if (!p.length || !r.length) return 0;
  const counts = new Map<string, number>();
  for (const t of r) counts.set(t, (counts.get(t) ?? 0) + 1);
  let common = 0;
  for (const t of p) {
    const c = counts.get(t) ?? 0;
    if (c > 0) {
      common++;
      counts.set(t, c - 1);
    }
  }
  if (!common) return 0;
  const precision = common / p.length;
  const recall = common / r.length;
  return (2 * precision * recall) / (precision + recall);
}

export async function judge(
  prompt: string,
  model: string
): Promise<{ correct: boolean; judgeText: string; promptTokens: number }> {
  if (process.env.BENCH_MOCK_LLM === "1") {
    // Deterministic mock: extract ref + response and compare with token F1.
    const m =
      prompt.match(/Correct Answer: ([\s\S]*?)\n\nModel Response: ([\s\S]*)$/) ??
      prompt.match(/(?:Explanation|Rubric): ([\s\S]*?)\n\nModel Response: ([\s\S]*)$/);
    const ok = m ? f1(m[2].trim(), m[1].trim()) > 0 : true;
    return { correct: ok, judgeText: ok ? "yes" : "no", promptTokens: countTokens(prompt) };
  }
  const r = await ollamaChat(prompt, { model, temperature: 0, maxTokens: 10, numCtx: 8192 });
  return {
    correct: /\byes\b/i.test(r.text),
    judgeText: r.text,
    promptTokens: r.promptTokens,
  };
}

// ---------- answer prompts ----------

/** Official LME non-CoT template (run_generation.py). */
export function lmeAnswerPrompt(context: string, questionDate: string, question: string): string {
  return `I will give you several history chats between you and a user. Please answer the question based on the relevant chat history.\n\n\nHistory Chats:\n\n${context}\n\nCurrent Date: ${questionDate}\nQuestion: ${question}\nAnswer:`;
}

export function locomoAnswerPrompt(context: string, question: string): string {
  return `You are an intelligent memory assistant. Answer the question based ONLY on the retrieved conversation context below. Keep the answer short and specific. If the context does not contain the answer, say you don't know.\n\nContext:\n${context}\n\nQuestion: ${question}\nAnswer:`;
}

export { countTokens };
