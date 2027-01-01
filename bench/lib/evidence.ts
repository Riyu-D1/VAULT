export function deliveredEvidence(context: string, evidence: string[], hypothesis?: string) {
  const deliveredTurnIds = [...new Set([...context.matchAll(/(?:^|\n)(?:\*\*[^*\n]+\*\*|[^\n:]+)\s+\((D\d+:\d+)\):[ \t]*\S/g)].map(m => m[1]))];
  const gold = [...new Set(evidence.flatMap(ref => ref.match(/D\d+:\d+/g) ?? []))];
  const found = gold.filter(id => deliveredTurnIds.includes(id)).length;
  const completeEvidence = gold.length ? found === gold.length : null;
  const abstained = hypothesis === undefined ? undefined :
    /\b(?:i (?:don't|do not) know|not (?:mentioned|provided|specified)|insufficient (?:evidence|information))\b/i.test(hypothesis);
  return { deliveredTurnIds, goldTurnRecall: gold.length ? found / gold.length : null,
    completeEvidence, abstained, abstainedWithCompleteEvidence: abstained && completeEvidence === true };
}
