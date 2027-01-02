import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
const DEMO_FILE = "patogramer-demo.md";
import { Desk, Event, Request, State } from "../desk";
import { Conversation, Item } from "../conversation";
import { Settings } from "../settings";

const folder = (name: string) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), `devf-desk-${name}-`)));
const turned = (text: string) => [...text].reverse().join("");
const seal = { close: turned, open: turned };

function project(): string {
  const root = folder("project");
  fs.writeFileSync(path.join(root, "prices.txt"), "one\ntwo\nthree\n");
  return root;
}

/** A window that is not there: it keeps what the page would show. */
class Window {
  items: Item[] = [];
  state!: State;
  files: string[] = [];
  sure = true;
  calls = 0;
  readonly desk: Desk;

  constructor(readonly data = folder("data"), root?: string) {
    this.desk = new Desk({
      data, pickFolder: async () => undefined, sure: async () => this.sure, call: () => this.calls++,
      show: (event) => this.show(structuredClone(event)), // as it goes to the page
    }, new Settings(data, seal), root);
  }

  ask(request: Request): Promise<void> {
    return this.desk.handle(request);
  }

  async until(what: () => unknown): Promise<void> {
    for (const end = Date.now() + 15_000; Date.now() < end;) {
      if (this.state && what()) {
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.fail(`${what}\n${JSON.stringify(this.state, undefined, 1)}\n${JSON.stringify(this.items, undefined, 1)}`);
  }

  async start(): Promise<void> {
    await this.ask({ type: "ready" });
    await this.ask({ type: "connect", url: "", token: "", demo: true });
    await this.until(() => this.state.model);
  }

  /** Answers all it asks until the last question, and then that one. */
  async answers(key: string): Promise<void> {
    for (;;) {
      await this.until(() => this.state.question);
      const { id, title } = this.state.question!;
      const last = title.startsWith("Apply");
      await this.ask({ type: "choose", id, key: last ? key : "y" });
      await this.until(() => this.state.question?.id !== id);
      if (last) {
        return;
      }
    }
  }

  private show(event: Event): void {
    if (event.type === "state") {
      this.state = event.state;
    } else if (event.type === "items") {
      this.items = event.items;
    } else if (event.type === "item") {
      this.items.push(event.item);
    } else if (event.type === "files") {
      this.files = event.files;
    } else {
      (this.items.at(-1) as { text: string }).text += event.text;
    }
  }
}

const kinds = (items: Item[]) => items.map((item) => item.kind);

test("answers, keeps the conversation and opens it again another day", async () => {
  const root = project();
  const window = new Window(undefined, root);
  await window.start();
  assert.deepEqual(window.files, ["prices.txt"]);
  await window.ask({ type: "send", mode: "chat", text: "find three" });
  await window.until(() => !window.state.running);
  assert.deepEqual(kinds(window.items).slice(0, 3), ["user", "did", "text"]);
  const [{ id, title }] = window.state.chats;
  assert.equal(title, "find three");

  const later = new Window(window.data); // it remembers the folder and the connection
  await later.ask({ type: "ready" });
  await later.until(() => later.state.model && later.state.chats.length === 1);
  assert.equal(later.state.folder, root);
  assert.deepEqual(later.items, []);
  await later.ask({ type: "open", id });
  assert.deepEqual(later.items, window.items);
  later.sure = false;
  await later.ask({ type: "delete", id });
  assert.equal(later.desk.running, false);
  assert.equal(later.items.length, window.items.length);
  later.sure = true;
  await later.ask({ type: "delete", id });
  await later.until(() => !later.state.chats.length);
  assert.deepEqual(later.items, []);
});

test("does a task, and changes the project only with a yes", async () => {
  for (const [key, applied] of [["n", false], ["y", true]] as const) {
    const window = new Window(undefined, project());
    await window.start();
    const done = window.ask({ type: "send", mode: "code", text: "add a note" });
    await window.until(() => window.state.question);
    assert.ok(window.calls > 0);
    await window.ask({ type: "new" }); // not while it works
    assert.ok(window.items.length);
    await window.answers(key);
    await done;
    assert.ok(window.items.some((item) => item.kind === "change" && item.path === DEMO_FILE && item.action === "create" && item.diff.includes("+#")));
    assert.equal(fs.existsSync(path.join(window.state.folder!, DEMO_FILE)), applied);
  }
});

test("stops the task", async () => {
  const window = new Window(undefined, project());
  await window.start();
  const done = window.ask({ type: "send", mode: "code", text: "add a note" });
  await window.until(() => window.state.question);
  await window.ask({ type: "stop" });
  await window.until(() => window.state.question?.title.startsWith("Apply")); // what it had done until then
  await window.answers("n");
  await done;
  await window.until(() => !window.state.running);
  assert.equal((window.items.at(-1) as { text: string }).text, "Cancelled.");
});

test("says what is wrong, and does not open a whole disk", async () => {
  const window = new Window(undefined, path.parse(process.cwd()).root);
  await window.ask({ type: "ready" });
  await window.until(() => /Choose the folder of one project/.test(window.state.connection));
  assert.equal(window.state.folder, undefined);
  await window.ask({ type: "folder", path: os.tmpdir() }); // the page cannot choose any folder, only the known ones
  assert.equal(window.state.folder, undefined);
  await window.ask({ type: "connect", url: "http://patolink.lan", token: "secret", demo: false });
  await window.until(() => /Use https/.test(window.state.connection));
});

test("keeps the keys sealed, and a token only for its server", () => {
  const data = folder("settings");
  const settings = new Settings(data, seal);
  settings.server("https://one.lan", false, "secret-token");
  const read = () => fs.readFileSync(path.join(data, "patogramer.json"), "utf8");
  assert.ok(!read().includes("secret-token"));
  assert.equal(new Settings(data, seal).token, "secret-token");
  settings.server("https://one.lan", false, undefined);
  assert.equal(settings.token, "secret-token");
  settings.server("https://two.lan", false, undefined);
  assert.equal(settings.token, undefined);

  const open = new Settings(data, { close: () => undefined, open: () => undefined }); // a computer with nowhere safe
  open.server("https://one.lan", false, "secret-token");
  assert.equal(open.token, "secret-token");
  assert.ok(!read().includes("secret-token"));
});

test("only the question that is asked now can be answered, and nothing hides in it", async () => {
  const talk = new Conversation([], () => undefined);
  const options = [{ key: "y", label: "Yes" }];
  const first = talk.choose({ title: "a\u202eb", detail: "rm\u001b[2K", options });
  assert.equal(talk.now.question!.title, "ab");
  assert.equal(talk.now.question!.detail, "rm[2K");
  const { id } = talk.now.question!;
  talk.choice(id, "other");
  talk.choice(id, "y");
  assert.equal(await first, "y");
  const second = talk.choose({ title: "again", options });
  talk.choice(id, "y"); // a second click on the first one
  assert.ok(talk.now.question);
  talk.close();
  assert.equal(await second, undefined);
});
