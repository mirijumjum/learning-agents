// The cases that both extensions must pass (extensions/shared-tests).
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { type Inside, containerArguments } from "../core/container";
import { riskOf } from "../core/permissions";
import { isSecret } from "../core/repository";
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

  for (const { name, image, network, arguments: expected, ...inside } of cases<Omit<Inside, "name"> & { name: string; image: string; network: boolean; arguments: string[] }>("containers.json")) {
    it(`containers: ${name}`, () => assert.deepEqual(containerArguments({ image, network }, { ...inside, name: "patogramer-1" }), expected));
  }
});
