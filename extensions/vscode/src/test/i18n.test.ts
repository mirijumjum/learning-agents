import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { afterEach, describe, it } from "node:test";
import { getLanguage, pickLanguage, setLanguage, t } from "../core/i18n";
import { checkServerUrl } from "../core/serverClient";
import { toFull } from "../core/workspace";

const ROOT = path.resolve(__dirname, "..", "..");
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), "utf8");
const json = (file: string) => JSON.parse(read(file)) as Record<string, string>;

/** The files of a folder and of those inside it, from the root of the extension. */
const sources = (folder: string, ending: string) => (fs.readdirSync(path.join(ROOT, folder), { recursive: true }) as string[])
  .filter((f) => f.endsWith(ending)).map((f) => `${folder}/${f.replace(/\\/g, "/")}`);

/** Every message passed to t("...") in the extension and the panel. */
function messagesInCode(): Set<string> {
  const files = [
    ...sources("src", ".ts").filter((f) => !/^src\/i?test\//.test(f)),
    ...sources("media/panel", ".js"),
  ];
  const keys = new Set<string>();
  for (const file of files) {
    const text = read(file);
    assert.doesNotMatch(text, /\bt\(\s*[`']/, `${file}: t() must take a double-quoted literal so its message can be found`);
    for (const match of text.matchAll(/\bt\(\s*"((?:[^"\\]|\\.)*)"/g)) {
      keys.add(JSON.parse(`"${match[1]}"`) as string);
    }
  }
  return keys;
}

const placeholders = (text: string) => [...text.matchAll(/\{\d+\}/g)].map((m) => m[0]).sort().join(",");

describe("languages", () => {
  afterEach(() => setLanguage("en"));

  it("picks the language from the setting or VS Code", () => {
    assert.equal(pickLanguage("auto", "es"), "es");
    assert.equal(pickLanguage("auto", "es-419"), "es");
    assert.equal(pickLanguage("auto", "en-us"), "en");
    assert.equal(pickLanguage("auto", "de"), "en");
    assert.equal(pickLanguage("en", "es"), "en");
    assert.equal(pickLanguage("es", "en"), "es");
    assert.equal(pickLanguage(undefined, "fr"), "en");
  });

  it("translates and fills placeholders", () => {
    assert.equal(t("Connected as {0}", "Ana"), "Connected as Ana");
    setLanguage("es", json("l10n/bundle.l10n.es.json"));
    assert.equal(getLanguage(), "es");
    assert.equal(t("Connected as {0}", "Ana"), "Conectado como Ana");
    assert.equal(t("A message nobody translated"), "A message nobody translated");
    assert.throws(() => checkServerUrl("http://devfactory.lan"), /Usa https:\/\//);
    assert.throws(() => toFull(process.cwd(), "../x"), /no está permitida/);
  });

  it("has a Spanish translation for every message, and nothing else", () => {
    const code = messagesInCode();
    const es = json("l10n/bundle.l10n.es.json");
    const missing = [...code].filter((k) => !(k in es));
    const unused = Object.keys(es).filter((k) => !code.has(k));
    assert.deepEqual(missing, [], "messages without a Spanish translation");
    assert.deepEqual(unused, [], "translations no code uses");
    for (const [key, value] of Object.entries(es)) {
      assert.equal(placeholders(value), placeholders(key), `placeholders differ: ${key}`);
      assert.ok(value.trim(), `empty translation: ${key}`);
    }
  });

  it("localizes every menu and setting text in both languages", () => {
    const manifest = read("package.json");
    const used = new Set([...manifest.matchAll(/"%([^%"]+)%"/g)].map((m) => m[1]));
    for (const file of ["package.nls.json", "package.nls.es.json"]) {
      const nls = json(file);
      assert.deepEqual([...used].filter((k) => !(k in nls)), [], `${file} misses keys`);
      assert.deepEqual(Object.keys(nls).filter((k) => !used.has(k)), [], `${file} has unused keys`);
    }
    const commands = (JSON.parse(manifest) as { contributes: { commands: Array<{ title: string }> } }).contributes.commands;
    assert.ok(commands.every((c) => /^%command\.\w+%$/.test(c.title)), "every command title is localized");
  });
});
