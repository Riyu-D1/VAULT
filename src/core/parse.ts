import matter from "gray-matter";
import { encode } from "gpt-tokenizer";
import { resolveTemporalMention } from "./timeparse.js";

export interface ParsedLink {
  target: string; // note name/path as written (no # or ^ suffix)
  heading?: string; // #heading suffix if present
  block?: string; // #^block suffix
  alias?: string;
  embed: boolean; // ![[...]]
  line: number;
}

export interface ParsedSection {
  headingPath: string[]; // breadcrumb, e.g. ["Projects","Apollo"]
  level: number; // 0 = preamble before first heading
  text: string;
  startLine: number; // 1-based, inclusive
  endLine: number; // inclusive
}

export interface Chunk {
  headingPath: string;
  text: string;
  startLine: number;
  endLine: number;
  tokens: number;
}

export interface ParsedFact {
  text: string;
  date: string; // ISO yyyy-mm-dd (best effort)
  subject: string;
  predicate: string;
  object: string;
  validFrom?: string;
  validTo?: string;
  mentionDate?: string;
  eventStart?: string;
  eventEnd?: string;
  temporalKind?: string;
  bank?: string;
  agent?: string;
  sourceType?: string;
  sourceRef?: string;
  writtenAt?: string;
  confidence: number;
  importance: number;
  source: string;
}

export interface ParsedNote {
  path: string;
  title: string;
  frontmatter: Record<string, unknown>;
  content: string; // body without frontmatter
  tags: string[];
  links: ParsedLink[];
  entities: string[];
  facts: ParsedFact[];
  dates: string[]; // all ISO dates associated with the note
  chunks: Chunk[];
}

const WIKILINK_RE = /(!)?\[\[([^\]|#^]+?)(?:#(\^?[^\]|]+))?(?:\|([^\]]+))?\]\]/g;
const INLINE_TAG_RE = /(^|\s)#([A-Za-z][\w/-]*)/g;
const CAPITAL_PHRASE_RE = /\b([A-Z][\w'.-]*(?:\s+(?:of|the|de|van|von|and)?\s*[A-Z][\w'.-]*){1,3})\b/g;
const HEADING_RE = /^(#{1,6})\s+(.+?)\s*#*\s*$/;
const FENCE_RE = /^(```|~~~)/;
const ISO_DATE_RE = /\b(\d{4}-\d{2}-\d{2})\b/g;
const FILENAME_DATE_RE = /(\d{4}-\d{2}-\d{2})/;
const MONTH_DATE_RE =
  /\b(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b/g;
const MONTH_ONLY_RE =
  /\b(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{4})\b/g;

const MONTHS: Record<string, number> = {
  january: 1, february: 2, march: 3, april: 4, may: 5, june: 6,
  july: 7, august: 8, september: 9, october: 10, november: 11, december: 12,
};

export const countTokens = (text: string): number => encode(text, { allowedSpecial: "all" }).length;

function parseDateish(y: number, m: number, d = 1): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${y}-${pad(m)}-${pad(d)}`;
}

function* lineIter(text: string): Generator<{ line: string; no: number }> {
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) yield { line: lines[i], no: i + 1 };
}

/** Strip code spans/fences where appropriate and scan links+tags. */
function extractLinksAndTags(body: string): { links: ParsedLink[]; tags: string[] } {
  const links: ParsedLink[] = [];
  const tags = new Set<string>();
  let inFence = false;
  for (const { line, no } of lineIter(body)) {
    if (FENCE_RE.test(line.trim())) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const noCode = line.replace(/`[^`]*`/g, "");
    for (const m of noCode.matchAll(WIKILINK_RE)) {
      const raw = (m[2] ?? "").trim();
      if (!raw) continue;
      const suffix = m[3]?.trim();
      links.push({
        target: raw.replace(/\.md$/i, ""),
        heading: suffix && !suffix.startsWith("^") ? suffix : undefined,
        block: suffix?.startsWith("^") ? suffix.slice(1) : undefined,
        alias: m[4]?.trim() || undefined,
        embed: !!m[1],
        line: no,
      });
    }
    for (const m of noCode.matchAll(INLINE_TAG_RE)) {
      const tag = m[2].replace(/\/+$/, "");
      if (tag.length > 0) tags.add(tag.toLowerCase());
    }
  }
  return { links, tags: [...tags] };
}

/** Split body into heading-delimited sections preserving breadcrumbs. */
export function splitSections(body: string): ParsedSection[] {
  const sections: ParsedSection[] = [];
  const stack: { level: number; title: string }[] = [];
  let cur: { headingPath: string[]; level: number; lines: string[]; startLine: number } = {
    headingPath: [],
    level: 0,
    lines: [],
    startLine: 1,
  };
  let inFence = false;
  const flush = (endLine: number) => {
    const text = cur.lines.join("\n").trimEnd();
    if (text.trim().length > 0) {
      sections.push({
        headingPath: cur.headingPath,
        level: cur.level,
        text,
        startLine: cur.startLine,
        endLine,
      });
    }
  };
  let lastLine = 0;
  for (const { line, no } of lineIter(body)) {
    lastLine = no;
    if (FENCE_RE.test(line.trim())) {
      inFence = !inFence;
      cur.lines.push(line);
      continue;
    }
    const h = !inFence && line.match(HEADING_RE);
    if (h) {
      flush(no - 1);
      const level = h[1].length;
      const title = h[2].trim();
      while (stack.length && stack[stack.length - 1].level >= level) stack.pop();
      stack.push({ level, title });
      cur = { headingPath: stack.map((s) => s.title), level, lines: [line], startLine: no };
    } else {
      cur.lines.push(line);
    }
  }
  flush(lastLine);
  return sections;
}

const TARGET_TOKENS = 400;
const HARD_MAX = 900;

/** Pack sections into retrieval chunks; split oversized sections on blank lines. */
export function chunkSections(sections: ParsedSection[]): Chunk[] {
  const chunks: Chunk[] = [];
  const cache = new Map<string, number>();
  const tok = (t: string) => {
    let v = cache.get(t);
    if (v === undefined) {
      v = countTokens(t);
      cache.set(t, v);
    }
    return v;
  };
  const hp = (s: ParsedSection) => s.headingPath.join(" > ");
  let buf: ParsedSection[] = [];
  let bufTokens = 0;
  const emitBuf = () => {
    if (!buf.length) return;
    const text = buf.map((s) => s.text).join("\n\n");
    chunks.push({
      headingPath: hp(buf[0]),
      text,
      startLine: buf[0].startLine,
      endLine: buf[buf.length - 1].endLine,
      tokens: bufTokens,
    });
    buf = [];
    bufTokens = 0;
  };
  const emitSplit = (s: ParsedSection) => {
    // split big section on paragraph boundaries
    const paras = s.text.split(/\n{2,}/);
    let part: string[] = [];
    let partTok = 0;
    let linesBefore = s.startLine;
    const pushPart = (endLine: number) => {
      if (!part.length) return;
      const text = part.join("\n\n");
      chunks.push({ headingPath: hp(s), text, startLine: linesBefore, endLine, tokens: partTok });
      part = [];
      partTok = 0;
      linesBefore = endLine + 1;
    };
    let cursor = s.startLine;
    for (const p of paras) {
      const pTok = tok(p);
      const pLines = p.split("\n").length;
      if (partTok + pTok > HARD_MAX && part.length) pushPart(cursor - 1);
      part.push(p);
      partTok += pTok;
      cursor += pLines + 1;
    }
    pushPart(s.endLine);
  };
  for (const s of sections) {
    const sTok = tok(s.text);
    if (sTok > HARD_MAX) {
      emitBuf();
      emitSplit(s);
      continue;
    }
    if (bufTokens + sTok > TARGET_TOKENS) emitBuf();
    buf.push(s);
    bufTokens += sTok;
  }
  emitBuf();
  return chunks;
}

function sentencePieces(text: string): { text: string; speaker: string; turnId?: string }[] {
  const out: { text: string; speaker: string; turnId?: string }[] = [];
  for (const para of text.split(/\n{2,}/)) {
    const m = para.trim().match(/^\*\*(user|assistant|[\w .-]{2,40})\*\*(?:\s+\(([^)]*)\))?:\s*/i);
    const speaker = m ? m[1].toLowerCase() : "note";
    const body = m ? para.trim().slice(m[0].length) : para;
    for (const piece of body.split(/(?<=[.!?])\s+(?=[A-Z“"'\[])|\n+/)) {
      const t = piece.trim().replace(/\s+/g, " ");
      if (t.length > 8) out.push({ text: t, speaker, turnId: m?.[2] });
    }
  }
  return out;
}

function cleanObject(s: string): string {
  return s
    .replace(/^(a|an|the)\s+/i, "")
    .replace(/\s+(?:and|but|because|so|which|that)\s+.+$/i, "")
    .replace(/[.!?\s]+$/g, "")
    .trim()
    .slice(0, 140);
}

function provenanceFromText(text: string): Partial<Pick<ParsedFact, "bank" | "agent" | "sourceType" | "sourceRef" | "writtenAt">> {
  const m = text.match(/<!--\s*provenance:([^>]*?)\s*-->/i);
  if (!m) return {};
  const out: Record<string, string> = {};
  for (const part of m[1].split(/[\s;]+/)) {
    const kv = part.match(/^([A-Za-z_][\w-]*)=(.*)$/);
    if (kv) out[kv[1].toLowerCase()] = decodeURIComponent(kv[2]);
  }
  return {
    bank: out.bank,
    agent: out.agent,
    sourceType: out.source_type ?? out.sourcetype,
    sourceRef: out.source_ref ?? out.sourceref,
    writtenAt: out.written_at ?? out.writtenat,
  };
}

function extractFacts(text: string, fallbackDate?: string): ParsedFact[] {
  const facts: ParsedFact[] = [];
  const push = (
    piece: { text: string; speaker: string; turnId?: string },
    predicate: string,
    object: string,
    confidence: number,
    importance: number,
    subject = piece.speaker === "note" ? "user" : piece.speaker
  ) => {
    const obj = cleanObject(object);
    if (!obj || obj.length < 2) return;
    const mentionDate = fallbackDate ?? "";
    const temporal = resolveTemporalMention(piece.text, mentionDate);
    const date = temporal.start ?? mentionDate;
    if (!date) return;
    const usedTo = /\b(used to|no longer|not anymore|previously|before)\b/i.test(piece.text);
    const nowish = /\b(now|currently|these days|recently|today)\b/i.test(piece.text);
    facts.push({
      text: piece.text.slice(0, 500),
      date,
      subject,
      predicate,
      object: obj,
      validFrom: usedTo ? undefined : (temporal.start ?? date),
      validTo: usedTo ? date : (temporal.end && temporal.end !== temporal.start ? temporal.end : undefined),
      mentionDate,
      eventStart: temporal.start,
      eventEnd: temporal.end,
      temporalKind: temporal.kind,
      ...provenanceFromText(piece.text),
      confidence: confidence + (nowish ? 0.08 : 0) + (temporal.kind === "exact" ? 0.04 : 0),
      importance,
      source: piece.speaker,
      ...(piece.turnId ? { sourceRef: piece.turnId } : {}),
    });
  };

  for (const piece of sentencePieces(text)) {
    const t = piece.text;
    // Assistant-authored first-person text is not a user memory. Assistant
    // statements can still become low-confidence dated mentions below.
    if (piece.speaker !== "assistant") {
      let m: RegExpMatchArray | null;
      if ((m = t.match(/\b(?:my|our)\s+(?:favorite|favourite)\s+([\w' -]{2,45}?)\s+(?:is|was)\s+([^.;!?]{2,140})/i))) {
        push(piece, `favorite:${m[1].toLowerCase().trim()}`, m[2], 0.93, 0.9);
      }
      if ((m = t.match(/\bi\s+(really\s+)?(like|love|enjoy|prefer|hate|dislike)\s+([^.;!?]{2,140})/i))) {
        push(piece, m[2].toLowerCase(), m[3], 0.9, 0.82);
      }
      if ((m = t.match(/\bmy\s+([\w' -]{2,45}?)\s+(?:is|was)\s+([^.;!?]{2,140})/i))) {
        push(piece, `attribute:${m[1].toLowerCase().trim()}`, m[2], 0.88, 0.82);
      }
      if ((m = t.match(/\bi(?:'m| am)\s+(?:a|an)\s+([^.;!?]{2,100})/i))) {
        push(piece, "is_a", m[1], 0.78, 0.72);
      }
      if ((m = t.match(/\bi\s+(?:currently\s+)?use\s+([^.;!?]{2,120})/i))) push(piece, "uses", m[1], 0.86, 0.78);
      if ((m = t.match(/\bi\s+work\s+(at|for|as)\s+([^.;!?]{2,120})/i))) push(piece, `work_${m[1].toLowerCase()}`, m[2], 0.9, 0.86);
      if ((m = t.match(/\bi\s+live\s+in\s+([^.;!?]{2,100})/i))) push(piece, "lives_in", m[1], 0.9, 0.84);
      if ((m = t.match(/\bi\s+graduated\s+with\s+([^.;!?]{2,100})/i))) push(piece, "graduated_with", m[1], 0.92, 0.82);
      if ((m = t.match(/\bi\s+(adopted|started(?:\s+taking)?|attended|watched|went to|completed|joined|had|scheduled)\s+([^.;!?]{2,140})/i))) {
        push(piece, m[1].toLowerCase().replace(/\s+/g, "_"), m[2], 0.74, 0.68);
      }
      if ((m = t.match(/\bi\s+(?:just\s+)?(?:got|bought|purchased|received|picked up|acquired)\s+([^.;!?]{2,150})/i))) {
        push(piece, "acquired", m[1], 0.82, 0.76);
      }
      if ((m = t.match(/\b(?:a|an)\s+(\d+|one|two|three|four|five|six|seven|eight|nine|ten)[- ](day|week|month)s?\s+([^.;!?]{2,100}?(?:trip|vacation|ride|hike|stay|retreat|project|course|camp|camping)[^.;!?]{0,80})/i))) {
        push(piece, "duration_event", `${m[1]} ${m[2]} ${m[3]}`, 0.86, 0.84);
      }
      if ((m = t.match(/\bi\s+(?:just\s+)?(?:got back|came back|returned)\s+from\s+([^.;!?]{2,150})/i))) {
        push(piece, "returned_from", m[1], 0.82, 0.76);
      }
      if ((m = t.match(/\bi\s+(went|traveled|drove|flew|hiked|camped|stayed|moved|ran|walked)\s+([^.;!?]{2,150})/i))) {
        push(piece, m[1].toLowerCase(), m[2], 0.76, 0.7);
      }
      if ((m = t.match(/\b(?:doctor(?:'s)?|dentist(?:'s)?|therapy|medical)?\s*appointment\s+(?:is|was|at|on)\s+([^.;!?]{1,100})/i))) {
        push(piece, "appointment", m[1], 0.82, 0.78);
      }
      if ((m = t.match(/\bi\s+(?:didn't|did not|couldn't|could not)?\s*(?:get|go|went)?\s*to bed\s+(?:until|at)?\s*([^.;!?]{1,80})/i))) {
        push(piece, "bedtime", m[1], 0.78, 0.72);
      }
    }
    // Preserve first-person episodic statements even when no semantic pattern
    // fires. Temporal/numeric/user-action mentions are the evidence needed for
    // multi-session aggregation, so they outrank generic assistant mentions.
    if (ISO_DATE_RE.test(t) || MONTH_DATE_RE.test(t) || fallbackDate) {
      const already = facts.some((f) => f.text === t.slice(0, 500));
      const firstPerson = /\b(i|me|my|mine|we|our)\b/i.test(t);
      const explicitTime = resolveTemporalMention(t, fallbackDate).kind !== "none";
      const numericOrClock = /\b(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten)\b|\b\d{1,2}(?::\d{2})?\s*(?:am|pm)\b/i.test(t);
      const importance = firstPerson ? (explicitTime || numericOrClock ? 0.56 : 0.44) : 0.34;
      if (!already) push(piece, firstPerson ? "event_mention" : "mentioned", t.slice(0, 180), firstPerson ? 0.56 : 0.4, importance);
    }
  }
  const seen = new Set<string>();
  return facts.filter((f) => {
    const key = `${f.subject}|${f.predicate}|${f.object}|${f.date}|${f.text.slice(0, 80)}`.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, 400);
}

function extractEntities(links: ParsedLink[], text: string): string[] {
  const ents = new Set<string>();
  for (const l of links) {
    const base = l.target.split("/").pop()!.trim();
    if (base.length >= 2 && !/^\d/.test(base)) ents.add(base);
  }
  let inFence = false;
  for (const { line } of lineIter(text)) {
    if (FENCE_RE.test(line.trim())) {
      inFence = !inFence;
      continue;
    }
    if (inFence || /^#{1,6}\s/.test(line)) continue;
    const noCode = line.replace(/`[^`]*`/g, "").replace(WIKILINK_RE, " ");
    for (const m of noCode.matchAll(CAPITAL_PHRASE_RE)) {
      const e = m[1].trim();
      if (e.length >= 4 && e.length <= 60) ents.add(e);
    }
  }
  return [...ents].slice(0, 200);
}

function collectDates(
  path: string,
  fm: Record<string, unknown>,
  body: string
): string[] {
  const dates = new Set<string>();
  for (const key of ["date", "created", "updated", "modified", "published"]) {
    const v = fm[key];
    if (v instanceof Date && !isNaN(+v)) dates.add(v.toISOString().slice(0, 10));
    else if (typeof v === "string") {
      const m = v.match(FILENAME_DATE_RE);
      if (m) dates.add(m[1]);
    }
  }
  const fmDate = path.match(FILENAME_DATE_RE);
  if (fmDate) dates.add(fmDate[1]);
  for (const m of body.matchAll(ISO_DATE_RE)) dates.add(m[1]);
  for (const m of body.matchAll(MONTH_DATE_RE)) {
    const mo = MONTHS[m[1].toLowerCase()];
    if (mo) dates.add(parseDateish(+m[3], mo, +m[2]));
  }
  for (const m of body.matchAll(MONTH_ONLY_RE)) {
    const mo = MONTHS[m[1].toLowerCase()];
    if (mo) dates.add(parseDateish(+m[2], mo));
  }
  return [...dates];
}

export function parseNote(path: string, raw: string): ParsedNote {
  const gm = matter(raw);
  const fm = (gm.data ?? {}) as Record<string, unknown>;
  const body = gm.content;
  const { links, tags: inlineTags } = extractLinksAndTags(body);
  const fmTags = Array.isArray(fm.tags)
    ? fm.tags.map((t) => String(t).toLowerCase())
    : typeof fm.tags === "string"
      ? [fm.tags.toLowerCase()]
      : [];
  const tags = [...new Set([...fmTags, ...inlineTags])];
  const sections = splitSections(body);
  const chunks = chunkSections(sections);
  const firstH1 = body.match(/^#\s+(.+)$/m);
  const title =
    (typeof fm.title === "string" && fm.title) ||
    (firstH1 ? firstH1[1].trim() : path.replace(/\.md$/i, "").split("/").pop()!);
  const dates = collectDates(path, fm, body);
  const facts = extractFacts(body, dates[0]);
  const entities = extractEntities(links, body);
  return {
    path,
    title: String(title),
    frontmatter: fm,
    content: body,
    tags,
    links,
    entities,
    facts,
    dates,
    chunks,
  };
}
