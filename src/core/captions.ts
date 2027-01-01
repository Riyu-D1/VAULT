import type { EngramDB } from "./db.js";
import { countTokens } from "./parse.js";

interface CaptionHit {
  path: string;
  snippet: string;
  tokens: number;
}

/** Attach captions to already delivered turns while preserving their source
 * references and the ranking of the transcript evidence. */
export function deliverTurnCaptions(
  db: EngramDB, lines: string[], hits: CaptionHit[], budget: number,
): string {
  if (!hits.length) return lines.join("\n\n");
  const offset = lines[0]?.startsWith("[1] ") ? 0 : 1;
  const metadata = db.db.prepare("SELECT frontmatter FROM files WHERE path=?");
  let captionBudget: number | undefined;
  const indexByPath = new Map<string, Record<string, unknown>>();
  for (const [i, hit] of hits.entries()) {
    const blockIndex = i + offset;
    const header = lines[blockIndex].slice(0, lines[blockIndex].indexOf("\n") + 1);
    let captions = indexByPath.get(hit.path);
    if (!captions) {
      const row = metadata.get(hit.path) as { frontmatter: string } | undefined;
      try {
        const value: unknown = row && JSON.parse(row.frontmatter).turn_captions;
        captions = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
      } catch {
        captions = {};
      }
      indexByPath.set(hit.path, captions);
    }
    const original = hit.snippet;
    let enhanced = original;
    for (const line of original.split("\n")) {
      const ref = line.match(/^\*\*[^*]+\*\* \(([^)]+)\):/);
      if (!ref || !Object.hasOwn(captions, ref[1])) continue;
      const caption = captions[ref[1]];
      if (typeof caption !== "string" || !caption.trim()) continue;
      const description = caption.replace(/\s+/g, " ").trim();
      if (countTokens(description) > 45) continue;
      const candidate = enhanced.replace(line, () => `${line} [Image caption: ${description}]`);
      const blocks = [...lines];
      blocks[blockIndex] = header + candidate;
      captionBudget ??= Math.min(budget, countTokens(lines.join("\n\n")) + 40);
      if (countTokens(blocks.join("\n\n")) <= captionBudget) enhanced = candidate;
    }
    if (enhanced !== original) {
      lines[blockIndex] = header + enhanced;
      hit.snippet = enhanced;
      hit.tokens += countTokens(enhanced) - countTokens(original);
    }
  }
  return lines.join("\n\n");
}
