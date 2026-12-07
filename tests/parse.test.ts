import { describe, it, expect } from "vitest";
import { parseNote, chunkSections, splitSectionsTest } from "./helpers.js";
import { countTokens } from "../src/core/parse.js";

describe("parseNote", () => {
  it("parses frontmatter, title, tags, links, dates", () => {
    const note = parseNote(
      "Projects/Apollo.md",
      `---
title: Apollo
tags: [space, rocket]
date: 2026-03-02
---
# Apollo

Managed by [[Alice Chen|Alice]] and [[Vendor Delta]]. Review on 2026-03-02.

## Budget

Approved $4.2M on 2026-03-02. Related: [[Zephyr#Lessons]], ![[chart.png|300]] not-a-link-embed-ok is a link though ![[image]] embed.

Inline #propulsion tag and \`#notatag\` in code.
`
    );
    expect(note.title).toBe("Apollo");
    expect(note.tags).toContain("space");
    expect(note.tags).toContain("rocket");
    expect(note.tags).toContain("propulsion");
    expect(note.tags).not.toContain("notatag");
    const targets = note.links.map((l) => l.target);
    expect(targets).toContain("Alice Chen");
    expect(targets).toContain("Vendor Delta");
    expect(targets).toContain("Zephyr");
    expect(note.links.find((l) => l.target === "Zephyr")?.heading).toBe("Lessons");
    expect(note.dates).toContain("2026-03-02");
    expect(note.chunks.length).toBeGreaterThan(0);
    expect(note.entities.some((e) => e.includes("Alice Chen"))).toBe(true);
    expect(note.facts.some((f) => f.date === "2026-03-02")).toBe(true);
  });

  it("handles notes with no frontmatter and no headings", () => {
    const note = parseNote("plain.md", "Just some text about cats.\n\nMore text.");
    expect(note.title).toBe("plain");
    expect(note.chunks.length).toBe(1);
    expect(note.chunks[0].headingPath).toBe("");
  });

  it("counts literal special-token text without crashing", () => {
    expect(countTokens("ordinary text <|endoftext|> more text")).toBeGreaterThan(0);
  });

  it("does not extract wikilinks inside code fences", () => {
    const note = parseNote(
      "n.md",
      "# T\n\n```\n[[Fake Link]] #faketag\n```\n\n[[Real Link]] #realtag"
    );
    expect(note.links.map((l) => l.target)).toEqual(["Real Link"]);
    expect(note.tags).toEqual(["realtag"]);
  });
});

describe("chunking", () => {
  it("splits on headings and packs small sections", () => {
    const sections = splitSectionsTest(
      "# A\n\nshort.\n\n## A.1\n\nlittle.\n\n# B\n\n" + "word ".repeat(600)
    );
    const chunks = chunkSections(sections);
    // B should be its own (big, split) chunk(s); A sections merged
    expect(chunks.some((c) => c.headingPath === "B")).toBe(true);
    for (const c of chunks) {
      expect(c.text.length).toBeGreaterThan(0);
      expect(c.endLine).toBeGreaterThanOrEqual(c.startLine);
    }
  });

  it("splits oversized sections at paragraph boundaries", () => {
    const big = Array.from({ length: 40 }, (_, i) => `Para ${i} ` + "content ".repeat(30)).join("\n\n");
    const chunks = chunkSections(splitSectionsTest(`# Big\n\n${big}`));
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) expect(c.tokens).toBeLessThan(1100);
  });
});

describe("temporal fact extraction", () => {
  it("resolves relative event dates against the session date", () => {
    const note = parseNote(
      "sessions/2023-05-24_s001.md",
      `---\ndate: 2023-05-24\n---\n# Session\n\n**user**: I had a doctor's appointment at 10 AM last Thursday. I went to bed at 2 AM last Wednesday.\n`
    );
    const appt = note.facts.find((f) => f.predicate === "appointment");
    const bed = note.facts.find((f) => f.predicate === "bedtime");
    expect(appt?.eventStart).toBe("2023-05-18");
    expect(appt?.mentionDate).toBe("2023-05-24");
    expect(bed?.eventStart).toBe("2023-05-17");
  });

  it("stores coarse periods as spans", () => {
    const note = parseNote(
      "sessions/2023-04-29_s001.md",
      `---\ndate: 2023-04-29\n---\n# Session\n\n**user**: We had a 7-day family road trip there in February. I bought two plants last month.\n`
    );
    const trip = note.facts.find((f) => f.predicate === "duration_event");
    expect(trip?.eventStart).toBe("2023-02-01");
    expect(trip?.eventEnd).toBe("2023-02-28");
    expect(trip?.temporalKind).toBe("period");
    expect(note.facts.some((f) => f.predicate === "acquired")).toBe(true);
  });
});
