import { resolveTemporalMention } from "./timeparse.js";

// Deterministic query understanding. No LLM calls: the goal is not to rewrite
// the user's question, only to extract the constraints and answer cues that
// retrieval should honor.

export type QueryType =
  | "temporal"
  | "update"
  | "preference"
  | "count"
  | "comparison"
  | "lookup"
  | "general";

export interface TemporalConstraint {
  since?: string;
  until?: string;
  preferRecent: boolean;
  explicit: boolean;
  text?: string;
  /** True when a future date belongs to the planned event rather than the memory mention. */
  futureEvent?: boolean;
}

export interface QueryAnalysis {
  raw: string;
  type: QueryType;
  terms: string[];
  rareTerms: string[];
  entities: string[];
  phrases: string[];
  temporal: TemporalConstraint;
  cues: {
    preference: boolean;
    /** Main verb in "did I/we <verb>" user-action questions. */
    actionVerb?: string;
    numeric: boolean;
    date: boolean;
    person: boolean;
    current: boolean;
    order: boolean;
    count: boolean;
    enumeration: boolean;
    duration: boolean;
    userCentric: boolean;
  };
}

const STOPWORDS = new Set(
  (
    "a an the and or but of to in on for with at by from as is was were are be been being " +
    "it its this that these those i you he she we they me my mine your yours his her hers our ours their theirs " +
    "do does did done doing have has had having not no yes what when where who whom whose why how which " +
    "can could will would should may might must shall about into over under again once than then there here " +
    "user users assistant conversation conversations session sessions chat chats mention mentioned mentions say says said telling tell told " +
    "ask asks asked answer answers answering question questions information detail details thing things something anything " +
    "give gave given get got getting go goes going went make makes made making take takes took taking use uses used using " +
    "many much total number count order ordered ordering sequence currently recently latest now ago " +
    "time times occasion occasions instance instances earliest latest"
  ).split(" ")
);

const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
  eighteen: 18, nineteen: 19, twenty: 20,
};

const TEMPORAL_EXPR_WORDS = new Set([
  "monday","tuesday","wednesday","thursday","friday","saturday","sunday",
  "week","weeks","month","months","year","years","day","days",
  "today","yesterday","tomorrow","past","last","next","during",
]);

const MONTHS: Record<string, number> = {
  january: 1, february: 2, march: 3, april: 4, may: 5, june: 6,
  july: 7, august: 8, september: 9, october: 10, november: 11, december: 12,
};

const iso = (d: Date) => d.toISOString().slice(0, 10);
const pad = (n: number) => String(n).padStart(2, "0");
const ymd = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;

function monthRange(y: number, m: number): { since: string; until: string } {
  const end = new Date(Date.UTC(y, m, 1));
  end.setUTCDate(end.getUTCDate() - 1);
  return { since: ymd(y, m, 1), until: iso(end) };
}

function addDays(d: Date, n: number): Date {
  return new Date(d.getTime() + n * 86400_000);
}

export function queryTerms(q: string): string[] {
  return [
    ...new Set(
      q
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s'-]/gu, " ")
        .split(/\s+/)
        .flatMap((t) => {
          // Hyphenated compounds are tokenized as separate lexical units by
          // FTS and by conversational text ("gardening-related" vs
          // "gardening"). Keep the compound and add its meaningful parts so
          // one hyphenation choice does not hide otherwise exact evidence.
          const parts = t.split(/[-‐‑‒–—]/u).filter((x) => x.length > 2 && x !== t);
          return [t, ...parts];
        })
        .filter((t) => t.length > 1 && !STOPWORDS.has(t))
    ),
  ];
}

/** Capitalized multiword phrases and quoted strings are high-precision memory anchors. */
function extractAnchors(q: string): { entities: string[]; phrases: string[] } {
  const phrases = [...q.matchAll(/["“]([^"”]{2,100})["”]/g)].map((m) => m[1].trim()).filter(Boolean);
  const entities: string[] = [];
  const re = /\b([A-Z][\w'.-]*(?:\s+(?:of|the|de|van|von|and)?\s*[A-Z][\w'.-]*){0,4})\b/g;
  for (const m of q.matchAll(re)) {
    const e = m[1].trim();
    if (e.length >= 3 && !/^(What|When|Where|Who|Why|How|Did|Do|Does|Is|Are|Was|Were|Have|Has|Can|Could|Would|Should)\b/.test(e)) {
      entities.push(e);
    }
  }
  return { entities: [...new Set(entities)], phrases };
}

export function parseTemporalConstraint(q: string, now: Date): TemporalConstraint {
  const lower = q.toLowerCase();
  const t: TemporalConstraint = { preferRecent: false, explicit: false };
  const finish = (since?: string, until?: string, text?: string): TemporalConstraint => ({
    since,
    until,
    preferRecent: t.preferRecent,
    explicit: !!(since || until),
    text,
  });

  // ISO date or month.
  const isoM = lower.match(/\b(\d{4})-(\d{2})(?:-(\d{2}))?\b/);
  if (isoM) {
    if (isoM[3]) return finish(isoM[0], isoM[0], isoM[0]);
    const r = monthRange(+isoM[1], +isoM[2]);
    return finish(r.since, r.until, isoM[0]);
  }

  // Month name, optionally with year. A bare month means the most recent such
  // month at or before "now" (not always now's year).
  const myM = lower.match(
    /\b(january|february|march|april|may|june|july|august|september|october|november|december)(?:\s+(?:of\s+)?(20\d{2}))?\b/
  );
  if (myM) {
    const mo = MONTHS[myM[1]];
    let y = myM[2] ? +myM[2] : now.getUTCFullYear();
    if (!myM[2] && (mo > now.getUTCMonth() + 1)) y -= 1;
    const r = monthRange(y, mo);
    return finish(r.since, r.until, myM[0]);
  }

  const yearM = lower.match(/\b(?:in|during|of)\s+(20\d{2})\b/) ?? lower.match(/\b(20\d{2})\b/);
  if (yearM) return finish(`${yearM[1]}-01-01`, `${yearM[1]}-12-31`, yearM[1]);

  const seasonM = lower.match(/\b(spring|summer|fall|autumn|winter)(?:\s+(?:of\s+)?(20\d{2}))?\b/);
  if (seasonM) {
    let y = seasonM[2] ? +seasonM[2] : now.getUTCFullYear();
    const s = seasonM[1];
    const startMonth = s === "spring" ? 3 : s === "summer" ? 6 : s === "winter" ? 12 : 9;
    if (!seasonM[2] && startMonth > now.getUTCMonth() + 1) y -= 1;
    if (s === "winter") return finish(`${y}-12-01`, `${y + 1}-02-28`, s);
    const endMonth = startMonth + 2;
    const end = new Date(Date.UTC(y, endMonth, 1));
    end.setUTCDate(end.getUTCDate() - 1);
    return finish(ymd(y, startMonth, 1), iso(end), s);
  }

  const nword = (s: string | undefined) => (s ? (NUMBER_WORDS[s] ?? (+s || 1)) : 1);
  const agoM = lower.match(
    /\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+(day|week|month|year)s?\s+ago\b/
  );
  if (agoM) {
    const n = nword(agoM[1]);
    const unit = agoM[2];
    if (unit === "day") {
      const d = iso(addDays(now, -n));
      return finish(d, d, agoM[0]);
    }
    if (unit === "week") {
      const center = addDays(now, -n * 7);
      return finish(iso(addDays(center, -3)), iso(addDays(center, 3)), agoM[0]);
    }
    if (unit === "month") {
      const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - n, 1));
      const r = monthRange(d.getUTCFullYear(), d.getUTCMonth() + 1);
      return finish(r.since, r.until, agoM[0]);
    }
    const y = now.getUTCFullYear() - n;
    return finish(`${y}-01-01`, `${y}-12-31`, agoM[0]);
  }

  const relM = lower.match(
    /\b(?:in the (?:last|past)|past|last)\s+(\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)?\s*(day|week|month|year)s?\b/
  );
  if (relM) {
    const n = nword(relM[1]);
    const mult = { day: 1, week: 7, month: 30, year: 365 }[relM[2] as "day" | "week" | "month" | "year"];
    return finish(iso(addDays(now, -n * mult)), iso(now), relM[0]);
  }

  if (/\b(yesterday|today|recent|recently|latest|currently|now|most recent|this week|this month)\b/.test(lower)) {
    t.preferRecent = true;
    if (lower.includes("yesterday")) return finish(iso(addDays(now, -1)), iso(now), "yesterday");
    if (lower.includes("today")) return finish(iso(now), iso(now), "today");
    if (lower.includes("this week")) return finish(iso(addDays(now, -7)), iso(now), "this week");
    if (lower.includes("this month")) return finish(iso(addDays(now, -30)), iso(now), "this month");
  }
  // Shared conversational forms not covered above: weekdays, last month as
  // calendar spans, and the very common benchmark phrase "this year". Future
  // planning expressions ("next week", "tomorrow") are event times, not memory
  // mention times: evidence about a future meal/trip/appointment is normally
  // written before the question date, so constraining session dates to the
  // future window would actively hide the correct memory. Verbatim keeps this
  // mention-time/event-time distinction explicit in its resolver.
  const futurePlanning = /\b(?:next\s+(?:week|month|year|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|tomorrow)\b/.test(lower);
  const tm = resolveTemporalMention(q, iso(now));
  if (futurePlanning && tm.kind !== "none" && tm.start) return { preferRecent: false, explicit: false, text: tm.expression, futureEvent: true };
  if (tm.kind !== "none" && tm.start) return finish(tm.start, tm.end ?? tm.start, tm.expression);
  return t;
}


export function analyzeQuery(raw: string, now = new Date()): QueryAnalysis {
  const lower = raw.toLowerCase();
  const temporal = parseTemporalConstraint(raw, now);
  // When a temporal expression was consumed into a constraint ("in January",
  // "two months ago"), its words must not also act as lexical evidence terms:
  // sessions dated January rarely contain the literal word "January", so these
  // terms are pure noise for both BM25 coverage and strict-AND matching.
  const stripTemporal = temporal.explicit || temporal.preferRecent || temporal.futureEvent === true;
  const terms = queryTerms(raw).filter((t) => {
    if (!stripTemporal) return true;
    if (TEMPORAL_EXPR_WORDS.has(t)) return false;
    if (MONTHS[t] !== undefined) return false;
    if (NUMBER_WORDS[t] !== undefined && temporal.explicit) return false;
    return true;
  });
  const anchors = extractAnchors(raw);
  const entities = anchors.entities.filter((e) => !stripTemporal || (!TEMPORAL_EXPR_WORDS.has(e.toLowerCase()) && MONTHS[e.toLowerCase()] === undefined));
  const phrases = anchors.phrases;
  const current = /\b(current|currently|now|latest|still|today|newest|up to date|at present)\b/.test(lower);
  const count = /\b(how many|number of|count of|total number|how often|how much)\b/.test(lower);
  const order = /\b(order|sequence|chronological|first|then|before|after|timeline)\b/.test(lower);
  const preference = /\b(favorite|favourite|prefer|preference|like|love|enjoy|hate|dislike|into|fan of)\b/.test(lower);
  const duration = /\b(how long|duration|for how many|since when)\b/.test(lower);
  const numeric = count || /\b(how much|what size|what time|what year|which year|how old)\b/.test(lower);
  const date = temporal.explicit || /\b(when|what date|which day|what month|what year)\b/.test(lower);
  const person = /\b(who|with whom|whose|person|friend|coworker|colleague|partner)\b/.test(lower) || entities.length > 0;
  const userCentric = /\b(i|me|my|mine|we|our|user)\b/.test(lower);
  const enumeration =
    /^(?:list|name|enumerate)\b/.test(lower) ||
    /^(?:what|which)\s+(?:(?:kind|kinds|type|types) of\s+)?(?:[a-z-]+\s+){0,3}[a-z-]{3,}s\s+(?:did|do|does|has|have|had|were|are|can)\b/.test(lower) ||
    /^(?:what are|which of)\b.{0,100}\b(?:goals|activities|interests|hobbies|places|items|experiences)\b/.test(lower) ||
    /^(?:what|which)\b.{0,100}\b(?:in common|share)\??$/.test(lower);
  const actionM = lower.match(/\b(?:did|do|have|had)\s+(?:i|we)\s+(?:ever\s+)?([a-z][a-z-]+)/) ??
    raw.match(/\b(?:did|does|do|has|have|had)\s+(?:[A-Z][\w'-]*\s+){1,3}([a-z][a-z-]+)/);
  const actionVerb = actionM && !/^(do|doing|done|have|had|get|got|go|went|say|said|tell|told)$/.test(actionM[1]) ? actionM[1] : undefined;

  let type: QueryType = "general";
  if (count) type = "count";
  else if (temporal.explicit || order || date) type = "temporal";
  else if (current || /\b(change|changed|update|updated|switch|switched|replace|replaced|used to|anymore)\b/.test(lower)) type = "update";
  else if (temporal.preferRecent) type = "temporal";
  else if (preference) type = "preference";
  else if (/\b(vs|versus|compare|difference between|better|worse)\b/.test(lower)) type = "comparison";
  else if (/\b(what is|what's|who is|who's|where is|name of|which)\b/.test(lower)) type = "lookup";

  // Terms most likely to discriminate evidence: longest first, then capitalized
  // anchor terms. This is not an expansion step — only a weighting order.
  const rareTerms = [...new Set([...entities.flatMap((e) => queryTerms(e)), ...terms])]
    .sort((a, b) => b.length - a.length)
    .slice(0, 12);

  return {
    raw,
    type,
    terms,
    rareTerms,
    entities,
    phrases,
    temporal,
    cues: { preference, numeric, date, person, current, order, count, enumeration, duration, userCentric, actionVerb },
  };
}

export function termInText(term: string, textLower: string): boolean {
  // Light suffix tolerance ("appointment" ≈ "appointments") without a stemmer dependency.
  if (textLower.includes(term)) return true;
  if (term.length > 4 && textLower.includes(term.slice(0, -1))) return true;
  if (!term.endsWith("s") && textLower.includes(term + "s")) return true;
  return false;
}

export function termCoverage(terms: string[], text: string): { matched: string[]; coverage: number } {
  const lower = text.toLowerCase();
  const matched = terms.filter((t) => termInText(t, lower));
  return { matched, coverage: terms.length ? matched.length / terms.length : 0 };
}
