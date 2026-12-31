// The cases that both extensions must pass (extensions/shared-tests).
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { findChecks, joinChecks, partsWith } from "../core/check";
import { leftOf } from "../core/completion";
import { type Inside, containerArguments } from "../core/container";
import { type Correction, correctionsIn } from "../core/corrections";
import { GAP, lineIn, partsFor } from "../core/fileParts";
import { riskOf } from "../core/permissions";
import { schemaParts } from "../core/databaseSchema";
import { globMatcher } from "../core/glob";
import { outlineOf, outlineText } from "../core/outline";
import { failuresIn, isTestFile, narrowCheck, testCommand } from "../core/relatedTests";
import { isSecret } from "../core/repository";
import { proposalSoFar } from "../core/proposalText";
import { restAfter } from "../core/rest";
import { riskOf as riskOfChange } from "../core/risk";
import { Secrets } from "../core/secrets";
import { isSensitive, mayHoldSecrets, toFull } from "../core/workspace";

const cases = <T>(name: string) => JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", "..", "shared-tests", name), "utf8")) as T[];

describe("shared cases", () => {
  for (const { name, text, hidden } of cases<{ name: string; text: string; hidden: string[] }>("secrets.json")) {
    it(`secrets: ${name}`, () => {
      const secrets = new Secrets("abc123");
      const sent = secrets.hide(text);
      let expected = text;
      hidden.forEach((value, i) => (expected = expected.split(value).join(`HIDDEN_SECRET_abc123_0000${i + 1}`)));
      assert.equal(sent, expected);
      assert.equal(secrets.show(sent), text);
      assert.equal(secrets.hide(sent), sent);
    });
  }

  it("globs", () => {
    for (const { pattern, like, unlike } of cases<{ pattern: string; like: string[] | null; unlike: string[] | null }>("globs.json")) {
      const matcher = globMatcher(pattern);
      assert.equal(matcher === undefined, like === null, pattern);
      like?.forEach((name) => assert.ok(matcher!(name), `${pattern} is like ${name}`));
      unlike?.forEach((name) => assert.ok(!matcher!(name), `${pattern} is not like ${name}`));
    }
  });

  it("outlines", () => {
    for (const { path: name, text, outline } of cases<{ path: string; text: string; outline: string }>("outlines.json")) {
      assert.equal(outlineText(name, text.split("\n").length, outlineOf(text, name.endsWith(".md"))), outline);
    }
  });

  it("some tests", () => {
    for (const { command, files, name, script, run } of cases<{ command: string; files: string[]; name: string; script: string; run: string | null }>("testRuns.json")) {
      assert.equal(testCommand(command, files, name, script) ?? null, run, `${command} ${files.join(" ")} ${name}`);
    }
  });

  it("the tests that fail", () => {
    for (const { name, output, failures } of cases<{ name: string; output: string; failures: string[] }>("failures.json")) {
      assert.deepEqual(failuresIn(output), failures, name);
    }
  });

  it("schemas", () => {
    for (const { name, schema, contains, shown } of cases<{ name: string; schema: string; contains: string | null; shown: string }>("schemas.json")) {
      assert.equal(schemaParts(schema, contains ?? undefined), shown, name);
    }
  });

  it("paths", () => {
    const root = path.join(os.tmpdir(), "a-project");
    for (const { path: name, allowed, sensitive, mayHoldSecrets: secrets, neverRead } of cases<{ path: string; allowed: boolean; sensitive: boolean; mayHoldSecrets: boolean; neverRead: boolean }>("paths.json")) {
      if (allowed) {
        assert.ok(toFull(root, name).startsWith(root), name);
        assert.deepEqual([isSensitive(name), mayHoldSecrets(name), isSecret(name)], [sensitive, secrets, neverRead], name);
      } else {
        assert.throws(() => toFull(root, name), name);
      }
    }
  });

  it("commands", () => {
    for (const { command, risky } of cases<{ command: string; risky: boolean }>("commands.json")) {
      assert.equal(riskOf(command) !== undefined, risky, command);
    }
  });

  it("checks", () => {
    for (const { files, changed = [], check } of cases<{ files: Record<string, string>; changed?: string[]; check: string | null }>("checks.json")) {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "patogramer-"));
      try {
        for (const [name, content] of Object.entries(files)) {
          fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
          fs.writeFileSync(path.join(root, name), content);
        }
        assert.equal(joinChecks(partsWith(findChecks(root), changed)) ?? null, check, Object.keys(files).join(", "));
      } finally {
        fs.rmSync(root, { recursive: true });
      }
    }
  });

  it("related tests", () => {
    for (const { path: name, isTest } of cases<{ path: string; isTest: boolean }>("testFiles.json")) {
      assert.equal(isTestFile(name), isTest, name);
    }
    for (const { command, tests, script, narrowed } of cases<{ command: string; tests: string[]; script: string; narrowed: string | null }>("relatedTests.json")) {
      assert.equal(narrowCheck(command, tests, script) ?? null, narrowed, command);
    }
  });

  it("risk", () => {
    for (const { path: name, before, after, level, reason } of cases<{ path: string; before: string; after: string | null; level: string; reason: string | null }>("risk.json")) {
      const risk = riskOfChange(name, after === null ? "delete" : "modify", before, after ?? undefined);
      assert.deepEqual([risk.level, risk.reason ?? null], [level, reason], `${name}: ${after}`);
    }
  });

  it("corrections", () => {
    for (const { name, before, accepted, now, found } of cases<{ name: string; before: string; accepted: string; now: string; found: Correction[] }>("corrections.json")) {
      assert.deepEqual(correctionsIn(before, accepted, now), found, name);
    }
  });

  it("code in grey", () => {
    for (const { name, before, text, now, left } of cases<{ name: string; before: string; text: string; now: string; left: string | null }>("completion.json")) {
      assert.equal(leftOf({ before, after: "", text }, { before: now, after: "" }) ?? null, left, name);
    }
    assert.equal(leftOf({ before: "a", after: "}", text: "bc" }, { before: "ab", after: "" }), undefined);
  });

  it("parts of a file", () => {
    for (const { name, text, caret, before, after, lines } of cases<{ name: string; text: string | { parts: Array<string | [string, number]> }; caret: number; before: string; after: string; lines: Array<number | null> }>("fileParts.json")) {
      const whole = typeof text === "string" ? text : text.parts.map((part) => (typeof part === "string" ? part : part[0].repeat(part[1]))).join("");
      const parts = partsFor(whole, caret, { path: "a", before, after });
      assert.deepEqual(parts.lines.map((line) => line ?? null), lines, name);
      assert.equal(parts.text, lines.map((line) => (line === null ? GAP : whole.split("\n")[line])).join("\n"), name);
      assert.equal(lineIn(parts, lines.length - 2, 2) ?? null, lines.at(-1) === null ? null : lines.at(-2), name);
    }
    assert.equal(lineIn({ text: "", lines: [0, undefined, 5] }, 0, 3), undefined);
  });

  it("a proposal while it is written", () => {
    for (const { name, written, shown } of cases<{ name: string; written: string; shown: string }>("writing.json")) {
      assert.equal(proposalSoFar(written), shown, name);
    }
  });

  it("rest after a failure", () => {
    for (const { failures, status, seconds } of cases<{ failures: number; status: number | null; seconds: number }>("rest.json")) {
      assert.equal(restAfter(failures, status ?? undefined), seconds * 1000, `${failures}, ${status}`);
    }
  });

  for (const { name, image, network, arguments: expected, ...inside } of cases<Omit<Inside, "name"> & { name: string; image: string; network: boolean; arguments: string[] }>("containers.json")) {
    it(`containers: ${name}`, () => assert.deepEqual(containerArguments({ image, network }, { ...inside, name: "patogramer-1" }), expected));
  }
});
