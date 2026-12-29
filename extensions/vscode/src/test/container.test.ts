// The life of a container, with a Docker of paper: it is Node with another name, that runs the files "run", "rm" and
// "version" of the folder where it starts.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";
import { runCheck } from "../core/check";
import { checkContainer, startInContainer } from "../core/container";
import { CancelledError } from "../core/serverClient";

const folder = fs.mkdtempSync(path.join(os.tmpdir(), "docker-of-paper-"));
const before = { cwd: process.cwd(), path: process.env.PATH };
const write = (name: string, text: string) => fs.writeFileSync(path.join(folder, name), text);
const running = () => fs.readdirSync(folder).filter((name) => name.startsWith("patogramer-"));
const image = { image: "node:22", network: false };

fs.copyFileSync(process.execPath, path.join(folder, process.platform === "win32" ? "docker.exe" : "docker"));
write("run", `const fs = require("fs");
const name = process.argv[process.argv.indexOf("--name") + 1];
fs.writeFileSync(name, "");
console.log("inside: " + process.argv.at(-1));
if (process.argv.at(-1) === "wait") setInterval(() => fs.existsSync(name) || process.exit(137), 50);
else { fs.rmSync(name); process.exitCode = 3; }`);
write("rm", 'require("fs").rmSync(process.argv.at(-1), { force: true });');
write("version", 'console.log("linux");');
process.chdir(folder);
process.env.PATH = `${folder}${path.delimiter}${process.env.PATH}`;
after(() => {
  process.chdir(before.cwd);
  process.env.PATH = before.path;
  try {
    fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    // Windows still has the program open: it stays with the other temporary files
  }
});

test("a command runs in it and gives its output and its exit code", async () => {
  const result = await runCheck("npm test", folder, undefined, undefined, process.env, undefined, startInContainer(image, []));
  assert.deepEqual([result.exitCode, result.output], [3, "inside: npm test"]);
});

test("cancelling removes the container", async () => {
  const stop = new AbortController();
  const result = runCheck("wait", folder, stop.signal, undefined, process.env, undefined, startInContainer(image, []));
  while (!running().length) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  stop.abort();
  await assert.rejects(result, CancelledError);
  assert.deepEqual(running(), []);
});

test("without Docker, or with something that is not an image, the agent does not start", async () => {
  await checkContainer(image);
  await assert.rejects(checkContainer({ image: "--privileged", network: false }), /not the name/);
  write("version", "process.exit(1);");
  await assert.rejects(checkContainer(image), /Docker does not answer/);
});
