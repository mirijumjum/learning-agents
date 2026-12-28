// The first steps, the functions with buttons and the weeks of the summary.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { FirstSteps, FirstStepsRecord } from "../core/firstSteps";
import { blockAt, functionButtons } from "../core/functions";
import { addDays, weekEnd } from "../core/usage";

function steps(experienced: boolean) {
  let kept: FirstStepsRecord | undefined;
  return new FirstSteps(() => kept, (record) => (kept = record), experienced);
}

describe("first steps", () => {
  it("show until something is asked and a change is kept", () => {
    const first = steps(false);
    assert.deepEqual(first.view(false), { connected: false, asked: false, kept: false });
    first.mark({ asked: true });
    assert.deepEqual(first.view(true), { connected: true, asked: true, kept: false });
    first.mark({ kept: true });
    assert.equal(first.view(true), undefined);
  });

  it("are not for who already knew it, nor for who skips them", () => {
    assert.equal(steps(true).view(true), undefined);
    const first = steps(false);
    first.mark({ over: true });
    first.mark({ asked: true });
    assert.equal(first.view(true), undefined);
  });
});

describe("buttons of the functions", () => {
  it("are those of the smallest one around the cursor", () => {
    const [duck, quack] = [{ name: "Duck", line: 1, start: 0, end: 20 }, { name: "quack", line: 5, start: 4, end: 8 }];
    assert.equal(blockAt([duck, quack], 6), quack);
    assert.equal(blockAt([duck, quack], 12), duck);
    assert.equal(blockAt([duck, quack], 30), undefined);
  });

  it("only appear at the cursor unless something else is chosen", () => {
    assert.deepEqual([undefined, "all", "off", "x"].map(functionButtons), ["cursor", "all", "off", "cursor"]);
  });
});

describe("weeks of the summary", () => {
  it("end today, or whole weeks before", () => {
    assert.equal(weekEnd(0, new Date(2026, 0, 3)), "2026-01-03");
    assert.equal(weekEnd(1, new Date(2026, 0, 3)), "2025-12-27");
    assert.equal(addDays("2026-03-01", -1), "2026-02-28");
  });
});
