using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace DevFactory.Core.Tests;

/// <summary>What the panel does, end to end, with an editor in memory and a scripted server (or the demo).</summary>
public sealed class ControllerTests : IDisposable
{
    private const string Calc = "class Calc\r\n{\r\n    int Add(int a, int b) => a - b;\r\n    int Old() => 0;\r\n}\r\n";
    private const string Better = "class Calc\n{\n    int Add(int a, int b) => a + b;\n}\n// end\n";
    private readonly TempFolder temp = new();
    private readonly TempFolder data = new();
    private readonly FakeIde ide;
    private readonly ClientSettings settings;
    private readonly ScriptedServer server = new();
    private readonly string calc;
    private Controller? controller;

    public ControllerTests()
    {
        Directory.CreateDirectory(temp.Full(".git"));
        calc = temp.Write("src/Calc.cs", Calc);
        temp.Write("README.md", "# Demo\n");
        ide = new FakeIde(temp.Path);
        settings = ClientSettings.Load(Path.Combine(data.Path, "settings.json"));
        ide.OpenFile(calc, 2);
    }

    private Controller Panel
    {
        get
        {
            if (controller is null)
            {
                controller = new Controller(ide, settings, data.Path);
                controller.Connection.Create = (s, _) => s.DemoMode ? new DemoClient(1, 1) : server;
            }
            return controller;
        }
    }

    public void Dispose()
    {
        controller?.Dispose();
        temp.Dispose();
        data.Dispose();
    }

    private Task<object?> Send(object message) => Panel.HandleAsync(JObject.FromObject(message));

    private JObject State() => JObject.Parse(JsonConvert.SerializeObject(Panel.State(), Json.Panel));

    private async Task ProposeAsync(string text = "Fix Add")
    {
        await Send(new { type = "mode", mode = "edit" });
        await Send(new { type = "send", text });
    }

    [Fact]
    public async Task Resolves_a_conflict_and_says_why_some_lines_are_so()
    {
        settings.DemoMode = true;
        Directory.Delete(temp.Full(".git"));
        await temp.CommitAsync(("src/Vat.cs", "// VAT\nint vat = 21;\n"));
        var path = temp.Write("src/Vat.cs", "// VAT\n<<<<<<< HEAD\nint vat = 10;\n=======\nint vat = 4;\n>>>>>>> other\n");
        ide.OpenFile(path);
        Assert.Equal(1, State()["context"]!["active"]!.Value<int>("conflicts"));
        await Send(new { type = "resolveConflicts" });
        var history = (JArray)State()["history"]!;
        Assert.Equal(["user", "proposal", "note"], history.Select(e => e.Value<string>("kind") ?? "user"));
        Assert.Contains("git add", history[2].Value<string>("text"));
        await Send(new { type = "applyAll" });
        Assert.Equal("// VAT\nint vat = 10;\nint vat = 4;\n", Workspace.Normalize(ide.Open[path]));

        await Send(new { type = "newConversation" });
        ide.Active = new ActiveEditor(path, 0, 0, 0, 0, 0, "");
        await Panel.WhyAsync();
        history = (JArray)State()["history"]!;
        Assert.Contains("src/Vat.cs:1)", history[0].Value<string>("text"));
        Assert.Equal("answer", history[1].Value<string>("kind"));
        await Panel.WhyAsync(path, 1, 1);
        Assert.Equal(2, ((JArray)State()["history"]!).Count);
        Assert.Contains("No commit has these lines", State().Value<string>("error"));
    }

    [Fact]
    public async Task A_conflict_left_half_resolved_is_never_written_without_asking()
    {
        settings.ProposalMode = "auto";
        var marked = "<<<<<<< HEAD\na\n=======\nb\n>>>>>>> other\n";
        var path = temp.Write("src/Calc.cs", marked);
        ide.OpenFile(path);
        server.Propose = _ => new Proposal("Half", [new Change("src/Calc.cs", "modify", "a\n>>>>>>> other\n", "")], 1);
        await Send(new { type = "resolveConflicts" });
        Assert.Contains("still conflict marks", ((JArray)State()["history"]!).Last!.Value<string>("text"));
        Assert.Equal("pending", State()["proposal"]!["changes"]![0]!.Value<string>("status"));
    }

    [Fact]
    public async Task One_choice_sets_how_much_the_agent_puts_into_a_task()
    {
        Assert.Equal("balanced", State().Value<string>("agentLevel"));
        await Send(new { type = "agentLevel", value = "thorough" });
        Assert.Equal(("thorough", true, 5_000_000), (State().Value<string>("agentLevel"), settings.AgentHelpers, settings.AgentMaxTokens));
        await Send(new { type = "setting", name = "agentReview", value = false });
        Assert.Equal("custom", State().Value<string>("agentLevel"));
        await Send(new { type = "agentLevel", value = "quick" });
        Assert.Equal(("quick", "fast", "strong"), (Effort.LevelOf(settings), settings.AgentModel, settings.Model));
        settings.AgentModel = "strong";
        Assert.Equal(("custom", "quick"), (Effort.LevelOf(settings), Effort.LevelOf(settings, choosesModel: false)));
    }

    [Fact]
    public async Task Asks_with_the_open_file_and_streams_the_answer()
    {
        ide.Problems.Add(new Problem(calc, 3, true, "Bad  thing", "C#", "CS1"));
        var draws = 0;
        Panel.Changed += () => draws++;
        await Send(new { type = "send", text = "What is it?" });
        var request = Assert.Single(server.Asked);
        Assert.Equal("src/Calc.cs", request.Files.Single().Path);
        Assert.Contains("src/Calc.cs:3: error [C# CS1]: Bad thing", request.Question);
        Assert.StartsWith("What is it?\n\n---\n", request.Question);
        var history = (JArray)State()["history"]!;
        Assert.Equal("What is it?", history[0].Value<string>("text"));
        Assert.Equal(("answer", "Hello you"), (history[1].Value<string>("kind"), history[1].Value<string>("text")));
        Assert.Null(history[1]["streaming"]);
        Assert.True(draws > 3);
    }

    [Fact]
    public async Task Shows_the_proposal_in_the_file_and_keeps_or_drops_each_block()
    {
        server.Propose = _ => new Proposal("Adds", [new Change("src/Calc.cs", "modify", Better, "")], 5);
        await ProposeAsync();
        // The new line of the change replaces both old ones; the last line is added.
        var hunks = Panel.Previews.HunksOf(calc);
        Assert.Equal([HunkKind.Modify, HunkKind.Add], hunks.Select(h => h.Kind));
        Assert.Contains("a + b", ide.Open[calc]);
        Assert.Contains("\r\n", ide.Open[calc]);
        Assert.Equal(2, State()["proposal"]!["changes"]![0]!.Value<int>("blocks"));

        await Panel.Previews.MoveAsync(1);
        await Panel.Previews.DecideAtCaretAsync(accept: false);
        Assert.DoesNotContain("// end", ide.Open[calc]);
        await Panel.Previews.DecideAtCaretAsync(accept: true);
        Assert.Empty(Panel.Previews.HunksOf(calc));
        Assert.Equal(Better.Replace("// end\n", "").Replace("\n", "\r\n"), ide.Open[calc]);
        Assert.Equal("applied", State()["proposal"]!["changes"]![0]!.Value<string>("status"));
        Assert.Equal(Calc, File.ReadAllText(calc)); // not saved

        var round = State()["history"]!.Last!;
        Assert.True(round.Value<bool>("live") && round.Value<bool>("undo"));
        await Send(new { type = "undoRound", id = round.Value<string>("id") });
        Assert.Equal(Calc, ide.Open[calc]);
    }

    [Fact]
    public async Task A_refinement_replaces_what_is_shown_and_a_failed_one_puts_it_back()
    {
        server.Propose = _ => new Proposal("one", [new Change("src/Calc.cs", "modify", Better, "")], 5);
        await ProposeAsync();
        server.Propose = _ => throw new InvalidOperationException("no luck");
        await Send(new { type = "send", text = "More" });
        Assert.Equal(2, Panel.Previews.HunksOf(calc).Count);
        Assert.Equal("no luck", State()["history"]!.Last!.Value<string>("text"));

        server.Propose = request =>
        {
            Assert.Equal(Better, request.Files.Single().Content);
            Assert.Equal("Fix Add", request.History.Single().Instruction);
            return new Proposal("two", [new Change("src/Calc.cs", "modify", Calc.Replace("\r\n", "\n") + "// x\n", "")], 5);
        };
        await Send(new { type = "send", text = "Only x" });
        Assert.Equal(HunkKind.Add, Panel.Previews.HunksOf(calc).Single().Kind);
        await Send(new { type = "discardAll" });
        Assert.Equal(Calc, ide.Open[calc]);
        Assert.Equal("discarded", State()["proposal"]!["changes"]![0]!.Value<string>("status"));
    }

    [Fact]
    public async Task Creates_and_removes_a_new_file_and_deletes_only_when_told()
    {
        var old = temp.Write("Old.cs", "x\n");
        server.Propose = _ => new Proposal("", [new Change("New.cs", "create", "n\n", ""), new Change("Old.cs", "delete", "", "")], 5);
        await Send(new { type = "addMention", full = old });
        await ProposeAsync();
        Assert.Equal("n\r\n", ide.Open[temp.Full("New.cs")]);
        Assert.True(File.Exists(old));
        await Panel.Previews.DecideAllAsync(temp.Full("New.cs"), accept: false);
        Assert.False(File.Exists(temp.Full("New.cs")));
        await Send(new { type = "applyAll" });
        Assert.False(File.Exists(old));
        await Send(new { type = "undoRound", id = State()["history"]!.Last!.Value<string>("id") });
        Assert.Equal("x\n", ide.Open[old]);
    }

    [Fact]
    public async Task Typing_in_a_block_settles_it_and_closing_the_file_leaves_it_pending()
    {
        server.Propose = _ => new Proposal("", [new Change("src/Calc.cs", "modify", Better, "")], 5);
        await ProposeAsync();
        ide.Type(calc, ide.Open[calc].Replace("a + b", "b + a"), new TextEdit(2, 30, 2, 35, 0));
        Assert.Single(Panel.Previews.HunksOf(calc));
        ide.Close(calc);
        Assert.Empty(Panel.Previews.HunksOf(calc));
        Assert.Equal("pending", State()["proposal"]!["changes"]![0]!.Value<string>("status"));
    }

    [Fact]
    public async Task Asks_before_sending_secrets_and_before_changing_sensitive_files()
    {
        var env = temp.Write(".env", "KEY=1\n");
        ide.OpenFile(env);
        ide.Answer = _ => false;
        await Send(new { type = "send", text = "Hi" });
        Assert.Empty(server.Asked);
        Assert.Contains(".env may hold secrets.", ide.Asked);

        ide.OpenFile(calc);
        server.Propose = _ => new Proposal("", [new Change("package.json", "create", "{}\n", "")], 5);
        await ProposeAsync();
        // It is in the file to be looked at, but not on disk, and it is not kept in bulk without a yes.
        Assert.Equal("", File.ReadAllText(temp.Full("package.json")));
        await Send(new { type = "applyAll" });
        Assert.Equal("pending", State()["proposal"]!["changes"]![0]!.Value<string>("status"));
        ide.Answer = _ => true;
        await Send(new { type = "applyAll" });
        Assert.Equal("applied", State()["proposal"]!["changes"]![0]!.Value<string>("status"));
        Assert.Equal("{}\r\n", ide.Open[temp.Full("package.json")]);
    }

    [Fact]
    public async Task Warns_when_the_file_changed_and_refuses_paths_outside()
    {
        settings.ProposalMode = "diff";
        server.Propose = _ => new Proposal("", [new Change("src/Calc.cs", "modify", Better, ""), new Change("../evil.cs", "create", "x", "")], 5);
        await ProposeAsync();
        ide.Open[calc] += "// mine\r\n";
        var changes = State()["proposal"]!["changes"]!;
        await Send(new { type = "apply", id = changes[0]!.Value<string>("id") });
        Assert.False(File.Exists(Path.Combine(temp.Path, "..", "evil.cs")));
        await Send(new { type = "apply", id = changes[1]!.Value<string>("id") });
        Assert.Contains("src/Calc.cs has changed since the proposal was made.", ide.Asked);
        Assert.Equal(["failed", "applied"], State()["proposal"]!["changes"]!.Select(c => c.Value<string>("status")));
    }

    [Fact]
    public async Task Accepts_automatically_saves_and_runs_the_check()
    {
        (settings.ProposalMode, settings.SaveAfterApply, settings.CheckAfterApply, settings.CheckCommand) = ("auto", true, true, "echo broken& exit 1");
        server.Propose = _ => new Proposal("", [new Change("src/Calc.cs", "modify", Better, "")], 5);
        await ProposeAsync();
        Assert.Equal(Better.Replace("\n", "\r\n"), File.ReadAllText(calc));
        var check = State()["history"]!.Last!;
        Assert.Equal(("check", 1), (check.Value<string>("kind"), check.Value<int>("exitCode")));
        settings.CheckAfterApply = false;
        await Send(new { type = "fixCheck", id = check.Value<string>("id") });
        Assert.Contains("broken", server.Proposed.Last().Instruction);
    }

    [Fact]
    public async Task Reviews_the_uncommitted_changes_and_goes_to_a_finding()
    {
        Directory.Delete(temp.Full(".git"));
        await temp.CommitAsync();
        temp.Write("src/Calc.cs", Calc + "// new\r\n");
        await Send(new { type = "mode", mode = "review" });
        await Send(new { type = "send", text = "" });
        var review = State()["history"]!.Last!;
        Assert.Equal("review", review.Value<string>("kind"));
        await Send(new { type = "finding", id = review.Value<string>("id"), index = 0 });
        Assert.Equal(1, ide.Shown);
    }

    [Fact]
    public async Task Cancels_and_reports_errors_in_the_chat()
    {
        server.Wait = true;
        var running = Send(new { type = "send", text = "Slow" });
        while (server.Asked.Count == 0)
        {
            await Task.Delay(10);
        }
        Assert.NotEqual("", State().Value<string>("busy"));
        await Send(new { type = "cancel" });
        await running;
        Assert.Equal("Cancelled.", State()["history"]!.Last!.Value<string>("text"));
        Assert.Equal("", State().Value<string>("busy"));
    }

    [Fact]
    public async Task Mentions_files_picks_them_and_reads_the_failed_build_once()
    {
        dynamic reply = (await Send(new { type = "mention", query = "read", seq = 4 }))!;
        var json = JObject.FromObject(reply);
        Assert.Equal("README.md", (string)json["items"][0]["Label"]);
        await Send(new { type = "pickFiles" });
        Assert.Equal("README.md", State()["context"]!["files"]![0]!.Value<string>("path"));
        await Send(new { type = "dropFiles", uris = new[] { new Uri(calc).AbsoluteUri, "file://server/share/x.txt", "https://x" } });
        Assert.Equal(2, State()["context"]!["files"]!.Count());

        Panel.Context.BuildFailed(new FailedCommand("Build", 1, "error CS0000", DateTime.UtcNow));
        Assert.Equal("Build", State()["failure"]!.Value<string>("command"));
        await Send(new { type = "send", text = "Why?" });
        Assert.Contains("error CS0000", server.Asked.Last().Question);
        await Send(new { type = "send", text = "Again" });
        Assert.DoesNotContain("error CS0000", server.Asked.Last().Question);
    }

    [Fact]
    public async Task Adds_related_files()
    {
        var other = temp.Write("src/Other.cs", "class Other {}\n");
        ide.Definitions.AddRange([other, calc, @"C:\Windows\win.ini"]);
        await Send(new { type = "send", text = "Hi" });
        Assert.Equal(["src/Calc.cs", "src/Other.cs"], server.Asked.Last().Files.Select(f => f.Path));
        await Send(new { type = "includeRelated", value = false });
        await Send(new { type = "send", text = "Hi" });
        Assert.Single(server.Asked.Last().Files);
    }

    [Fact]
    public async Task Conversations_are_kept_searched_and_restored()
    {
        await Send(new { type = "send", text = "First question" });
        await Send(new { type = "newConversation" });
        await Send(new { type = "send", text = "Second" });
        using (var again = new Controller(ide, settings, data.Path))
        {
            Assert.Equal(2, again.History.List.Count);
        }
        ide.Pick = items => (items.First(i => i.Label.Contains("First")), PickAction.Open);
        await Send(new { type = "conversations" });
        Assert.Equal("First question", State()["thread"]!.Value<string>("title"));
        await Send(new { type = "exportConversation" });
        Assert.StartsWith("# First question", ide.Document);
        ide.Answer = _ => false;
        await Send(new { type = "deleteConversation" });
        Assert.Equal(1, State()["thread"]!.Value<int>("count"));
    }

    [Fact]
    public async Task Demo_mode_needs_no_server()
    {
        await Send(new { type = "demo", value = true });
        Assert.True(State()["connection"]!.Value<bool>("demo"));
        await ProposeAsync("Try");
        Assert.Contains(DemoClient.Marker, ide.Open[calc]);
        await Panel.CommitMessageAsync(); // not a real repository: an error in the chat, not a crash
        Assert.Equal("error", State()["history"]!.Last!.Value<string>("kind"));
    }

    [Fact]
    public async Task The_lightbulb_asks_for_a_fix_of_its_line()
    {
        server.Propose = _ => new Proposal("", [], 1);
        await Panel.FixProblemAsync(new Problem(calc, 3, true, "Wrong", "C#", "CS7"), explain: false);
        var request = server.Proposed.Single();
        Assert.StartsWith("Fix this error, line 3: Wrong (C# CS7)", request.Instruction);
        Assert.Equal(("fix", 3, 3), (request.Kind, request.Selection!.StartLine, request.Selection.EndLine));
    }

    [Fact]
    public async Task A_server_with_its_own_models_asks_for_the_api_token_and_shows_the_model()
    {
        server.Who = () => throw new ApiException(System.Net.HttpStatusCode.Unauthorized, "401: Missing or wrong token.", true);
        await Send(new { type = "connect" });
        var connection = State()["connection"]!;
        Assert.True(connection.Value<bool>("connected"));
        Assert.False(connection.Value<bool>("signIn"));
        Assert.Equal("", connection.Value<string>("user"));

        server.Who = () => new WhoAmI("service", "token", "local", new Dictionary<string, string> { ["strong"] = "coder", ["fast"] = "coder" });
        await Send(new { type = "setApiToken" });
        connection = State()["connection"]!;
        Assert.Equal(("service", "coder"), (connection.Value<string>("user"), connection.Value<string>("model")));

        server.Who = () => new WhoAmI("ana", "company", "palantir", new Dictionary<string, string> { ["strong"] = "ri.language-model" });
        await Send(new { type = "connect" });
        Assert.Equal("", State()["connection"]!.Value<string>("model"));
    }

    private static ToolCall Call(string id, string name, object arguments) => new(id, name, JObject.FromObject(arguments));

    [Fact]
    public async Task Sends_again_what_failed_and_makes_the_change_an_answer_describes()
    {
        server.Reply = _ => throw new InvalidOperationException("no luck");
        await Send(new { type = "send", text = "How do I fix Add?" });
        Assert.True(State()["history"]!.Last!.Value<bool>("retry"));
        server.Reply = _ => new AskResponse("Use + in src/Calc.cs:3", 7);
        await Send(new { type = "retry" });
        var history = State()["history"]!;
        Assert.Equal(2, history.Count());
        Assert.True(history[1]!.Value<bool>("doable"));
        Assert.Equal(["src/Calc.cs:3"], history[1]!["links"]!.Select(l => (string?)l));
        await Send(new { type = "openLink", id = history[1]!.Value<string>("id"), text = "src/Calc.cs:3" });
        Assert.Equal(2, ide.Shown);

        server.Propose = _ => new Proposal("", [new Change("src/Calc.cs", "modify", Better, "")], 5);
        await Send(new { type = "doIt", id = history[1]!.Value<string>("id") });
        Assert.Contains("You answered:\nUse + in", server.Proposed.Single().Instruction);
        Assert.Equal(2, Panel.Previews.HunksOf(calc).Count);
    }

    [Fact]
    public async Task Looks_at_the_project_by_itself_and_remembers_the_conversation()
    {
        Directory.Delete(temp.Full(".git"));
        await temp.CommitAsync();
        server.Features = ["ask_stream", "tools"];
        server.Reply = request => request.Steps is { Count: > 0 }
            ? new AskResponse(request.Steps[0].Results[0].Text, 2)
            : new AskResponse("Let me see", 1, [Call("1", "read_file", new { path = "README.md" })]);
        await Send(new { type = "send", text = "What is this?" });
        var answer = State()["history"]!.Last!;
        Assert.Contains("# Demo", answer.Value<string>("text"));
        Assert.Equal(["Read README.md"], answer["looked"]!.Select(l => (string?)l));
        await Send(new { type = "explore", value = false });
        server.Reply = _ => new AskResponse("ok", 1);
        await Send(new { type = "send", text = "And why?" });
        Assert.Null(server.Asked.Last().Tools);
        Assert.Contains("Developer: What is this?", server.Asked.Last().Question);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task A_question_needs_no_file_nor_a_project(bool project)
    {
        ide.Active = null;
        ide.WorkspaceFolder = project ? temp.Path : null;
        server.Features = ["ask_stream", "tools"];
        server.Reply = _ => new AskResponse("A list", 1);
        await Send(new { type = "explore", value = project });
        await Send(new { type = "mode", mode = "ask" });
        await Send(new { type = "send", text = "What is a tuple? @changes" });
        Assert.Equal("A list", State()["history"]!.Last!.Value<string>("text"));
        var asked = server.Asked.Last();
        Assert.Empty(asked.Files);
        Assert.Equal(project, asked.Tools is not null);
        Assert.Equal(project, asked.Project is not null);
        await Send(new { type = "explore", value = false });
        await Send(new { type = "mode", mode = "edit" });
        await Send(new { type = "send", text = "Change it" });
        Assert.Equal("error", State()["history"]!.Last!.Value<string>("kind"));
    }

    [Fact]
    public async Task Does_not_write_over_a_file_it_never_read()
    {
        server.Propose = _ => new Proposal("", [new Change("README.md", "create", "gone\n", "")], 5);
        await ProposeAsync();
        Assert.StartsWith("The model wanted to replace README.md", State()["history"]!.Last!.Value<string>("text"));
        Assert.Equal("# Demo\n", File.ReadAllText(temp.Full("README.md")));
    }

    [Fact]
    public async Task The_agent_works_in_a_copy_asks_for_permission_and_tries_what_it_did()
    {
        Directory.Delete(temp.Full(".git"));
        await temp.CommitAsync();
        settings.CheckCommand = "findstr /c:\"a + b\" src\\Calc.cs";
        server.Features = ["ask_stream", "tools", "agent"];
        server.Work = request => (request.Steps?.Count ?? 0) switch
        {
            0 => new AskResponse("", 1, [Call("1", "update_plan", new { steps = new[] { new { text = "Fix", status = "doing" } } }), Call("2", "edit_file", new { path = "src/Calc.cs", old_text = "a - b", new_text = "a * b" })]),
            1 => new AskResponse("Finished", 1),
            2 => new AskResponse("", 1, [Call("3", "edit_file", new { path = "src/Calc.cs", old_text = "a * b", new_text = "a + b" })]),
            _ => new AskResponse("Now it adds", 1),
        };
        await Send(new { type = "mode", mode = "agent" });
        var running = Send(new { type = "send", text = "Fix Add" });
        var asked = new List<string>();
        while (!running.IsCompleted)
        {
            if (State()["prompt"] is JObject { HasValues: true } prompt && !asked.Contains(prompt.Value<string>("id")!))
            {
                asked.Add(prompt.Value<string>("id")!);
                Assert.Equal(Calc, File.ReadAllText(calc));
                await Send(new { type = "answer", id = prompt.Value<string>("id"), value = "always" });
            }
            await Task.Delay(10);
        }
        await running;
        Assert.Equal(2, asked.Count); // the changes, and the check
        Assert.Contains("It failed (exit code 1)", server.Worked[2].Steps!.Last().Results.Single().Text);
        var history = State()["history"]!;
        Assert.Equal(("agent", "Now it adds"), (history[1]!.Value<string>("kind"), history[1]!.Value<string>("text")));
        Assert.Equal("Fix", history[1]!["plan"]![0]!.Value<string>("text"));
        Assert.Contains("it passes", history.Last!.Value<string>("summary"));
        Assert.Equal("pass", history[1]!["report"]!["checks"]![0]!.Value<string>("state"));
        Assert.Contains("a + b", ide.Open[calc]);
        Assert.Single(Panel.Previews.HunksOf(calc)); // still to be decided
        Assert.Equal(Calc, File.ReadAllText(calc));
    }

    [Fact]
    public async Task The_agent_without_asking_writes_the_result_and_keeps_what_it_did_when_it_fails()
    {
        settings.CheckCommand = "exit 0";
        Directory.Delete(temp.Full(".git"));
        await temp.CommitAsync();
        server.Features = ["agent"];
        await Send(new { type = "agentPermissions", value = "auto" });
        Assert.Contains("Let the agent work without asking you?", ide.Asked);
        await Send(new { type = "mode", mode = "agent" });
        server.Work = request => request.Steps is { Count: > 0 }
            ? new AskResponse(request.Steps[0].Results[1].Text, 1)
            : new AskResponse("", 1, [Call("1", "write_file", new { path = "New.cs", content = "n\n" }), Call("2", "run_command", new { command = "git push" })]);
        await Send(new { type = "send", text = "Write it" });
        Assert.Contains("Refused", State()["history"]![1]!.Value<string>("text"));
        Assert.Equal("n", ide.Open[temp.Full("New.cs")].Trim());

        server.Work = request => request.Steps is { Count: > 0 } ? throw new InvalidOperationException("no luck")
            : new AskResponse("", 1, [Call("1", "write_file", new { path = "Half.cs", content = "h\n" })]);
        await Send(new { type = "send", text = "More" });
        Assert.Contains(State()["history"]!, e => e.Value<string>("text") == "no luck");
        Assert.Contains("Not finished", State()["history"]!.Last!.Value<string>("summary"));
        Assert.Equal("Half.cs", State()["proposal"]!["changes"]!.Last!.Value<string>("path"));
    }

    [Fact]
    public async Task What_nothing_has_checked_is_not_written_without_asking()
    {
        await AgentReadyAsync();
        await Send(new { type = "tab", tab = "agent" });
        server.Work = Writes("New.cs");
        await Send(new { type = "send", text = "Write it" });
        Assert.Equal("decide", State()["agentTasks"]![0]!.Value<string>("state"));
        Assert.Contains("so you decide", State()["history"]!.Last!.Value<string>("summary"));
    }

    [Fact]
    public async Task The_change_is_seen_while_it_is_written_and_gives_way_to_the_proposal()
    {
        server.Written.AddRange(["SUMMARY:\nIt adds.", "SUMMARY:\nIt adds.\n=== FILE: a.cs ===\nnew"]);
        var seen = "";
        server.Told = () => seen = State()["history"]!.Last!.Value<string>("text")!;
        await ProposeAsync();
        Assert.Equal("It adds.\n\n- `a.cs`\n\n```\nnew\n```", seen);
        Assert.Equal("proposal", State()["history"]!.Last!.Value<string>("kind"));
        Assert.Equal(2, State()["history"]!.Count());
    }

    [Fact]
    public void The_panel_gets_only_what_changes()
    {
        var sender = new StateSender();
        object State(string? error, params string[] history) => new { error, tab = "chat", history = history.Select(text => new { text }) };
        string Next(object state) => sender.Changes(state).ToString(Newtonsoft.Json.Formatting.None);
        Assert.Equal("{\"type\":\"state\",\"state\":{\"error\":\"no\",\"tab\":\"chat\",\"history\":[]},\"gone\":[],\"from\":0}", Next(State("no")));
        Assert.Equal("{\"type\":\"state\",\"state\":{\"history\":[{\"text\":\"a\"},{\"text\":\"b\"}]},\"gone\":[\"error\"],\"from\":0}", Next(State(null, "a", "b")));
        Assert.Equal("{\"type\":\"state\",\"state\":{\"history\":[{\"text\":\"bc\"}]},\"gone\":[],\"from\":1}", Next(State(null, "a", "bc")));
        Assert.Equal("{\"type\":\"state\",\"state\":{},\"gone\":[],\"from\":2}", Next(State(null, "a", "bc")));
        Assert.Equal("{\"type\":\"state\",\"state\":{\"history\":[]},\"gone\":[],\"from\":1}", Next(State(null, "a")));
    }

    [Fact]
    public async Task Reads_the_whole_repository_and_sends_what_it_knows()
    {
        Directory.Delete(temp.Full(".git"));
        await temp.CommitAsync();
        server.Features = ["ask_stream", "project_guide"];
        await Send(new { type = "learnProject" });
        Assert.Contains("Read the whole repository?", ide.Asked);
        Assert.True(State()["guide"]!.Value<bool>("exists"));
        Assert.True(File.Exists(temp.Full(".patogramer/overview.md")));
        await Send(new { type = "send", text = "Hi" });
        Assert.Contains("About", server.Asked.Last().Guide);
        await Send(new { type = "learnProject" });
        Assert.Contains(ide.Said, s => s.StartsWith("The project guide is up to date"));
    }

    [Fact]
    public async Task Works_in_a_chat_while_another_one_is_used()
    {
        ide.Answer = _ => false;
        var go = new TaskCompletionSource<bool>();
        server.Hold = request => request.Question.StartsWith("Slow") ? go.Task : Task.CompletedTask;
        var slow = Send(new { type = "send", text = "Slow" });
        var first = Panel.History.Current.Id;
        await Send(new { type = "newConversation" });
        Assert.Equal("", State().Value<string>("busy"));
        Assert.Equal("Slow", State()["elsewhere"]![0]!.Value<string>("title"));
        await Send(new { type = "send", text = "Quick" });
        Assert.Equal("Hello you", State()["history"]!.Last!.Value<string>("text"));
        go.SetResult(true);
        await slow;
        Assert.Equal(2, State()["history"]!.Count());
        Assert.Empty(State()["elsewhere"]!);
        Assert.Contains("The answer is in the chat “Slow”.", ide.Said);
        await Send(new { type = "openConversation", id = first });
        Assert.Equal("Hello you", State()["history"]!.Last!.Value<string>("text"));
        Assert.Equal((7, 7), (State()["history"]!.Last!.Value<int>("tokens"), State()["thread"]!.Value<int>("tokens")));
    }

    [Fact]
    public async Task Each_chat_has_its_own_changes_in_the_files()
    {
        server.Propose = _ => new Proposal("one", [new Change("src/Calc.cs", "modify", Better, "")], 5);
        await ProposeAsync();
        var first = Panel.History.Current.Id;
        await Send(new { type = "newConversation" });
        Assert.Equal(Calc, ide.Open[calc]);
        await Send(new { type = "mode", mode = "ask" });
        await Send(new { type = "send", text = "And this?" });
        Assert.Equal(Workspace.Normalize(Calc), Workspace.Normalize(server.Asked.Last().Files.Single().Content));
        await Send(new { type = "openConversation", id = first });
        Assert.Equal(2, Panel.Previews.HunksOf(calc).Count);
        // The model reads the project, not what is only proposed.
        await Send(new { type = "send", text = "What does it do?" });
        Assert.DoesNotContain("a + b", server.Asked.Last().Files.Single().Content);
    }

    [Fact]
    public async Task Undoes_a_round_after_restarting_and_keeps_what_came_later()
    {
        settings.ProposalMode = "auto";
        var before = string.Concat(Enumerable.Range(1, 12).Select(i => $"line {i}\n"));
        var notes = temp.Write("notes.txt", before);
        ide.OpenFile(notes);
        server.Propose = _ => new Proposal("", [new Change("notes.txt", "modify", before.Replace("line 2\n", "two\n"), "")], 5);
        await ProposeAsync();
        ide.Open[notes] = ide.Open[notes].Replace("line 11\n", "mine\n");
        controller!.Dispose();
        controller = null;
        var round = State()["history"]!.Last!;
        Assert.True(round.Value<bool>("undo"));
        await Send(new { type = "undoRound", id = round.Value<string>("id") });
        Assert.Equal(before.Replace("line 11\n", "mine\n"), ide.Open[notes]);
        Assert.False(State()["history"]![1]!.Value<bool>("undo"));
    }

    [Fact]
    public async Task Fixes_a_finding_and_then_the_rest()
    {
        Directory.Delete(temp.Full(".git"));
        await temp.CommitAsync();
        temp.Write("src/Calc.cs", Calc + "// new\r\n");
        server.Findings = [new Finding("src/Calc.cs", 2, "warning", "First"), new Finding("README.md", 1, "info", "Second"), new Finding("src/Calc.cs", 3, "info", "Third")];
        await Send(new { type = "mode", mode = "review" });
        await Send(new { type = "send", text = "" });
        var id = State()["history"]!.Last!.Value<string>("id");
        await Send(new { type = "fixFindings", id, index = 1 });
        var request = server.Proposed.Single();
        Assert.Equal(("fix", "README.md"), (request.Kind, request.Files.Single().Path));
        Assert.Contains("- README.md:1 (info): Second", request.Instruction);
        await Send(new { type = "fixFindings", id });
        Assert.DoesNotContain("Second", server.Proposed.Last().Instruction.Split(["Earlier"], StringSplitOptions.None)[0]);
        Assert.Contains("Third", server.Proposed.Last().Instruction);
        Assert.Equal([1, 0, 2], State()["history"]![1]!["asked"]!.Select(i => (int)i));
        await Send(new { type = "fixFindings", id });
        Assert.Equal(2, server.Proposed.Count);
    }

    /// <summary>Runs the agent, answering what it asks with <paramref name="answer"/>.</summary>
    private async Task AnsweringAsync(Task running, Func<JObject, (string Value, string Text)> answer)
    {
        while (!running.IsCompleted)
        {
            if (State()["prompt"] is JObject { HasValues: true } prompt)
            {
                var (value, text) = answer(prompt);
                await Send(new { type = "answer", id = prompt.Value<string>("id"), value, text });
            }
            await Task.Delay(10);
        }
        await running;
    }

    [Fact]
    public async Task The_agent_shows_its_plan_and_follows_the_one_the_developer_corrects()
    {
        Directory.Delete(temp.Full(".git"));
        await temp.CommitAsync();
        server.Features = ["agent", "agent_plan"];
        server.Work = request => (request.Steps?.Count ?? 0) switch
        {
            0 => new AskResponse("", 1, [Call("1", "write_file", new { path = "New.cs", content = "n\n" })]),
            1 => new AskResponse("", 1, [Call("2", "propose_plan", new { steps = new[] { "Everything" }, notes = "Quick" })]),
            2 => new AskResponse("", 1, [Call("3", "propose_plan", new { steps = new[] { "Write", "Try" } })]),
            _ => new AskResponse("Done", 1),
        };
        await Send(new { type = "mode", mode = "agent" });
        List<string> shown = [];
        await AnsweringAsync(Send(new { type = "send", text = "Do it" }), prompt =>
        {
            Assert.Equal("plan", prompt.Value<string>("kind"));
            shown.Add(string.Join("+", prompt["steps"]!));
            return shown.Count == 1 ? ("other", "Smaller") : ("ok", "1. Write\n2. Write the tests");
        });
        Assert.Equal(["Everything", "Write+Try"], shown);
        var results = server.Worked.Last().Steps!.Select(s => s.Results.Single().Text).ToList();
        Assert.Contains("Not yet: show your plan", results[0]);
        Assert.Contains("They say: Smaller", results[1]);
        Assert.Contains("2. Write the tests", results[2]);
        Assert.Equal(["Write", "Write the tests"], State()["history"]![1]!["plan"]!.Select(p => p.Value<string>("text")));
        Assert.Contains("propose_plan", server.Worked[0].Tools!);

        await Send(new { type = "agentPlan", value = false });
        await AnsweringAsync(Send(new { type = "send", text = "Again" }), _ => ("no", ""));
        Assert.DoesNotContain("propose_plan", server.Worked.Last().Tools!);
    }

    [Fact]
    public async Task The_agent_goes_on_from_where_it_stopped_also_after_restarting()
    {
        Directory.Delete(temp.Full(".git"));
        await temp.CommitAsync();
        server.Features = ["agent"];
        (settings.AgentPermissions, settings.ProposalMode) = ("auto", "review");
        server.Work = request => request.Steps is { Count: > 0 } ? throw new InvalidOperationException("no luck")
            : new AskResponse("", 3, [Call("1", "write_file", new { path = "Half.cs", content = "half\n" })]);
        await Send(new { type = "mode", mode = "agent" });
        await Send(new { type = "send", text = "Long task" });
        Assert.True(State().Value<bool>("resume"));
        Assert.Equal("decide", State()["agentTasks"]![0]!.Value<string>("state"));

        controller!.Dispose();
        controller = null;
        ide.Open.Clear();
        File.Delete(temp.Full("Half.cs"));
        Assert.True(State().Value<bool>("resume"));
        server.Work = request => request.Steps!.Count == 1
            ? new AskResponse("", 3, [Call("2", "read_file", new { path = "Half.cs" })])
            : new AskResponse("All done", 3);
        await Send(new { type = "resume" });
        var last = server.Worked.Last();
        Assert.StartsWith("Long task", last.Question);
        Assert.Contains("This task stopped half way", last.Question);
        Assert.Contains("half", last.Steps!.Last().Results[0].Text);
        Assert.Contains(State()["history"]!, e => e.Value<string>("text") == "All done" && e.Value<int>("tokens") == 7); // one of them, reviewing its changes
        Assert.Equal("Half.cs", State()["proposal"]!["changes"]!.Single().Value<string>("path"));
        Assert.False(State().Value<bool>("resume"));
    }

    [Fact]
    public async Task Shows_the_output_of_the_check_while_it_runs()
    {
        settings.CheckCommand = "echo first& ping -n 3 127.0.0.1 >nul& echo last";
        await Send(new { type = "connect" });
        var running = Send(new { type = "runCheck" });
        var live = false;
        while (!running.IsCompleted)
        {
            live |= State()["history"]!.Last is { } last && last.Value<bool?>("streaming") == true && last.Value<string>("output") == "first";
            await Task.Delay(20);
        }
        await running;
        Assert.True(live);
        var done = State()["history"]!.Last!;
        Assert.Contains("last", done.Value<string>("output"));
        Assert.Null(done["streaming"]);
    }

    [Fact]
    public async Task The_team_shares_rules_and_commands()
    {
        server.Features = ["ask_stream", "team"];
        await Send(new { type = "connect" });
        await Send(new { type = "page", page = "team" });
        Assert.Equal("team", State()["page"]!.Value<string>("id"));
        var saved = await Send(new { type = "saveTeam", kind = "command", name = "Nuevo Endpoint", text = "Add {input} with tests", mode = "ask", here = true, isNew = true });
        Assert.Equal("teamSaved", JObject.FromObject(saved!).Value<string>("type"));
        Assert.Equal("nuevo-endpoint", State()["commands"]!.Single().Value<string>("name"));
        Assert.Equal(Path.GetFileName(temp.Path), server.Items.Single().Project);
        Assert.Null(await Send(new { type = "saveTeam", kind = "rule", name = "x", text = " ", mode = "", here = false, isNew = true }));
        Assert.Equal("Write a name and a text.", State()["page"]!.Value<string>("error"));

        await Send(new { type = "send", text = "/nuevo-endpoint invoices" });
        Assert.StartsWith("Add invoices with tests", server.Asked.Last().Question);
        Assert.Equal("/nuevo-endpoint invoices", State()["history"]![0]!.Value<string>("text"));
        await Send(new { type = "send", text = "/other thing" });
        Assert.StartsWith("/other thing", server.Asked.Last().Question);
        await Send(new { type = "deleteTeam", kind = "command", name = "nuevo-endpoint" });
        Assert.Empty(server.Items);
    }

    [Fact]
    public async Task Only_a_manager_sees_what_everybody_uses()
    {
        server.Features = ["ask_stream", "usage"];
        await Send(new { type = "connect" });
        await Send(new { type = "page", page = "usage" });
        Assert.False(server.Everybody);
        Assert.Null(State()["page"]!["report"]!["users"]);
        server.Who = () => new WhoAmI("boss", "company", "palantir", null, Manager: true);
        await Send(new { type = "connect" });
        await Send(new { type = "usage", from = "2026-02-28", to = "2026-02-01", everybody = true });
        Assert.True(server.Everybody);
        var page = State()["page"]!;
        Assert.Equal(("2026-02-01", "2026-02-28", true), (page.Value<string>("from"), page.Value<string>("to"), page.Value<bool>("manager")));
        Assert.Equal("=ana", page["report"]!["users"]![0]!.Value<string>("user"));
        Assert.Contains("\"'=ana\",ask,2,30", Usage.ToCsv(await server.UsageAsync("a", "b", true, default)));
        await Send(new { type = "page" });
        Assert.Null(State()["page"]);
    }

    private async Task AgentReadyAsync()
    {
        Directory.Delete(temp.Full(".git"));
        await temp.CommitAsync();
        server.Features = ["ask_stream", "agent"];
        (settings.AgentPermissions, settings.ProposalMode) = ("auto", "review");
    }

    /// <summary>A server that writes each of these files, one at a time, and says it is done.</summary>
    private static Func<AgentRequest, AskResponse> Writes(params string[] names) => request =>
        (request.Steps?.Count ?? 0) is var done && done < names.Length
            ? new AskResponse("", 1, [Call($"{done}", "write_file", new { path = names[done], content = $"{names[done]}\n" })])
            : new AskResponse("Done", 1);

    [Fact]
    public async Task The_agent_has_its_own_tab_with_the_list_of_its_tasks()
    {
        await AgentReadyAsync();
        await Send(new { type = "send", text = "Hello" });
        await Send(new { type = "tab", tab = "agent" });
        var state = State();
        Assert.Equal(("agent", true, "agent"), (state.Value<string>("tab"), state.Value<bool>("listing"), state.Value<string>("mode")));
        Assert.Empty(state["agentTasks"]!);

        settings.CheckCommand = "exit 0";
        server.Work = Writes("New.cs");
        await Send(new { type = "send", text = "Write it" });
        state = State();
        Assert.False(state.Value<bool>("listing"));
        Assert.Equal(("Write it", "finished"), (state["agentTasks"]![0]!.Value<string>("title"), state["agentTasks"]![0]!.Value<string>("state")));
        Assert.Equal(1, state["thread"]!.Value<int>("count")); // the task is not one of the chats

        await Send(new { type = "tab", tab = "chat" });
        Assert.Equal(("ask", "Hello"), (State().Value<string>("mode"), State()["history"]![0]!.Value<string>("text")));

        await Send(new { type = "toAgent", text = "" });
        Assert.Contains("Do what we have talked about", server.Worked.Last().Question);
        Assert.Contains("Hello you", server.Worked.Last().Question);
        Assert.Equal(2, State()["agentTasks"]!.Count());

        ide.Answer = _ => false; // no undo
        await Send(new { type = "deleteConversation", id = State()["agentTasks"]!.Last!.Value<string>("id") });
        Assert.Single(State()["agentTasks"]!);
    }

    [Fact]
    public async Task The_tasks_of_the_agent_wait_their_turn()
    {
        await AgentReadyAsync();
        settings.AgentPermissions = "ask";
        ide.InFront = false;
        server.Work = Writes("New.cs");
        await Send(new { type = "tab", tab = "agent" });
        var first = Send(new { type = "send", text = "First" });
        while (State()["prompt"] is not JObject { HasValues: true })
        {
            await Task.Delay(10);
        }
        var prompt = State()["prompt"]!.Value<string>("id");
        await Send(new { type = "tab", tab = "agent" });
        await Send(new { type = "send", text = "Second" });
        Assert.True(State().Value<bool>("listing"));
        await Send(new { type = "send", text = "Third" });
        Assert.Equal(["asking", "waiting", "waiting"], State()["agentTasks"]!.Select(t => t.Value<string>("state")));
        var asking = State()["agentTasks"]![0]!; // it can be answered from the list
        Assert.Equal((prompt, "permission"), (asking["prompt"]!.Value<string>("id"), asking["prompt"]!.Value<string>("kind")));
        Assert.NotNull(asking.Value<string>("started"));
        Assert.Contains("Patogramer needs your answer", Assert.Single(ide.SystemNotices));
        settings.SystemNotices = false;
        var third = State()["agentTasks"]!.Single(t => t.Value<string>("title") == "Third");
        Assert.Equal(2, third.Value<int>("place"));
        await Send(new { type = "unqueue", id = third.Value<string>("id") });

        settings.AgentPermissions = "auto";
        server.Work = _ => new AskResponse("Nothing to do", 1);
        await Send(new { type = "switchConversation", id = State()["agentTasks"]![0]!.Value<string>("id") });
        await Send(new { type = "answer", id = prompt, value = "no" });
        await first;
        for (var i = 0; i < 500 && State()["agentTasks"]!.Any(t => t.Value<string>("state") is "working" or "waiting"); i++)
        {
            await Task.Delay(10);
        }
        Assert.Contains(server.Worked, w => w.Question.StartsWith("Second", StringComparison.Ordinal));
        Assert.DoesNotContain(server.Worked, w => w.Question.StartsWith("Third", StringComparison.Ordinal));
    }

    [Fact]
    public async Task What_waited_when_visual_studio_was_closed_waits_until_it_is_started()
    {
        await AgentReadyAsync();
        await Send(new { type = "tab", tab = "agent" });
        var thread = Panel.History.Current.Id;
        Panel.History.Add(Entry.User("agent", "Later", [], temp.Path));
        Panel.History.SetWaiting(thread, new WaitingTask(1, "Later", "Later", temp.Path, []));
        controller!.Dispose();
        controller = null;
        await Panel.Queue.NextAsync();
        Assert.Empty(server.Worked);
        Assert.True(State()["waiting"]!.Value<bool>("paused"));
        await Send(new { type = "startQueue" });
        for (var i = 0; i < 500 && State()["agentTasks"]![0]!.Value<string>("state") != "finished"; i++)
        {
            await Task.Delay(10);
        }
        Assert.StartsWith("Later", server.Worked.Single().Question);
        Assert.Equal("finished", State()["agentTasks"]![0]!.Value<string>("state"));
    }

    [Fact]
    public async Task The_agent_reviews_its_own_changes_and_goes_back_to_a_step()
    {
        await AgentReadyAsync();
        server.Findings = [new("One.cs", 1, "warning", "Too  short"), new("One.cs", 1, "info", "Fine")];
        server.Work = Writes("One.cs", "Two.cs");
        await Send(new { type = "mode", mode = "agent" });
        await Send(new { type = "send", text = "Two files" });
        var review = server.Worked.Last().Steps!.Last().Results.Single().Text;
        Assert.Contains("One.cs:1 (warning): Too short", review);
        Assert.DoesNotContain("Fine", review);
        Assert.Contains("went over 1 thing ", State()["history"]!.Last!.Value<string>("summary"));
        var worked = State()["history"]!.Single(e => e.Value<string>("kind") == "agent");
        Assert.Equal(3, worked["points"]!.Count());

        server.Findings = [];
        server.Work = _ => new AskResponse("Another way", 1);
        ide.Choice = 0; // undo what was written since
        await Send(new { type = "goBack", id = worked.Value<string>("id"), index = 1, text = "Only one" });
        var last = server.Worked.Last();
        Assert.Contains("gone back to this moment", last.Question);
        Assert.Contains("Only one", last.Question);
        Assert.Single(last.Steps!);
        Assert.Equal(["One.cs"], State()["proposal"]!["changes"]!.Select(c => c.Value<string>("path")));
        Assert.True(State()["history"]!.Last(e => e.Value<string>("role") == "user").Value<bool>("fixed"));
    }

    [Fact]
    public async Task The_agent_hears_the_developer_shares_the_work_and_proves_its_fix()
    {
        await AgentReadyAsync();
        settings.AgentHelpers = true;
        server.Features = [.. server.Features, "model_choice", "agent_summary"];
        server.Findings = [];
        var models = new List<string>();
        server.Work = request =>
        {
            if (request.Activity == "helper")
            {
                lock (models)
                {
                    models.Add($"{request.Question}: {request.Model}");
                }
                return request.Steps is { Count: > 0 } ? new AskResponse("Written.", 1)
                    : new AskResponse("", 1, [Call("1", "write_file", new { path = $"src/{request.Question}.txt", content = "x\n" })]);
            }
            switch (request.Steps?.Count ?? 0)
            {
                case 0:
                    return new AskResponse("", 1, [
                        Call("1", "edit_file", new { path = "src/Calc.cs", old_text = "a - b", new_text = "a + b" }),
                        Call("2", "write_file", new { path = "test.cmd", content = "@findstr /c:\"a + b\" src\\Calc.cs\n" })]);
                case 1:
                    Assert.True(State().Value<bool>("listens"));
                    Send(new { type = "tell", text = " Do not touch README.md " }).Wait();
                    Assert.Equal((false, "Do not touch README.md"), Said());
                    return new AskResponse("", 1, [Call("3", "share_work", JObject.Parse("{ parts: [{ title: 'One', task: 'one', simple: true }, { title: 'Two', task: 'two' }] }"))]);
                case 3:
                    return new AskResponse("", 1, [Call("4", "prove_fix", new { tests = new[] { "test.cmd" }, command = ".\\test.cmd" })]);
                default:
                    return new AskResponse("Fixed", 1);
            }
        };
        (bool, string?) Said() => State()["history"]!.Single(e => e.Value<string>("kind") == "agent")["said"]!.Select(s => (s.Value<bool>("read"), s.Value<string>("text"))).Single();
        await Send(new { type = "mode", mode = "agent" });
        await Send(new { type = "send", text = "Fix Add" });
        Assert.Equal((true, "Do not touch README.md"), Said());
        Assert.False(State().Value<bool>("listens"));
        var steps = server.Worked.Last(r => r.Activity != "helper").Steps!;
        Assert.Contains("Changed: src/one.txt", steps[1].Results.Single().Text);
        Assert.Contains("Changed: src/two.txt", steps[1].Results.Single().Text);
        Assert.Equal("developer_says", steps[2].Calls.Single().Name);
        Assert.StartsWith("The test fails without your fix", steps[3].Results.Single().Text);
        Assert.Equal(["one: fast", "two: strong"], models.Distinct().OrderBy(m => m));
        Assert.Contains("Proven with a test: `.\\test.cmd`", State()["history"]!.Last!.Value<string>("summary"));
        Assert.Equal(["src/Calc.cs", "src/one.txt", "src/two.txt", "test.cmd"], State()["proposal"]!["changes"]!.Select(c => c.Value<string>("path")).OrderBy(p => p, StringComparer.Ordinal));
    }

    [Fact]
    public async Task What_helps_the_agent_can_be_turned_off()
    {
        await AgentReadyAsync();
        server.Features = [.. server.Features, "model_choice"];
        (settings.AgentHelpers, settings.AgentTestFirst) = (false, false);
        await Send(new { type = "setting", name = "agentMixModels", value = false });
        await Send(new { type = "mode", mode = "agent" });
        await Send(new { type = "send", text = "Hi" });
        var request = server.Worked.Single();
        Assert.Equal("strong", request.Model);
        Assert.DoesNotContain("share_work", request.Tools!);
        Assert.DoesNotContain("prove_fix", request.Tools!);
        Assert.Contains("start_app", request.Tools!);
    }

    [Fact]
    public async Task A_message_already_sent_can_be_changed_and_sent_again()
    {
        await Send(new { type = "send", text = "One" });
        await Send(new { type = "send", text = "Two" });
        var id = State()["history"]![0]!.Value<string>("id");
        await Send(new { type = "resend", id, text = "Other" });
        Assert.StartsWith("Other", server.Asked.Last().Question);
        Assert.Equal(["Other", "Hello you"], State()["history"]!.Select(e => e.Value<string>("text")));
    }

    [Fact]
    public async Task An_answer_that_was_no_good_is_asked_again_saying_why()
    {
        await Send(new { type = "send", text = "One" });
        await Send(new { type = "send", text = "Two" });
        string Id(int at) => State()["history"]![at]!.Value<string>("id")!;
        await Send(new { type = "rate", id = Id(1), good = false });
        await Send(new { type = "rate", id = Id(3), good = false });
        Assert.Equal([null, true], new[] { 1, 3 }.Select(i => State()["history"]![i]!.Value<bool?>("again"))); // only the latest one
        await Send(new { type = "again", id = Id(1), reason = "wrong" });
        Assert.Equal(2, server.Asked.Count);
        await Send(new { type = "again", id = Id(3), reason = "wrong", text = "it is blue" });
        var asked = server.Asked.Last().Question;
        Assert.StartsWith("Two", asked);
        Assert.Contains("It had mistakes", asked);
        Assert.Contains("In their words: it is blue", asked);
        Assert.Contains("Developer: One", asked);
        Assert.DoesNotContain("Hello you", asked);
        Assert.Equal(["One", "Hello you", "Two", "Hello you"], State()["history"]!.Select(e => e.Value<string>("text")));
        Assert.Null(State()["history"]![3]!["rating"]);
    }

    [Fact]
    public async Task A_proposal_that_was_no_good_is_taken_back_and_the_one_before_it_stays()
    {
        server.Propose = _ => new Proposal("one", [new Change("src/Calc.cs", "modify", Better, "")], 5);
        await ProposeAsync();
        server.Propose = _ => new Proposal("two", [new Change("src/Calc.cs", "modify", "bad\n", ""), new Change("New.cs", "create", "n\n", "")], 5);
        await Send(new { type = "send", text = "More" });
        var second = State()["history"]!.Last(e => e.Value<string>("kind") == "proposal").Value<string>("id");
        await Send(new { type = "rate", id = second, good = false });
        server.Propose = _ => throw new InvalidOperationException("no luck");
        await Send(new { type = "again", id = second, reason = "other" });
        var request = server.Proposed.Last();
        Assert.StartsWith("More", request.Instruction);
        Assert.Contains("It was not what was asked", request.Instruction);
        Assert.Equal([("Fix Add", "one")], request.History.Select(r => (r.Instruction.Split('\n')[0], r.Summary)));
        Assert.Contains("a + b", request.Files.Single().Content);
        // Nothing came: the first proposal is still there to decide.
        Assert.Equal(["src/Calc.cs"], State()["proposal"]!["changes"]!.Select(c => c.Value<string>("path")));
        Assert.True(State()["history"]!.Single(e => e.Value<string>("kind") == "proposal").Value<bool>("live"));
        Assert.Equal(2, State()["proposal"]!["changes"]![0]!.Value<int>("blocks"));
    }

    [Fact]
    public async Task What_a_bad_proposal_said_is_not_told_again()
    {
        server.Propose = _ => new Proposal("It is the other way round", [], 5);
        await ProposeAsync();
        await Send(new { type = "rate", id = State()["history"]![1]!.Value<string>("id"), good = false });
        await Send(new { type = "send", text = "Give me the code" });
        Assert.Equal("", server.Proposed.Last().History.Single().Summary);
    }

    [Fact]
    public async Task Editing_a_message_whose_changes_were_applied_asks_what_to_do_with_them()
    {
        server.Propose = _ => new Proposal("Adds", [new Change("src/Calc.cs", "modify", Better, "")], 5);
        settings.ProposalMode = "auto";
        await ProposeAsync();
        var applied = Workspace.Normalize(ide.Open[calc]);
        Assert.Contains("a + b", applied);
        var id = State()["history"]![0]!.Value<string>("id");
        ide.Choice = null;
        await Send(new { type = "resend", id, text = "Other" });
        Assert.Single(server.Proposed); // they changed their mind
        ide.Choice = 0;
        server.Propose = _ => new Proposal("Nothing", [], 1);
        await Send(new { type = "resend", id, text = "Other" });
        Assert.Equal(2, server.Proposed.Count);
        Assert.Contains("a - b", ide.Open[calc]);
    }

    [Fact]
    public async Task A_message_can_bring_the_changes_the_build_the_errors_and_a_folder()
    {
        Directory.Delete(temp.Full(".git"));
        await temp.CommitAsync();
        temp.Write("README.md", "# Other\n");
        ide.Problems.Add(new Problem(temp.Full("README.md"), 1, true, "Wrong", "X", "1"));
        Panel.Context.BuildPassed(new FailedCommand("Build", 0, "All good", DateTime.UtcNow));
        await Send(new { type = "send", text = "Look at @changes, @build and @errors" });
        var question = server.Asked.Last().Question;
        Assert.Contains("+# Other", question);
        Assert.Contains("All good", question);
        Assert.Contains("README.md:1: error", question);

        await Send(new { type = "send", text = "Mail me@changes.com" });
        Assert.DoesNotContain("+# Other", server.Asked.Last().Question);

        var kinds = (await Panel.Context.SuggestAsync("s")).Select(m => (m.Kind, m.Label));
        Assert.Contains(("folder", "src/"), kinds);
        await Send(new { type = "addMention", full = temp.Full("src") });
        Assert.Contains("Calc.cs", State()["context"]!.ToString());
    }

    [Fact]
    public async Task A_quick_button_uses_what_is_written_and_goes_on_in_edit()
    {
        server.Propose = _ => new Proposal("Adds", [new Change("src/Calc.cs", "modify", Better, "")], 5);
        await Send(new { type = "quick", mode = "document", text = "In Spanish" });
        Assert.Equal(("document", "edit"), (server.Proposed.Single().Kind, State().Value<string>("mode")));
    }

    [Fact]
    public async Task Suggests_code_only_if_it_is_on_and_remembers_the_answers()
    {
        server.Features = ["ask_stream", "complete"];
        await Send(new { type = "connect" });
        Panel.Completions.Pause = TimeSpan.Zero;
        Task<string> At(string text) => Panel.Completions.SuggestAsync(calc, text, text.Length, false, default);
        Assert.Equal("", await At("int a"));
        await Send(new { type = "setting", name = "completions", value = true });
        Assert.True(State()["completions"]!.Value<bool>("on"));
        Assert.Equal(" = 1;", await At("int a"));
        Assert.Equal("1;", await At("int a = ")); // typing what was suggested asks nothing
        Assert.Single(server.Completed);
        Assert.Equal("src/Calc.cs", server.Completed[0].Path);
        Assert.Equal("", await Panel.Completions.SuggestAsync(calc, "int abc = 2;", 5, false, default)); // inside a word
        Assert.Equal("", await Panel.Completions.SuggestAsync(temp.Full(".env"), "KEY=", 4, false, default));
        server.CompletionFails = true;
        Assert.Equal("", await At("other"));
        server.CompletionFails = false;
        Assert.Equal("", await At("another")); // it rests after an error
        Assert.Equal(2, server.Completed.Count);
    }

    [Fact]
    public async Task Tells_the_model_about_the_project_and_suggests_the_next_edit()
    {
        server.Features = ["ask_stream", "complete", "next_edit"];
        settings.Completions = true;
        await Send(new { type = "connect" });
        Panel.Completions.Pause = TimeSpan.Zero;
        ide.OpenFile(temp.Write("src/Shop.cs", "class Shop { Calc calc; int Total(int amount) => calc.Add(amount, 1); }\n"));
        ide.OpenFile(calc, 2);
        Panel.Notify();
        Assert.Null(await Panel.NextEdits.AskAsync(calc, Calc, 2, default)); // nothing was changed

        var changed = Calc.Replace("int Add(", "int Sum(");
        ide.Type(calc, changed);
        var place = await Panel.NextEdits.AskAsync(calc, changed, 2, default);
        Assert.Equal((3, "    int Older() => 0;"), (place!.Line, place.New.Single()));
        Assert.Equal([new RecentEdit("src/Calc.cs", "    int Add(int a, int b) => a - b;", "    int Sum(int a, int b) => a - b;")], server.NextAsked.Single().Edits);
        Assert.Null(await Panel.NextEdits.AskAsync(calc, changed, 2, default)); // the same question
        Panel.NextEdits.Dismiss(place);
        ide.Type(calc, changed + "\n");
        Assert.Null(await Panel.NextEdits.AskAsync(calc, changed + "\n", 2, default)); // they said no
        Assert.Equal(2, server.NextAsked.Count);

        const string Writing = "class Calc { Shop shop; int All() => shop.Total(";
        Assert.Equal(" = 1;", await Panel.Completions.SuggestAsync(calc, Writing, Writing.Length, false, default));
        Panel.Completions.Accepted();
        Assert.Equal("src/Shop.cs", server.Completed.Single().Context!.Single().Path);
        Assert.NotEmpty(server.Completed.Single().Edits!);
        var week = State()["typing"]!["week"]!;
        Assert.Equal((1, 1, 1, 11), (week.Value<int>("shown"), week.Value<int>("accepted"), week.Value<int>("nextShown"), week.Value<int>("tokens")));

        await Send(new { type = "setting", name = "completionsContext", value = false });
        await Panel.Completions.SuggestAsync(calc, Writing + "1, ", Writing.Length + 3, false, default);
        Assert.Null(server.Completed.Last().Context);
    }

    [Fact]
    public async Task Suggestions_are_paused_or_off_in_a_language_from_their_page()
    {
        server.Features = ["ask_stream", "complete", "next_edit"];
        await Send(new { type = "connect" });
        await Send(new { type = "setting", name = "completions", value = true });
        await Send(new { type = "page", page = "suggestions" });
        Assert.Equal("suggestions", State()["page"]!.Value<string>("id"));
        bool Asks() => Panel.Typing.ClientFor(calc, "complete") is not null;
        Assert.True(Asks());
        await Send(new { type = "pauseSuggestions", value = true });
        Assert.False(Asks());
        Assert.NotNull(State()["typing"]!.Value<long?>("pausedUntil"));
        await Send(new { type = "pauseSuggestions", value = false });
        Assert.Equal(".cs", State()["typing"]!.Value<string>("language"));
        await Send(new { type = "suggestIn", language = ".cs", value = false });
        Assert.False(Asks());
        Assert.NotNull(Panel.Typing.ClientFor(calc, "complete", asked: true));
        await Send(new { type = "suggestIn", language = ".cs", value = true });
        Assert.True(Asks());
        await Send(new { type = "setting", name = "nextEdits", value = false });
        Assert.False(Panel.NextEdits.Ready(calc));
    }

    [Fact]
    public async Task Shows_the_delicate_files_first_and_learns_from_the_corrections()
    {
        await Send(new { type = "connect" });
        for (var i = 1; i <= 2; i++)
        {
            var folder = $"fix{i}";
            server.Propose = _ => new Proposal("Adds",
                [new Change($"{folder}/a.txt", "create", "text\n", ""), new Change($"{folder}/Login.cs", "create", "var total = 1;\n", ""), new Change($"{folder}/Shop.cs", "create", "var total = 1;\n", "")], 5);
            await Send(new { type = "newConversation" });
            await ProposeAsync();
            var changes = State()["proposal"]!["changes"]!;
            Assert.Equal([$"{folder}/Login.cs", $"{folder}/Shop.cs", $"{folder}/a.txt"], changes.Select(c => c.Value<string>("path")));
            Assert.Equal("security", changes[0]!["risk"]!.Value<string>("reason"));
            await Panel.Proposals.ApplyAllAsync();
            foreach (var name in new[] { "Login.cs", "Shop.cs" })
            {
                var path = temp.Full($"{folder}/{name}");
                ide.Type(path, ide.Open[path].Replace("var", "int"));
                await ide.SaveAsync(path);
            }
        }
        Assert.Equal(4, State()["lesson"]!.Value<int>("times"));
        await Send(new { type = "lesson", value = true });
        Assert.Null(State()["lesson"]?.Value<string>("from"));
        Assert.Contains("- Write `int` instead of `var`.", ProjectNotes.Read(temp.Path));
    }

    [Fact]
    public async Task Counts_what_is_used_of_the_limit_and_a_manager_sets_it()
    {
        server.Features = ["ask_stream", "usage", "limits"];
        server.Who = () => new WhoAmI("boss", "company", "palantir", null, Manager: true, Allowance: new Allowance(100, 10));
        await Send(new { type = "connect" });
        await Send(new { type = "send", text = "Hello" });
        Assert.Equal(17, State()["connection"]!["allowance"]!.Value<long>("used"));
        await Send(new { type = "page", page = "usage" });
        Assert.True(State()["page"]!.Value<bool>("limits"));
        await Send(new { type = "setLimit", user = "ana", tokens = 5000 });
        await Send(new { type = "setLimit", user = "", tokens = (long?)null });
        Assert.Equal([("ana", 5000L), (null, null)], server.Limits);
    }

    [Fact]
    public async Task Only_managers_see_the_summary_of_the_week()
    {
        server.Features = ["ask_stream", "usage", "summary"];
        await Send(new { type = "connect" });
        Assert.False(State()["pages"]!.Value<bool>("summary"));
        server.Who = () => new WhoAmI("boss", "company", "palantir", null, Manager: true);
        await Send(new { type = "connect" });
        Assert.True(State()["pages"]!.Value<bool>("summary"));
        await Send(new { type = "page", page = "summary" });
        await Send(new { type = "week", weeks = 2 });
        Assert.Equal(Usage.WeekEnd(2, DateTime.Today), server.Week);
        Assert.Equal((2, "ana"), (State()["page"]!.Value<int>("weeksAgo"), State()["page"]!["week"]!["near"]![0]!.Value<string>("user")));
    }

    [Fact]
    public async Task Only_managers_see_how_the_server_is_doing()
    {
        server.Features = ["ask_stream", "status"];
        await Send(new { type = "connect" });
        Assert.False(State()["pages"]!.Value<bool>("status"));
        server.Who = () => new WhoAmI("boss", "company", "palantir", null, Manager: true);
        await Send(new { type = "connect" });
        await Send(new { type = "page", page = "status" });
        var report = State()["page"]!["report"]!;
        Assert.Equal((4, "big", 1), (report["kinds"]![0]!.Value<int>("ok"), report["models"]![0]!.Value<string>("model"), report["models"]![0]!.Value<int>("reserve")));
    }

    [Fact]
    public async Task Says_what_is_wrong_with_the_connection()
    {
        settings.ServerUrl = "http://devfactory.lan"; // it is refused before anything is sent
        await Send(new { type = "diagnose" });
        var page = State()["page"]!;
        Assert.Equal("diagnosis", page.Value<string>("id"));
        Assert.Equal(["fail", "skip", "skip", "skip", "skip"], page["steps"]!.Select(s => s.Value<string>("state")));
        await Send(new { type = "connect" });
        Assert.Equal("diagnosis", State()["page"]!.Value<string>("id")); // it stays when the connection changes
        await Send(new { type = "page", page = "" });
        Assert.False(State()["page"] is JObject);
    }

    [Fact]
    public async Task The_start_screen_says_what_is_half_way()
    {
        Directory.Delete(temp.Full(".git"));
        await temp.CommitAsync(("a.txt", "one\n"));
        temp.Write("a.txt", "two\n");
        temp.Write("b.txt", "new\n");
        await Send(new { type = "newConversation" });
        for (var i = 0; i < 500 && State()["moment"] is not JObject; i++)
        {
            await Task.Delay(10);
        }
        Assert.Equal((2, 0), (State()["moment"]!.Value<int>("changes"), State()["moment"]!.Value<int>("conflicts")));
    }

    [Fact]
    public async Task The_first_steps_show_until_they_are_done()
    {
        JToken? Steps() => State()["firstSteps"] is JObject steps ? steps : null;
        Assert.False(Steps()!.Value<bool>("connected"));
        await Send(new { type = "connect" });
        Assert.True(Steps()!.Value<bool>("connected"));
        await Send(new { type = "send", text = "Hello" });
        Assert.Equal((true, false), (Steps()!.Value<bool>("asked"), Steps()!.Value<bool>("kept")));
        Panel.Settings.FirstSteps = false;
        Assert.Null(Steps());
        Panel.Settings.FirstSteps = true;
        await Send(new { type = "skipFirstSteps" });
        Assert.Null(Steps());
    }

    [Fact]
    public async Task A_build_that_fails_is_explained_or_fixed_once()
    {
        await Send(new { type = "connect" });
        void Fail() => Panel.Context.BuildFailed(new FailedCommand("Build", 1, "error CS0000", DateTime.UtcNow));
        Fail();
        Assert.True(State()["failure"]!.Value<bool>("help"));
        await Send(new { type = "explainFailure" });
        Assert.Equal(("ask", "Explain why Build fails and how to fix it."), (Panel.History.All[0].Mode, Panel.History.All[0].Text));
        Assert.Contains("error CS0000", server.Asked.Last().Question);
        Assert.Null(State()["failure"]);
        Fail();
        Panel.Settings.FailureHelp = "off";
        Assert.False(State()["failure"]!.Value<bool>("help"));
        await Send(new { type = "dismissFailure" });
        Assert.Null(State()["failure"]);
    }

    [Fact]
    public async Task The_buttons_of_a_function_send_only_it()
    {
        await Send(new { type = "connect" });
        var block = new CodeBlock("Add", 1, 1, 2);
        await Panel.RunOnFunctionAsync(calc, block, "ask");
        Assert.Equal((1, 2), (ide.Active!.StartLine, ide.Active.EndLine));
        Assert.StartsWith("Explain what this code does", Panel.History.All[0].Text);
        ide.Problems.Add(new Problem(calc, 3, true, "wrong", null, null));
        await Panel.RunOnFunctionAsync(calc, block, "fix");
        Assert.Equal("Fix the errors marked in Add.", Panel.History.All.Last(e => e.Role == "user").Text);
        ide.Problems.Clear();
        await Panel.RunOnFunctionAsync(calc, block, "fix");
        Assert.Equal("Look for bugs in Add and fix them.", Panel.History.All.Last(e => e.Role == "user").Text);
        Assert.Equal("Add", CodeBlock.At([new CodeBlock("Calc", 0, 0, 9), block], 2)!.Name);
        Assert.Null(CodeBlock.At([block], 5));
    }

    [Fact]
    public void The_tasks_of_older_versions_go_to_the_agent_tab()
    {
        var history = new ChatHistory("""
            {"version":3,"current":"b","threads":[
              {"id":"a","updated":"2026-01-01","entries":[{"id":"1","role":"user","kind":"user","mode":"agent","text":"Work"}]},
              {"id":"b","updated":"2026-01-02","entries":[{"id":"2","role":"user","kind":"user","mode":"ask","text":"Hi"}]}]}
            """, _ => { });
        Assert.Equal(["a"], history.AgentTasks.Select(t => t.Id));
        Assert.Equal(["b"], history.Chats.Select(t => t.Id));
    }

    [Fact]
    public async Task Rates_an_answer_and_takes_it_back()
    {
        server.Features = ["ask_stream", "feedback"];
        await Send(new { type = "send", text = "What is it?" });
        var history = (JArray)State()["history"]!;
        var id = history[1].Value<string>("id");
        bool? Shown() => State()["history"]![1]!.Value<bool?>("rating");
        await Send(new { type = "rate", id, good = false });
        Assert.True(State().Value<bool>("rates"));
        Assert.False(Shown());
        await Send(new { type = "rate", id, good = true });
        await Send(new { type = "rate", id, good = true });
        Assert.Null(Shown());
        await Send(new { type = "rate", id = history[0].Value<string>("id"), good = true }); // only the answers
        Assert.Equal([new Rating("ask", false, null), new("ask", true, false), new("ask", null, true)], server.Rated);
        server.RatingFails = true;
        await Send(new { type = "rate", id, good = true });
        Assert.Null(Shown());
        Assert.Equal("no luck", State().Value<string>("error"));
    }

    [Fact]
    public async Task The_server_and_its_model_are_changed_from_the_panel()
    {
        JObject Page() => (JObject)State()["page"]!;
        await Send(new { type = "page", page = "connection" });
        Assert.Equal((settings.ServerUrl, false), (Page().Value<string>("server"), Page().Value<bool>("choosesModel"))); // it opens without a connection
        await Send(new { type = "server", url = "http://somewhere.lan" });
        Assert.Contains("https://", Page().Value<string>("error"));

        server.Features = ["model_settings"];
        settings.DemoMode = true;
        await Send(new { type = "server", url = "http://127.0.0.1:9000/" });
        Assert.Equal(("http://127.0.0.1:9000", false), (settings.ServerUrl, settings.DemoMode));
        Assert.Equal("old", Page()["model"]!.Value<string>("strong"));

        await Send(new { type = "findModels", url = "http://127.0.0.1:2" });
        Assert.Equal(["new", "small"], Page()["found"]!["models"]!.Values<string>());
        await Send(new { type = "saveModel", url = "http://127.0.0.1:2/v1", strong = "new", fast = "" });
        Assert.Equal(("new", true), (Page()["model"]!.Value<string>("strong"), Page().Value<bool>("saved")));

        server.ModelState = "down";
        await Panel.Connection.LookAsync();
        Assert.Equal("down", State()["connection"]!.Value<string>("modelState"));
    }

    [Fact]
    public async Task Knows_when_the_server_is_lost_and_when_it_comes_back()
    {
        (bool Connected, bool Lost) Now() => (State()["connection"]!.Value<bool>("connected"), State()["connection"]!.Value<bool>("lost"));
        await Panel.Connection.LookAsync();
        Assert.Equal((false, false), Now()); // nobody has tried to connect yet

        server.Down = new ApiException(0, "refused");
        await Panel.Connection.ConnectAsync(quiet: true);
        await Panel.Connection.LookAsync();
        Assert.Equal((false, false), Now());
        server.Down = null;
        await Panel.Connection.LookAsync();
        Assert.Equal((true, false), Now()); // it connects by itself

        server.Down = new ApiException(0, "refused");
        await Panel.Connection.LookAsync();
        Assert.Equal((true, true), Now());
        server.Down = null;
        await Panel.Connection.LookAsync();
        Assert.Equal((true, false), Now());

        server.Down = new ApiException(System.Net.HttpStatusCode.RequestTimeout, "slow");
        await Panel.Connection.LookAsync();
        Assert.Equal((true, false), Now()); // only slow once
        await Panel.Connection.LookAsync();
        Assert.Equal((true, true), Now());
    }

    [Fact]
    public async Task Chooses_the_model_and_tells_of_a_new_version()
    {
        server.Features = ["ask_stream", "model_choice"];
        server.Who = () => new WhoAmI("ana", "token", "local", new Dictionary<string, string> { ["strong"] = "big", ["fast"] = "small" }, Extensions: new Releases(
            new Release("99.0.0", new Dictionary<string, IReadOnlyList<string>> { ["en"] = ["Ducks"] }), "https://example.com/"));
        Panel.Version = "3.3.0";
        await Panel.Connection.ConnectAsync();
        var model = State()["model"]!;
        Assert.Equal((true, "strong", "small"), (model.Value<bool>("available"), model.Value<string>("chosen"), (string?)model["names"]!["fast"]));
        await Send(new { type = "setting", name = "model", value = "fast" });
        Assert.Equal("fast", State()["model"]!.Value<string>("chosen"));
        await Send(new { type = "setting", name = "model", value = "other" });
        Assert.Equal("strong", settings.Model);

        Assert.Equal(("99.0.0", "Ducks"), (State()["update"]!.Value<string>("version"), (string?)State()["update"]!["notes"]![0]));
        await Send(new { type = "dismissUpdate" });
        Assert.Null(State()["update"]);
    }

    private sealed class ScriptedServer : IDevFactoryApi
    {
        public List<(string? User, long? Tokens)> Limits { get; } = [];

        public List<Rating> Rated { get; } = [];

        public bool RatingFails { get; set; }

        public Task RateAsync(Rating rating, CancellationToken ct)
        {
            Rated.Add(rating);
            return RatingFails ? throw new InvalidOperationException("no luck") : Task.CompletedTask;
        }

        public List<CompleteRequest> Completed { get; } = [];

        public bool CompletionFails { get; set; }

        public Task SetLimitAsync(string? user, long? tokens, CancellationToken ct)
        {
            Limits.Add((user, tokens));
            return Task.CompletedTask;
        }

        public Task<Completion> CompleteAsync(CompleteRequest request, CancellationToken ct)
        {
            Completed.Add(request);
            return CompletionFails ? throw new InvalidOperationException("no luck") : Task.FromResult(new Completion(" = 1;", 3));
        }

        public List<NextEditRequest> NextAsked { get; } = [];

        /// <summary>What the model has written of a proposal, each time there is more.</summary>
        public List<string> Written { get; } = [];

        /// <summary>Called when all of it is written, before the proposal comes.</summary>
        public Action? Told { get; set; }

        /// <summary>It always says to change line 4 too.</summary>
        public Task<NextEdit> NextEditAsync(NextEditRequest request, CancellationToken ct)
        {
            NextAsked.Add(request);
            return Task.FromResult(new NextEdit(3, ["    int Old() => 0;"], ["    int Older() => 0;"], 4));
        }

        /// <summary>What a question waits for before it is answered.</summary>
        public Func<AskRequest, Task> Hold { get; set; } = _ => Task.CompletedTask;

        public IReadOnlyList<Finding> Findings { get; set; } = [new("src/Calc.cs", 2, "info", "Look")];

        public List<TeamItem> Items { get; } = [];

        public bool Everybody { get; private set; }

        public Task<UsageReport> UsageAsync(string from, string to, bool everybody, CancellationToken ct)
        {
            Everybody = everybody;
            IReadOnlyList<KindUsage> kinds = [new("ask", 2, 30)];
            return Task.FromResult(new UsageReport(from, to, 2, 30, kinds, [], everybody ? [new PersonUsage("=ana", from, 2, 30, kinds, [])] : null));
        }

        public string Week { get; private set; } = "";

        public Task<WeekSummary> WeekSummaryAsync(string to, CancellationToken ct)
        {
            Week = to;
            return Task.FromResult(new WeekSummary(Usage.AddDays(to, -6), to, 2, 30, 1, [new("ask", 2, 30)], new WeekTotals(0, 0, 0), [], [new PersonLimit("ana", 100, 90)]));
        }

        public ModelSettings Model { get; private set; } = new("local", "http://127.0.0.1:1/v1", "old", "", "ok", ["old"], 16384, 4096);

        public string? ModelState { get; set; }

        public Task<ModelSettings> ModelSettingsAsync(CancellationToken ct) => Task.FromResult(Model);

        public Task<FoundModels> FindModelsAsync(string url, CancellationToken ct) => Task.FromResult(new FoundModels(url + "/v1", ["new", "small"]));

        public Task<ModelSettings> SaveModelAsync(string url, string strong, string fast, CancellationToken ct) =>
            Task.FromResult(Model = Model with { Url = url, Strong = strong, Fast = fast });

        public Task<ServerStatus> StatusAsync(CancellationToken ct) =>
            Task.FromResult(new ServerStatus("2026-01-02T03:04:05+00:00", 1, 0, 0, [new("ask", 4, 1, 2.5, 0)], [new("big", 5, 0, 2, 1)], []));

        public Task<TeamItems> TeamAsync(CancellationToken ct) => Task.FromResult(new TeamItems(Items.ToList()));

        public Task SaveTeamItemAsync(TeamItem item, bool isNew, CancellationToken ct)
        {
            Items.Add(item);
            return Task.CompletedTask;
        }

        public Task DeleteTeamItemAsync(string kind, string name, CancellationToken ct)
        {
            Items.RemoveAll(i => i.Kind == kind && i.Name == name);
            return Task.CompletedTask;
        }

        public Func<WhoAmI> Who { get; set; } = () => new WhoAmI("ana", "token", "local", null);

        public List<AskRequest> Asked { get; } = [];

        public List<ProposeRequest> Proposed { get; } = [];

        public Func<ProposeRequest, Proposal> Propose { get; set; } = _ => new Proposal("", [], 0);

        public bool Wait { get; set; }

        public string[] Features { get; set; } = ["ask_stream"];

        public List<AgentRequest> Worked { get; } = [];

        /// <summary>What the agent's model says each time.</summary>
        public Func<AgentRequest, AskResponse> Work { get; set; } = _ => new AskResponse("Done", 1);

        public Func<AskRequest, AskResponse> Reply { get; set; } = _ => new AskResponse("Hello you", 7);

        public Task<AskResponse> AgentStreamAsync(AgentRequest request, Action<string> onText, CancellationToken ct)
        {
            Worked.Add(request);
            var reply = Work(request);
            onText(reply.Answer);
            return Task.FromResult(reply);
        }

        public List<SummaryRequest> Summarized { get; } = [];

        public Task<Summary> SummarizeAsync(SummaryRequest request, CancellationToken ct)
        {
            Summarized.Add(request);
            return Task.FromResult(new Summary("It listed the files.", 7));
        }

        public Task<GuidePart> WriteGuideAsync(GuideRequest request, CancellationToken ct) => Task.FromResult(new GuidePart($"About {request.Name}", 10));

        public string BaseUrl => "http://test/";

        public Task<ServerInfo> InfoAsync(CancellationToken ct) => Down is { } down ? throw down : Task.FromResult(new ServerInfo("DevFactory", "1", "local", "token", true, Kinds.All, Features: Features, ModelState: ModelState));

        /// <summary>What goes wrong when it is asked whether it is there.</summary>
        public Exception? Down { get; set; }

        public Task<WhoAmI> WhoAmIAsync(CancellationToken ct) => Task.FromResult(Who());

        public Task<AskResponse> AskAsync(AskRequest request, CancellationToken ct) => AskStreamAsync(request, _ => { }, ct);

        public async Task<AskResponse> AskStreamAsync(AskRequest request, Action<string> onText, CancellationToken ct)
        {
            Asked.Add(request);
            if (Wait)
            {
                await Task.Delay(-1, ct);
            }
            await Hold(request);
            var reply = Reply(request);
            foreach (var word in reply.Answer.Split(' '))
            {
                onText(word);
            }
            return reply;
        }

        public Task<Proposal> ProposeAsync(ProposeRequest request, CancellationToken ct, Action<string>? onText = null)
        {
            Proposed.Add(request);
            Written.ForEach(written => onText?.Invoke(written));
            Told?.Invoke();
            return Task.FromResult(Propose(request));
        }

        public Task<Review> ReviewAsync(ReviewRequest request, CancellationToken ct) => Task.FromResult(new Review("Fine", Findings, 1));

        public void Dispose()
        {
        }
    }
}
