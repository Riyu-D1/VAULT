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

export function deliveredLmeEvidence(context: string, goldSessions: string[], goldTurns: string[]) {
  const deliveredTurnIds = [...new Set([...context.matchAll(/^\*\*[^*\n]+\*\* \((s\d+:t\d+)\):[ \t]*\S/gm)]
    .map(match => match[1]))];
  const deliveredSessionIds = [...new Set([
    ...deliveredTurnIds.map(id => id.split(":")[0]),
    ...[...context.matchAll(/^\[\d+\] sessions\/[^\n]*?_(s\d+)\.md/gm)].map(match => match[1]),
  ])];
  const found = goldSessions.filter(id => deliveredSessionIds.includes(id)).length;
  const turnsFound = goldTurns.filter(id => deliveredTurnIds.includes(id)).length;
  return {
    deliveredTurnIds, deliveredSessionIds,
    goldSessionRecall: goldSessions.length ? found / goldSessions.length : null,
    completeEvidence: goldSessions.length ? found === goldSessions.length : null,
    goldTurnRecall: goldTurns.length ? turnsFound / goldTurns.length : null,
  };
}
