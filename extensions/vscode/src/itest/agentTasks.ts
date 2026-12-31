// The agent: permissions, plan, checkpoints, its own review and its helpers.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import { act, agentRunner, type Reply } from "./agentRunner";
import { step, type Suite, waitFor } from "./suite";

export async function agentTasks(suite: Suite): Promise<void> {
  const { controller, state, folder, config } = suite;
  const runAgentTask = agentRunner(suite);

  await config().update("agentReview", false, vscode.ConfigurationTarget.Global); // the demo always finds something: see its own step

  await step("the agent asks for permission, works in a copy and leaves its changes to decide", async () => {
    await controller.conversations.newConversation();
    const target = path.join(folder, "src", "agent.ts");
    const other = path.join(folder, "src", "agentUse.ts");
    fs.writeFileSync(path.join(folder, "tsconfig.json"), JSON.stringify({ compilerOptions: { module: "commonjs" }, include: ["src"] }));
    fs.writeFileSync(path.join(folder, "src", "agent.md"), "See oldName.\n");
    fs.writeFileSync(target, "export function oldName() { return 1; }\n");
    fs.writeFileSync(other, "import { oldName } from \"./agent\";\nexport const x = oldName();\n");
    await controller.preferences.setAgentPermissions("ask");
    await controller.preferences.setAgentPlan(false);
    await config().update("checkCommand", "git --version", vscode.ConfigurationTarget.Workspace);
    const { requests, prompts, last } = await runAgentTask("Rename it", [
      { calls: [act("update_plan", { steps: [{ text: "Rename", status: "doing" }] }), act("ask_developer", { question: "Which name?", options: ["newName", "other"] })] },
      { calls: [act("rename_symbol", { path: "src/agent.ts", line: 1, name: "oldName", new_name: "newName" })] },
      { calls: [act("run_command", { command: "git status --short", reason: "To see it" }), act("remember", { note: "Names in camelCase" })] },
      { calls: [act("list_problems"), act("write_file", { path: "src/more.ts", content: "export {};\n" })] },
      { answer: "Renamed." },
    ], [{ value: "newName" }, { value: "always" }, { value: "no", text: "use the other" }, { value: "no" }, { value: "once" }]);
    assert.deepEqual(prompts.map((p) => p.kind), ["question", "permission", "permission", "permission", "permission"]);
    assert.match(prompts[1].detail, /newName/);
    assert.equal(prompts[2].detail, "git status --short");
    assert.match(requests[1].steps[0].results[1].text, /The developer answers: newName/);
    assert.match(requests[2].steps[1].results[0].text, /Renamed in: .*src\/agent\.ts[^]*still written in[^]*src\/agent\.md/);
    assert.match(requests[3].steps[2].results[0].text, /The developer said no.*use the other/);
    assert.match(last(-1)[1], /Written src\/more\.ts/);
    const [work, proposal] = state().history.slice(-2);
    assert.equal(work.kind, "agent");
    assert.equal(work.text, "Renamed.");
    assert.equal(work.streaming, false);
    assert.deepEqual(work.plan, [{ text: "Rename", status: "doing" }]);
    assert.equal(proposal.kind, "proposal");
    assert.match(proposal.summary, /Tried with `git --version`: it passes/);
    assert.deepEqual(proposal.files.map((f: { path: string }) => f.path).sort(), ["src/agent.ts", "src/agentUse.ts", "src/more.ts"]);
    assert.match(fs.readFileSync(target, "utf8"), /oldName/, "the file is only shown changed, until it is decided");
    assert.equal(fs.existsSync(path.join(folder, ".patogramer", "notes.md")), false);
    await controller.handle({ type: "discardAll" });
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  });

  await step("the agent shows its plan first, and nothing is done until it is approved", async () => {
    await config().update("checkCommand", "git --version", vscode.ConfigurationTarget.Workspace);
    await controller.conversations.newConversation();
    await controller.preferences.setAgentPlan(true);
    try {
      const { requests, prompts } = await runAgentTask("With a plan", [
        { calls: [act("write_file", { path: "src/plan.txt", content: "x\n" })] },
        { calls: [act("propose_plan", { steps: ["Write it", "Delete everything"], notes: "Short" })] },
        { calls: [act("propose_plan", { steps: ["Write it", "Try it"] })] },
        { calls: [act("write_file", { path: "src/plan.txt", content: "x\n" })] },
        { answer: "Done." },
      ], [{ value: "other", text: "delete nothing" }, { value: "ok", text: "1. Write it well\n2. Try it" }, { value: "once" }, { value: "always" }]);
      assert.deepEqual(prompts.map((p) => p.kind), ["plan", "plan", "permission", "permission"]);
      assert.deepEqual(prompts[0].steps, ["Write it", "Delete everything"]);
      assert.match(requests[1].steps[0].results[0].text, /propose_plan first/);
      assert.match(requests[2].steps[1].results[0].text, /delete nothing/);
      assert.match(requests[3].steps[2].results[0].text, /1\. Write it well/);
      assert.deepEqual(state().history.at(-2).plan.map((p: { text: string }) => p.text), ["Write it well", "Try it"]);
      assert.equal(state().history.at(-2).tokens, 50);
      await controller.proposals.discardAll();
    } finally {
      await controller.preferences.setAgentPlan(false);
    }
  });

  await step("the agent goes on from where it stopped, also after closing VS Code", async () => {
    await controller.conversations.newConversation();
    await config().update("agentMaxRounds", 1, vscode.ConfigurationTarget.Global);
    try {
      await runAgentTask("In two parts", [{ calls: [act("write_file", { path: "src/part1.txt", content: "1\n" })] }, { answer: "Not yet." }], [{ value: "once" }]);
      assert.equal(state().resume, true);
      await controller.proposals.drop(); // as after closing: the changes to decide are not there
      assert.equal(state().proposal, undefined);
      const client = await controller.ensureConnected() as any; // eslint-disable-line @typescript-eslint/no-explicit-any
      const requests: any[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
      const script: Reply[] = [{ calls: [act("read_file", { path: "src/part1.txt" })] }, { answer: "All done." }];
      await config().update("agentMaxRounds", undefined, vscode.ConfigurationTarget.Global);
      client.agentStream = async (request: unknown) => (requests.push(structuredClone(request)), { answer: "", tokens: 1, ...script.shift() });
      try {
        await controller.handle({ type: "resume" });
      } finally {
        delete client.agentStream;
      }
      assert.match(requests[0].question, /^In two parts[^]*stopped half way/);
      assert.equal(requests[0].steps.length, 1);
      assert.match(requests[1].steps[1].results[0].text, /1/);
      assert.deepEqual(state().proposal.changes.map((c: { path: string }) => c.path), ["src/part1.txt"]);
      assert.equal(state().resume, false);
      await controller.proposals.discardAll();
    } finally {
      await config().update("agentMaxRounds", undefined, vscode.ConfigurationTarget.Global);
    }
  });

  await step("the agent goes on while the check fails, and without asking the result is written", async () => {
    await controller.conversations.newConversation();
    fs.writeFileSync(path.join(folder, "src", "value.txt"), "bad\n");
    const command = process.platform === "win32" ? "findstr good src\\value.txt" : "grep good src/value.txt";
    await config().update("checkCommand", command, vscode.ConfigurationTarget.Workspace);
    const valueNow = async () => (await vscode.workspace.openTextDocument(path.join(folder, "src", "value.txt"))).getText();
    const warning = vscode.window.showWarningMessage;
    let warned = 0;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (vscode.window as any).showWarningMessage = async (_text: string, _options: object, yes: string) => (warned++, yes);
    try {
      await controller.preferences.setAgentPermissions("auto");
      await controller.preferences.setAgentPermissions("auto");
      assert.equal(warned, 1, "it is explained the first time");
      const { requests } = await runAgentTask("Make it good", [
        { calls: [act("write_file", { path: "src/value.txt", content: "still bad\n" }), act("run_command", { command: "git push" }), act("remember", { note: "Values are good" })] },
        { answer: "Done." },
        { calls: [act("write_file", { path: "src/value.txt", content: "good\n" })] },
        { answer: "Now it is good." },
      ]);
      assert.match(requests[1].steps[0].results[1].text, /Refused/);
      assert.match(requests[2].steps[1].results[0].text, /It failed/);
      assert.equal(requests[2].steps[1].calls[0].name, "run_check");
      assert.ok(!requests[0].tools.includes("ask_developer"));
      assert.match(state().history.at(-1).summary, /it passes/);
      assert.equal((await valueNow()).trim(), "good");
      const { requests: later } = await runAgentTask("And now?", [{ answer: "Nothing." }]);
      assert.match(later[0].guide, /Values are good/);

      // Cancelled half way: what it did is there to decide, never written.
      const running = runAgentTask("Again", [
        { calls: [act("write_file", { path: "src/value.txt", content: "half\n" })] },
        () => (controller.tasks.cancel(), {}),
      ]);
      await running;
      assert.equal(state().proposal.changes[0].status, "pending");
      await controller.handle({ type: "discardAll" });
      assert.equal((await valueNow()).trim(), "good");
    } finally {
      vscode.window.showWarningMessage = warning;
      await controller.preferences.setAgentPermissions("ask");
      await config().update("checkCommand", undefined, vscode.ConfigurationTarget.Workspace);
      fs.rmSync(path.join(folder, ".patogramer", "notes.md"), { force: true });
      await controller.conversations.newConversation();
    }
  });

  await step("the agent reviews its own changes, and goes back to a step", async () => {
    await controller.conversations.newConversation();
    await config().update("agentReview", true, vscode.ConfigurationTarget.Global);
    await config().update("checkCommand", "git --version", vscode.ConfigurationTarget.Workspace);
    const reviewer = await controller.ensureConnected() as any; // eslint-disable-line @typescript-eslint/no-explicit-any
    const asked: any[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
    reviewer.review = async (request: unknown) => (asked.push(request), { summary: "", findings: [{ path: "src/one.txt", line: 1, severity: "warning", message: "One is little" }], tokens: 5 });
    try {
      const { requests } = await runAgentTask("Two files", [
        { calls: [act("write_file", { path: "src/one.txt", content: "1\n" })] },
        { calls: [act("write_file", { path: "src/two.txt", content: "2\n" })] },
        { answer: "Written." },
        { answer: "The finding is fine as it is." },
      ], [{ value: "always" }, { value: "always" }]);
      assert.match(JSON.stringify(requests[3].steps.at(-1)), /One is little/);
      assert.equal(asked.length, 1, "it is reviewed once");
      assert.match(asked[0].diff, /two\.txt/);
      assert.match(state().history.at(-1).summary, /reviewed its own changes/);
    } finally {
      delete reviewer.review;
      await config().update("agentReview", false, vscode.ConfigurationTarget.Global);
    }
    const work = state().history.at(-2);
    assert.equal(work.points.length, 3, "before, and each file");
    await controller.proposals.applyAll();
    const one = path.join(folder, "src", "one.txt");
    const two = path.join(folder, "src", "two.txt");
    assert.ok(fs.existsSync(one) && fs.existsSync(two));

    const client = await controller.ensureConnected() as any; // eslint-disable-line @typescript-eslint/no-explicit-any
    const requests: any[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
    client.agentStream = async (request: unknown) => (requests.push(structuredClone(request)), { answer: "Only one.", tokens: 1 });
    const warning = vscode.window.showWarningMessage;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (vscode.window as any).showWarningMessage = async (_text: string, _options: object, undo: string) => undo;
    try {
      await controller.handle({ type: "goBack", id: work.id, index: 1, text: "leave it with one" });
    } finally {
      vscode.window.showWarningMessage = warning;
      delete client.agentStream;
    }
    assert.match(requests[0].question, /gone back[^]*leave it with one/);
    assert.equal(requests[0].steps.length, 1);
    assert.ok(!fs.existsSync(two), "what came after is undone");
    assert.deepEqual(state().proposal.changes.map((c: { path: string }) => c.path), ["src/one.txt"]);
    await controller.handle({ type: "discardAll" });
  });

  await step("the agent delivers documents and pictures, that are opened, kept and undone whole", async () => {
    await controller.conversations.newConversation();
    await controller.preferences.setAgentPermissions("ask");
    const program = "const fs = require('fs'); fs.writeFileSync('report.docx', Buffer.from([80, 75, 0, 13, 10, 255])); fs.writeFileSync('dot.png', Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));";
    const { last } = await runAgentTask("Write a report", [
      { calls: [act("write_file", { path: "bad.docx", content: "text" }), act("write_file", { path: "make.js", content: program }), act("run_command", { command: "node make.js", reason: "To make it" })] },
      { calls: [act("delete_file", { path: "make.js" })] },
      { answer: "Made." },
    ], [{ value: "always" }, { value: "once" }]);
    assert.match(last(0)[0], /not a text file/);
    const changes = () => state().proposal.changes as Array<{ id: string; path: string; size: number; status: string; blocks: unknown }>;
    assert.deepEqual(changes().map((c) => [c.path, c.size > 0, c.status, c.blocks]), [["dot.png", true, "pending", null], ["report.docx", true, "pending", null]]);
    const report = path.join(folder, "report.docx");
    assert.equal(fs.existsSync(report), false);
    await controller.handle({ type: "showInFile", id: changes()[0].id });
    await waitFor(() => vscode.window.tabGroups.all.some((g) => g.tabs.some((tab) => tab.label === "dot.png")), "the picture is open");
    await controller.handle({ type: "applyAll" });
    assert.deepEqual(changes().map((c) => c.status), ["applied", "applied"]);
    assert.deepEqual([...fs.readFileSync(report)], [80, 75, 0, 13, 10, 255]);
    await controller.proposals.undoRound(state().history.at(-1).id, false);
    assert.equal(fs.existsSync(report), false);
    assert.equal(fs.existsSync(path.join(folder, "dot.png")), false);
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  });

  await step("the agent hears the developer while it works, shares the work and proves its fix", async () => {
    await controller.conversations.newConversation();
    await controller.preferences.setAgentPermissions("ask");
    const features = controller.connection.info!.features!;
    const added = ["model_choice", "agent_summary"].filter((name) => !features.includes(name));
    features.push(...added);
    fs.writeFileSync(path.join(folder, "src", "sum.js"), "exports.sum = (a, b) => a - b;\n");
    const client = await controller.ensureConnected() as any; // eslint-disable-line @typescript-eslint/no-explicit-any
    await config().update("agentHelpers", true, vscode.ConfigurationTarget.Global);
    const models: string[] = [];
    let heard: unknown;
    const helper = (request: any) => { // eslint-disable-line @typescript-eslint/no-explicit-any
      models.push(`${request.question}: ${request.model}`);
      return request.steps.length ? { answer: "Written." } : { calls: [act("write_file", { path: `src/${request.question}.txt`, content: "x\n" })] };
    };
    try {
      const { requests, last } = await runAgentTask("Fix the sum", [
        { calls: [act("write_file", { path: "src/sum.js", content: "exports.sum = (a, b) => a + b;\n" }), act("write_file", { path: "src/sum.test.js", content: "if (require('./sum').sum(2, 1) !== 3) process.exit(1);\n" })] },
        () => {
          assert.equal(state().listens, true);
          void controller.handle({ type: "tell", text: "Do not touch value.txt" });
          heard = structuredClone(state().history.at(-1).said);
          return { calls: [act("share_work", { parts: [{ title: "One", task: "one", simple: true }, { title: "Two", task: "two" }] })] };
        },
        { calls: [act("prove_fix", { tests: ["src/sum.test.js"], command: "node src/sum.test.js" })] },
        { answer: "Fixed." },
      ], [{ value: "always" }, { value: "always" }], helper);
      assert.deepEqual(heard, [{ text: "Do not touch value.txt", read: false }]);
      assert.deepEqual(state().history.at(-2).said, [{ text: "Do not touch value.txt", read: true }]);
      assert.equal(requests[2].steps.at(-1).calls[0].name, "developer_says");
      assert.match(requests[2].steps.at(-1).results[0].text, /Do not touch value\.txt/);
      assert.match(requests[2].steps.at(-2).results[0].text, /## One[^]*Changed: src\/one\.txt[^]*## Two[^]*Changed: src\/two\.txt/);
      assert.match(last(-1)[0], /fails without your fix and passes with it/);
      assert.deepEqual([...new Set(models)].sort(), ["one: fast", "two: strong"]);
      const { summary, files } = state().history.at(-1);
      assert.match(summary, /Proven with a test: `node src\/sum\.test\.js`/);
      assert.deepEqual(files.map((f: { path: string }) => f.path).sort(), ["src/one.txt", "src/sum.js", "src/sum.test.js", "src/two.txt"]);
      assert.equal(state().listens, false);
      await controller.handle({ type: "discardAll" });

      // A task that does not fit: its first steps are summed up.
      const limit = controller.connection.info!.tool_chars;
      controller.connection.info!.tool_chars = 6000;
      const summed: any[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
      client.summarize = async (request: unknown) => (summed.push(structuredClone(request)), { text: "It listed the files.", tokens: 7 });
      try {
        const { requests: long } = await runAgentTask("A long one", [
          ...Array.from({ length: 5 }, (_, i) => ({ answer: `${i}`.repeat(1800), calls: [act("list_files", {})] })), { answer: "Done." },
        ]);
        assert.ok(summed.length && summed[0].steps.length > 1);
        assert.equal(long.at(-1).steps[0].results[0].text, "It listed the files.");
      } finally {
        controller.connection.info!.tool_chars = limit;
        delete client.summarize;
      }
    } finally {
      added.forEach((name) => features.splice(features.indexOf(name), 1));
      await controller.handle({ type: "discardAll" });
      fs.rmSync(path.join(folder, "src", "sum.js"));
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    }
  });
}
