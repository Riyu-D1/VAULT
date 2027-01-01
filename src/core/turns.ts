export interface DialogueTurn {
  speaker: string;
  ref?: string;
  text: string;
}

export function dialogueTurns(text: string): DialogueTurn[] {
  const rows: DialogueTurn[] = [];
  for (const paragraph of text.split(/\n{2,}/)) {
    const match = paragraph.trim().match(/^\*\*([^*\n]+)\*\*(?:\s+\(([^)\n]+)\))?:\s*([\s\S]+)$/);
    if (match) rows.push({ speaker: match[1], ref: match[2], text: match[3] });
    else if (paragraph.trim() && rows.length) return [];
  }
  return rows;
}

export function renderTurn(turn: DialogueTurn): string {
  return `**${turn.speaker}**${turn.ref ? ` (${turn.ref})` : ""}: ${turn.text}`;
}
