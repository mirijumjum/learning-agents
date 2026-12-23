// Against a running DevFactory server (the demo mode is enough):
//   DEVFACTORY_TEST_SERVER=http://127.0.0.1:8766 DEVFACTORY_TEST_TOKEN=<api token> npm test
// If the server has a company sign-in whose page asks nothing (a stand-in), it signs in instead of using the token.
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { CompanySignIn } from "../core/companySignIn";
import { ProposalConversation } from "../core/proposal";
import { ApiError, ServerClient } from "../core/serverClient";

const server = process.env.DEVFACTORY_TEST_SERVER;
const token = process.env.DEVFACTORY_TEST_TOKEN;
const CS = "namespace Demo;\n\npublic static class Calc\n{\n    public static int Add(int a, int b) => a - b;\n}\n";

describe("against a DevFactory server", { skip: server ? false : "DEVFACTORY_TEST_SERVER is not set" }, () => {
  let signedIn: string | undefined;
  const client = new ServerClient(server ?? "http://127.0.0.1:1", async () => signedIn ?? token);

  before(async () => {
    const info = await client.info();
    if (info.sign_in) {
      const signIn = new CompanySignIn(info.sign_in);
      signedIn = (await signIn.signIn((url) => void fetch(url))).token;
    }
  });

  it("connects and knows who we are", async () => {
    const info = await client.info();
    assert.equal(info.name, "DevFactory");
    assert.ok(info.kinds.includes("tests"));
    const who = await client.whoami();
    assert.ok(["demo", "local", "palantir"].includes(who.mode));
    assert.match(who.user, info.sign_in ? /@/ : /^service$/);
  });

  it("says why an account is refused", async (test) => {
    const info = await client.info();
    if (!info.sign_in) {
      return test.skip("the server has no company sign-in");
    }
    const forged = new ServerClient(server!, async () => "not-a-token");
    await assert.rejects(forged.whoami(), (e: ApiError) => e.needsSignIn && /sign in again/.test(e.message));
  });

  it("answers a question about the selection", async () => {
    const response = await client.ask({
      question: "¿Qué hace Add?",
      files: [{ path: "src/Calc.cs", content: CS }],
      selection: { path: "src/Calc.cs", text: "a - b", start_line: 5, end_line: 5 },
    });
    assert.ok(response.answer.length > 0);
  });

  it("proposes, refines and reviews the proposal", async () => {
    const conversation = new ProposalConversation("fix", [{ path: "src/Calc.cs", content: CS }], undefined);
    conversation.accept("Add must add", await client.propose(conversation.request("Add must add")));
    assert.equal(conversation.changes.length, 1);
    assert.equal(conversation.changes[0].action, "modify");
    assert.ok(conversation.changes[0].counts().added > 0);

    conversation.accept("and keep it short", await client.propose(conversation.request("and keep it short")));
    assert.equal(conversation.history.length, 2);
    assert.equal(conversation.changes.length, 1, "still measured against the original file");

    const diff = conversation.changes.map((c) => c.unifiedDiff()).join("");
    const review = await client.review({ diff, request: "Review this proposed change before it is applied.", files: [] });
    assert.ok(review.summary.length > 0);
  });

  it("runs a full task and downloads its result", async () => {
    const created = await client.createJob({ prompt: "A function that adds two numbers", languages: ["en"] });
    let job = await client.getJob(created.id);
    for (let i = 0; i < 120 && !["done", "error", "cancelled"].includes(job.status); i++) {
      await new Promise((r) => setTimeout(r, 500));
      job = await client.getJob(created.id);
    }
    assert.equal(job.status, "done", job.error ?? "");
    assert.ok(job.progress.length > 0);
    const zip = await client.downloadArtifacts(created.id);
    assert.deepEqual([...zip.subarray(0, 2)], [0x50, 0x4b], "a zip file");
    const { jobs } = await client.listJobs();
    assert.ok(jobs.some((j) => j.id === created.id));
  });
});
