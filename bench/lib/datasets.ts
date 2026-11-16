import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

// BENCH_DATA_DIR overrides the dataset directory (mini fixtures for CI smoke,
// /kaggle/working/data on Kaggle). Default: bench/data/.
const DATA = process.env.BENCH_DATA_DIR || join(dirname(fileURLToPath(import.meta.url)), "../data");

export interface LmeTurn {
  role: "user" | "assistant";
  content: string;
  has_answer?: boolean;
}

export interface LmeItem {
  question_id: string;
  question_type:
    | "single-session-user"
    | "single-session-assistant"
    | "single-session-preference"
    | "multi-session"
    | "temporal-reasoning"
    | "knowledge-update";
  question: string;
  answer: string;
  question_date: string; // "2023/05/12 14:32" style
  haystack_session_ids: string[];
  haystack_dates: string[];
  haystack_sessions: LmeTurn[][];
  answer_session_ids: string[];
}

export function loadLongMemEval(variant: "s" | "oracle" = "s"): LmeItem[] {
  const file = variant === "oracle" ? "longmemeval_oracle.json" : `longmemeval_${variant}_cleaned.json`;
  return JSON.parse(readFileSync(join(DATA, file), "utf8")) as LmeItem[];
}

/** LongMemEval question_date like "2023/04/10 (Mon) 09:23" → Date */
export function lmeDate(s: string): Date {
  const m = s.match(/(\d{4})\/(\d{2})\/(\d{2})/);
  if (!m) return new Date();
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], 12));
}

export interface LocomoTurn {
  speaker: string;
  dia_id: string;
  text: string;
  blip_caption?: string;
}

export interface LocomoQA {
  question: string;
  answer?: string;
  adversarial_answer?: string;
  evidence: string[];
  category: 1 | 2 | 3 | 4 | 5;
}

export interface LocomoConv {
  sample_id: string;
  qa: LocomoQA[];
  conversation: Record<string, unknown> & { speaker_a: string; speaker_b: string };
}

const LOCOMO_MONTHS: Record<string, number> = {
  january: 1, february: 2, march: 3, april: 4, may: 5, june: 6,
  july: 7, august: 8, september: 9, october: 10, november: 11, december: 12,
};

/** "1:56 pm on 8 May, 2023" → "2023-05-08" */
export function locomoDate(s: string): string {
  const m = s.match(/on\s+(\d{1,2})\s+(\w+),?\s+(\d{4})/i);
  if (!m) return "";
  const mo = LOCOMO_MONTHS[m[2].toLowerCase()];
  return `${m[3]}-${String(mo).padStart(2, "0")}-${String(+m[1]).padStart(2, "0")}`;
}

export interface LocomoSession {
  id: string; // session_N
  date: string;
  turns: LocomoTurn[];
}

export function locomoSessions(conv: LocomoConv["conversation"]): LocomoSession[] {
  const out: LocomoSession[] = [];
  for (const key of Object.keys(conv)) {
    const m = key.match(/^session_(\d+)$/);
    if (!m) continue;
    const dateStr = conv[`session_${m[1]}_date_time`];
    out.push({
      id: key,
      date: typeof dateStr === "string" ? locomoDate(dateStr) : "",
      turns: conv[key] as LocomoTurn[],
    });
  }
  return out.sort((a, b) => +a.id.split("_")[1] - +b.id.split("_")[1]);
}

export function loadLocomo(): LocomoConv[] {
  return JSON.parse(readFileSync(join(DATA, "locomo10.json"), "utf8")) as LocomoConv[];
}
