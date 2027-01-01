import { expect, test } from "vitest";
import { locomoAnswerPrompt } from "../bench/lib/judge.js";

test("LoCoMo reader supports complete lists and grounded inference", () => {
  const prompt = locomoAnswerPrompt("Eva read a novel.", "What has Eva read?");
  expect(prompt).toContain("combine all supported items");
  expect(prompt).toContain("inference grounded in the evidence");
  expect(prompt).toContain("If the evidence is insufficient");
  expect(prompt).toContain("Context:\nEva read a novel.\n\nQuestion: What has Eva read?");
});

import { deliveredEvidence } from "../bench/lib/evidence.js";

test("evidence metrics count rendered turns and flag abstention with complete coverage", () => {
  const context = "**Eva** (D1:1): One.\n\n**Eva** (D1:2): Two.";
  expect(deliveredEvidence(context, ["D1:1", "D1:3"], "I don't know")).toMatchObject({
    deliveredTurnIds: ["D1:1", "D1:2"], goldTurnRecall: 0.5, completeEvidence: false,
  });
  expect(deliveredEvidence(context, ["D1:1"], "Not mentioned").abstainedWithCompleteEvidence).toBe(true);
  expect(deliveredEvidence(context, []).completeEvidence).toBeNull();
});
