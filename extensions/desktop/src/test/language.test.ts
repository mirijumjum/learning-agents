import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import common from "../../../vscode/l10n/bundle.l10n.es.json";
import own from "../../l10n/es.json";

const ROOT = path.resolve(__dirname, "..", "..", "..", "..");

test("has a Spanish translation for every message, and nothing else", () => {
  const files = ["src", "page"].flatMap((folder) => fs.readdirSync(path.join(ROOT, folder)).filter((f) => /\.[jt]s$/.test(f)).map((f) => path.join(ROOT, folder, f)));
  const used = new Set(files.flatMap((file) => {
    const text = fs.readFileSync(file, "utf8");
    assert.doesNotMatch(text, /\bt\(\s*[`']/, `${file}: t() must take a double-quoted literal`);
    return [...text.matchAll(/\bt\(\s*"((?:[^"\\]|\\.)*)"/g)].map((m) => JSON.parse(`"${m[1]}"`) as string);
  }));
  assert.deepEqual([...used].filter((key) => !(key in common) && !(key in own)), [], "without a translation");
  assert.deepEqual(Object.keys(own).filter((key) => !used.has(key) || key in common), [], "not needed");
});
