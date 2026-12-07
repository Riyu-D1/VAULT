// Deterministic conversation-time resolution shared by indexing and query analysis.
// Dates are ISO calendar days in UTC; coarse expressions become inclusive spans.

export interface TemporalMention {
  start?: string;
  end?: string;
  kind: "exact" | "period" | "none";
  expression?: string;
}

const MONTHS: Record<string, number> = {
  january: 1, february: 2, march: 3, april: 4, may: 5, june: 6,
  july: 7, august: 8, september: 9, october: 10, november: 11, december: 12,
};
const NUM: Record<string, number> = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7,
  eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
};
const WEEKDAYS: Record<string, number> = {
  sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6,
};
const pad = (n: number) => String(n).padStart(2, "0");
const ymd = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;
const iso = (d: Date) => d.toISOString().slice(0, 10);
const refDate = (s: string) => new Date(`${s}T12:00:00Z`);
const plusDays = (d: Date, n: number) => new Date(d.getTime() + n * 86400_000);
const num = (s: string | undefined) => (s ? NUM[s.toLowerCase()] ?? (+s || 1) : 1);
function monthSpan(y: number, m: number) {
  const end = new Date(Date.UTC(y, m, 1));
  end.setUTCDate(end.getUTCDate() - 1);
  return { start: ymd(y, m, 1), end: iso(end) };
}
const yearSpan = (y: number) => ({ start: `${y}-01-01`, end: `${y}-12-31` });

/** Resolve the strongest explicit date expression in text against a reference
 * date (normally the session date or question date). Returns spans for coarse
 * periods rather than inventing exact instants. */
export function resolveTemporalMention(text: string, referenceDate?: string): TemporalMention {
  if (!referenceDate || !/^\d{4}-\d{2}-\d{2}$/.test(referenceDate)) return { kind: "none" };
  const ref = refDate(referenceDate);
  const lower = text.toLowerCase();
  const out = (start: string, end = start, kind: "exact" | "period" = "exact", expression = ""): TemporalMention =>
    ({ start, end, kind, expression });

  const isoM = lower.match(/\b(20\d{2}-\d{2}-\d{2})\b/);
  if (isoM) return out(isoM[1], isoM[1], "exact", isoM[0]);

  const monthDay = lower.match(/\b(january|february|march|april|may|june|july|august|september|october|november|december)\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(20\d{2}))?\b/);
  if (monthDay) {
    const mo = MONTHS[monthDay[1]];
    let y = monthDay[3] ? +monthDay[3] : ref.getUTCFullYear();
    if (!monthDay[3]) {
      const candidate = Date.UTC(y, mo - 1, +monthDay[2]);
      if (/\b(next|upcoming|will|planning|going to)\b/.test(lower)) {
        if (candidate < ref.getTime()) y++;
      } else if (candidate > ref.getTime()) y--;
    }
    const d = ymd(y, mo, +monthDay[2]);
    return out(d, d, "exact", monthDay[0]);
  }

  const ago = lower.match(/\b(\d+|a|an|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+(day|week|month|year)s?\s+ago\b/);
  if (ago) {
    const n = num(ago[1]);
    if (ago[2] === "day") {
      const d = iso(plusDays(ref, -n));
      return out(d, d, "exact", ago[0]);
    }
    if (ago[2] === "week") {
      const center = plusDays(ref, -n * 7);
      return out(iso(plusDays(center, -3)), iso(plusDays(center, 3)), "period", ago[0]);
    }
    if (ago[2] === "month") {
      const d = new Date(Date.UTC(ref.getUTCFullYear(), ref.getUTCMonth() - n, 1));
      const r = monthSpan(d.getUTCFullYear(), d.getUTCMonth() + 1);
      return out(r.start, r.end, "period", ago[0]);
    }
    const r = yearSpan(ref.getUTCFullYear() - n);
    return out(r.start, r.end, "period", ago[0]);
  }

  const weekday = lower.match(/\b(?:(last|this|next)\s+)?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)(?:\s+(?:morning|afternoon|evening|night))?\b/);
  if (weekday) {
    const target = WEEKDAYS[weekday[2]];
    let delta = target - ref.getUTCDay();
    if (weekday[1] === "next") delta += delta <= 0 ? 7 : 0;
    else if (weekday[1] === "last" || !weekday[1]) {
      if (delta >= 0) delta -= 7;
    } else if (weekday[1] === "this" && delta < 0) delta += 7;
    const d = iso(plusDays(ref, delta));
    return out(d, d, "exact", weekday[0]);
  }

  if (/\b(?:the day before yesterday|day before yesterday)\b/.test(lower)) {
    const d = iso(plusDays(ref, -2));
    return out(d, d, "exact", "day before yesterday");
  }
  if (/\byesterday|last night\b/.test(lower)) {
    const d = iso(plusDays(ref, -1));
    return out(d, d, "exact", "yesterday");
  }
  if (/\btoday|this morning|this afternoon|this evening|tonight\b/.test(lower)) {
    return out(referenceDate, referenceDate, "exact", "today");
  }
  if (/\btomorrow\b/.test(lower)) {
    const d = iso(plusDays(ref, 1));
    return out(d, d, "exact", "tomorrow");
  }

  const rel = lower.match(/\b(last|this|next)\s+(week|month|year)\b/);
  if (rel) {
    const dir = rel[1] === "last" ? -1 : rel[1] === "next" ? 1 : 0;
    if (rel[2] === "week") {
      const day = (ref.getUTCDay() + 6) % 7;
      const monday = plusDays(ref, -day + dir * 7);
      return out(iso(monday), iso(plusDays(monday, 6)), "period", rel[0]);
    }
    if (rel[2] === "month") {
      const d = new Date(Date.UTC(ref.getUTCFullYear(), ref.getUTCMonth() + dir, 1));
      const r = monthSpan(d.getUTCFullYear(), d.getUTCMonth() + 1);
      return out(r.start, r.end, "period", rel[0]);
    }
    const r = yearSpan(ref.getUTCFullYear() + dir);
    return out(r.start, r.end, "period", rel[0]);
  }

  const inMonth = lower.match(/\b(?:in|during)\s+(january|february|march|april|may|june|july|august|september|october|november|december)(?:\s+(20\d{2}))?\b/);
  if (inMonth) {
    const mo = MONTHS[inMonth[1]];
    let y = inMonth[2] ? +inMonth[2] : ref.getUTCFullYear();
    if (!inMonth[2] && mo > ref.getUTCMonth() + 1) y--;
    const r = monthSpan(y, mo);
    return out(r.start, r.end, "period", inMonth[0]);
  }
  if (/\bthis year\b/.test(lower)) {
    const r = yearSpan(ref.getUTCFullYear());
    return out(r.start, r.end, "period", "this year");
  }
  return { kind: "none" };
}

export function overlapsRange(start: string | undefined, end: string | undefined, since?: string, until?: string): boolean {
  if (!since && !until) return true;
  const s = start ?? end;
  const e = end ?? start;
  if (!s && !e) return false;
  return (!since || (e ?? s ?? "") >= since) && (!until || (s ?? e ?? "") <= until);
}
