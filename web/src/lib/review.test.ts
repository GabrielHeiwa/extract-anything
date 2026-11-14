import assert from "node:assert/strict";
import { test } from "node:test";
import { byAttention, countReview, filterRows, needsReview } from "./review";

const a = (confidence: string | null, extra: Partial<{ status: string; reviewed: boolean }> = {}) => ({
  status: "answered",
  reviewed: false,
  confidence,
  ...extra,
});

test("needsReview: só respondidas, não revisadas, com confiança média ou baixa", () => {
  assert.equal(needsReview(a("low")), true);
  assert.equal(needsReview(a("medium")), true);
  assert.equal(needsReview(a("high")), false);
  assert.equal(needsReview(a("low", { reviewed: true })), false);
  assert.equal(needsReview(a("low", { status: "not_found" })), false);
  assert.equal(needsReview(null), false);
});

test("countReview separa baixa e média", () => {
  assert.deepEqual(countReview([a("low"), a("medium"), a("medium"), a("high"), a("low", { reviewed: true })]), {
    low: 1,
    medium: 2,
    total: 3,
  });
});

test("filterRows por estado de revisão", () => {
  const rows = [
    { id: 1, values: { x: a("high"), y: null } },
    { id: 2, values: { x: a("medium"), y: a("high") } },
    { id: 3, values: { x: a("low", { reviewed: true }) } },
  ];
  assert.deepEqual(filterRows(rows, "all").map((r) => r.id), [1, 2, 3]);
  assert.deepEqual(filterRows(rows, "review").map((r) => r.id), [2]);
  assert.deepEqual(filterRows(rows, "reviewed").map((r) => r.id), [3]);
});

test("byAttention: baixa primeiro, depois média, empate mantém a ordem", () => {
  const q = (key: string, low: number, medium: number) => ({ key, confidence: { low, medium } });
  const ordered = byAttention([q("a", 0, 0), q("b", 0, 2), q("c", 1, 0), q("d", 0, 0), q("e", 1, 3)]);
  assert.deepEqual(ordered.map((x) => x.key), ["e", "c", "b", "a", "d"]);
});
