// What the project teaches, and the tools a model has to look at it.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import { act, agentRunner } from "./agentRunner";
import { step, type Suite } from "./suite";

export async function tools(suite: Suite): Promise<void> {
  const { controller, state, folder, config } = suite;
  const runAgentTask = agentRunner(suite);
  await step("the delicate files go first, and what is always corrected becomes a note", async () => {
    const client = await controller.ensureConnected() as any; // eslint-disable-line @typescript-eslint/no-explicit-any
    const names = ["a.txt", "Login.cs", "Shop.cs"];
    const proposal = (n: number) => ({ summary: "Done.", tokens: 0, changes: names.map((name) => ({ path: `fix${n}/${name}`, action: "create", content: name.endsWith(".cs") ? "var total = 1;\n" : "text\n", explanation: "" })) });
    try {
      await controller.tabs.setMode("edit");
      for (const n of [1, 2]) {
        client.propose = async () => proposal(n);
        await controller.conversations.newConversation();
        await controller.messenger.run("Make them");
        assert.deepEqual(state().proposal.changes.map((c: { path: string }) => path.posix.basename(c.path)), ["Login.cs", "Shop.cs", "a.txt"]);
        assert.equal(state().proposal.changes[0].risk.reason, "security");
        await controller.handle({ type: "applyAll" });
        for (const name of ["Login.cs", "Shop.cs"]) {
          const document = await vscode.workspace.openTextDocument(path.join(folder, `fix${n}`, name));
          const edit = new vscode.WorkspaceEdit();
          edit.replace(document.uri, new vscode.Range(0, 0, 0, 3), "int");
          await vscode.workspace.applyEdit(edit);
          await document.save();
        }
      }
      assert.deepEqual(state().lesson, { from: "var", to: "int", times: 4 });
      await controller.handle({ type: "lesson", value: true });
      assert.equal(state().lesson, undefined);
      assert.match(fs.readFileSync(path.join(folder, ".patogramer", "notes.md"), "utf8"), /`int`.*`var`/);
    } finally {
      delete client.propose;
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      fs.rmSync(path.join(folder, ".patogramer", "notes.md"), { force: true });
      [1, 2].forEach((n) => fs.rmSync(path.join(folder, `fix${n}`), { recursive: true, force: true }));
      await controller.conversations.newConversation();
    }
  });

  await step("the helpers and the tools of an MCP server work for the agent", async () => {
    const script = path.join(folder, "..", "mcp.js");
    fs.writeFileSync(script, `require("readline").createInterface({ input: process.stdin }).on("line", (line) => {
      const m = JSON.parse(line);
      const result = m.method === "tools/list" ? { tools: [{ name: "hello", inputSchema: { type: "object" } }] } : m.method === "tools/call" ? { content: [{ type: "text", text: "hello from outside" }] } : { protocolVersion: "2025-06-18" };
      if (m.id !== undefined) console.log(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }));
    });`);
    await config().update("mcpServers", { out: { command: "node", args: [script] }, broken: { command: "node", args: ["-e", "process.exit(1)"] } }, vscode.ConfigurationTarget.Global);
    try {
      const { requests, prompts } = await runAgentTask("Ask around", [
        { calls: [act("out__hello"), act("ask_helpers", { questions: ["What is Calc?", "What is Looked?"] })] },
        { answer: "Asked." },
      ], [{ value: "once" }]);
      assert.deepEqual(requests[0].external.map((e: { name: string }) => e.name), ["out__hello"]);
      assert.match(prompts[0].title, /hello/);
      assert.match(prompts[0].warning, /another program/);
      const [outside, helpers] = requests[1].steps[0].results;
      assert.equal(outside.text, "hello from outside");
      assert.match(helpers.text, /## What is Calc\?[^]*## What is Looked\?/);
      assert.ok(state().history.at(-1).looked.some((l: string) => /broken could not be started/.test(l)));
    } finally {
      await config().update("mcpServers", undefined, vscode.ConfigurationTarget.Global);
    }
  });

  await step("the model asks the language extension what a file has, who calls and who implements", async () => {
    const file = path.join(folder, "src", "Shapes.demo");
    fs.writeFileSync(file, "class Shape\n  area\nclass Circle\n  area\n");
    const uri = vscode.Uri.file(file);
    const at = (line: number) => new vscode.Range(line, 0, line, 11);
    const item = (name: string, line: number) => new vscode.CallHierarchyItem(vscode.SymbolKind.Function, name, "", uri, at(line), at(line));
    const shape = new vscode.DocumentSymbol("Shape", "", vscode.SymbolKind.Class, new vscode.Range(0, 0, 1, 6), at(0));
    shape.children = [new vscode.DocumentSymbol("area", "(): number", vscode.SymbolKind.Method, new vscode.Range(1, 2, 1, 6), new vscode.Range(1, 2, 1, 6))];
    const selector = { pattern: "**/*.demo" };
    const providers = [
      vscode.languages.registerDocumentSymbolProvider(selector, { provideDocumentSymbols: () => [shape] }),
      vscode.languages.registerImplementationProvider(selector, { provideImplementation: () => [new vscode.Location(uri, at(2))] }),
      vscode.languages.registerCallHierarchyProvider(selector, {
        prepareCallHierarchy: () => item("area", 1),
        provideCallHierarchyIncomingCalls: () => [new vscode.CallHierarchyIncomingCall(item("draw", 3), [at(3)])],
        provideCallHierarchyOutgoingCalls: () => [new vscode.CallHierarchyOutgoingCall(item("Circle", 2), [at(1)])],
      }),
    ];
    try {
      const where = { path: "src/Shapes.demo", line: 2, name: "area" };
      const { requests } = await runAgentTask("Look around", [
        { calls: [act("file_outline", { path: "src/Shapes.demo" }), act("find_implementations", { ...where, line: 1, name: "Shape" }), act("find_calls", where), act("find_calls", { ...where, direction: "callees" })] },
        { answer: "Looked." },
      ], []);
      assert.ok(requests[0].tools.includes("find_calls") && !requests[0].tools.includes("database_schema"));
      assert.deepEqual(requests[1].steps[0].results.map((r: { text: string }) => r.text.replace(/^\(In the project as it was[^\n]*\n/, "")), [
        "src/Shapes.demo, 5 lines:\n1-2: class Shape\n  2: method area(): number",
        "src/Shapes.demo:3: class Circle", "src/Shapes.demo:4: (in draw) area", "src/Shapes.demo:3: class Circle",
      ]);
    } finally {
      providers.forEach((provider) => provider.dispose());
      fs.rmSync(file);
    }
  });

  await step("the model looks at the project by itself, and changes a file it read", async () => {
    const original = "class Looked {}\n";
    fs.writeFileSync(path.join(folder, "src", "Looked.cs"), original);
    fs.writeFileSync(path.join(folder, ".env"), "KEY=Looked\n");
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await controller.tabs.setMode("ask");
    await controller.messenger.run("Is Looked used?");
    assert.deepEqual(state().history.at(-1).looked, ["Searched for “Looked”"]);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const client = await controller.ensureConnected() as any;
    const propose = client.propose;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const requests: any[] = [];
    const call = (id: string, name: string, args: object) => ({ id, name, arguments: args });
    const change = { path: "src/Looked.cs", action: "modify", content: "class Seen {}\n", diff: "" };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    client.propose = async (request: any) => {
      requests.push(structuredClone(request));
      return request.steps?.length
        ? { summary: "Renamed", changes: [change], tokens: 5 }
        : { summary: "", changes: [], tokens: 5, calls: [
          call("1", "read_file", { path: "src/Looked.cs" }), call("2", "read_file", { path: ".env" }),
          call("3", "find_definition", { name: "Looked" }), call("4", "list_problems", {}), call("5", "find_references", { path: "src/Looked.cs", line: 1, name: "Looked" }),
        ] };
    };
    try {
      await controller.tabs.setMode("edit");
      await controller.messenger.run("Rename the class");
      const [first, second] = requests;
      assert.ok(first.tools.includes("find_references") && first.steps.length === 0);
      const results = second.steps[0].results.map((r: { text: string }) => r.text);
      assert.match(results[0], /=== FILE: src\/Looked\.cs ===\nclass Looked/);
      assert.match(results[1], /may hold secrets/);
      assert.match(results[3], /problems|error|warning/i);
      assert.doesNotMatch(JSON.stringify(second), /KEY=/);
      assert.deepEqual(second.opened, [{ path: "src/Looked.cs", content: original }]);
      const entry = state().history.at(-1);
      assert.equal(entry.kind, "proposal");
      assert.deepEqual(entry.files.map((f: { path: string; action: string }) => [f.path, f.action]), [["src/Looked.cs", "modify"]]);
      assert.equal(entry.looked.length, 5);
      await controller.handle({ type: "discardAll" });

      // A file it never read is not replaced.
      client.propose = async () => ({ summary: "New", changes: [{ ...change, action: "create" }], tokens: 5 });
      await controller.handle({ type: "includeActive", value: false });
      await controller.conversations.newConversation();
      await controller.messenger.run("Write a class");
      assert.match(state().history.at(-1).text, /without having read it whole/);
      assert.equal(fs.readFileSync(path.join(folder, "src", "Looked.cs"), "utf8").replace(/\r/g, ""), original);
    } finally {
      client.propose = propose;
      await controller.handle({ type: "includeActive", value: true });
      fs.rmSync(path.join(folder, ".env"));
    }
  });
}
