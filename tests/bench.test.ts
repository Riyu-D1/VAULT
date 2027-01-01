import { expect, test } from "vitest";
import { locomoAnswerPrompt } from "../bench/lib/judge.js";

test("LoCoMo reader supports complete lists and grounded inference", () => {
  const prompt = locomoAnswerPrompt("Eva read a novel.", "What has Eva read?");
  expect(prompt).toContain("combine all supported items");
  expect(prompt).toContain("inference grounded in the evidence");
  expect(prompt).toContain("If the evidence is insufficient");
  expect(prompt).toContain("Context:\nEva read a novel.\n\nQuestion: What has Eva read?");
});
