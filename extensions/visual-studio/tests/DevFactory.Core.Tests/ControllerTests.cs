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
        Assert.False(File.Exists(temp.Full("package.json")));
        var id = State()["proposal"]!["changes"]![0]!.Value<string>("id");
        await Send(new { type = "apply", id });
        Assert.False(File.Exists(temp.Full("package.json")));
        ide.Answer = _ => true;
        await Send(new { type = "apply", id });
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
        await Send(new { type = "mode", mode = "job" });
        await Send(new { type = "send", text = "Build it" });
        for (var i = 0; i < 100 && State()["job"]!.Value<bool>("finished") != true; i++)
        {
            await Task.Delay(50);
        }
        Assert.Equal("Finished: all the tests pass.", State()["job"]!.Value<string>("text"));
        await Send(new { type = "downloadJob" });
        Assert.True(File.Exists(temp.Full("devfactory-demo-1.zip")));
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
        Assert.False(connection.Value<bool>("foundry"));
        Assert.Equal("", connection.Value<string>("user"));

        server.Who = () => new WhoAmI("service", "service", "vllm", new Dictionary<string, string> { ["strong"] = "coder", ["fast"] = "coder" });
        await Send(new { type = "setApiToken" });
        connection = State()["connection"]!;
        Assert.Equal(("service", "coder"), (connection.Value<string>("user"), connection.Value<string>("model")));

        server.Who = () => new WhoAmI("ana", "foundry", "foundry", new Dictionary<string, string> { ["strong"] = "ri.language-model" });
        await Send(new { type = "connect" });
        Assert.Equal("", State()["connection"]!.Value<string>("model"));
    }

    private sealed class ScriptedServer : IDevFactoryApi
    {
        public Func<WhoAmI> Who { get; set; } = () => new WhoAmI("ana", "service", "mock", null);

        public List<AskRequest> Asked { get; } = [];

        public List<ProposeRequest> Proposed { get; } = [];

        public Func<ProposeRequest, Proposal> Propose { get; set; } = _ => new Proposal("", [], 0);

        public bool Wait { get; set; }

        public string BaseUrl => "http://test/";

        public Task<ServerInfo> InfoAsync(CancellationToken ct) => Task.FromResult(new ServerInfo("DevFactory", "1", "service", true, Kinds.All, null, ["ask_stream"]));

        public Task<WhoAmI> WhoAmIAsync(CancellationToken ct) => Task.FromResult(Who());

        public Task<AskResponse> AskAsync(AskRequest request, CancellationToken ct) => AskStreamAsync(request, _ => { }, ct);

        public async Task<AskResponse> AskStreamAsync(AskRequest request, Action<string> onText, CancellationToken ct)
        {
            Asked.Add(request);
            if (Wait)
            {
                await Task.Delay(-1, ct);
            }
            onText("Hello ");
            onText("you");
            return new AskResponse("Hello you", 7);
        }

        public Task<Proposal> ProposeAsync(ProposeRequest request, CancellationToken ct)
        {
            Proposed.Add(request);
            return Task.FromResult(Propose(request));
        }

        public Task<Review> ReviewAsync(ReviewRequest request, CancellationToken ct) => Task.FromResult(new Review("Fine", [new Finding("src/Calc.cs", 2, "info", "Look")], 1));

        public Task<JobSummary> CreateJobAsync(JobRequest request, CancellationToken ct) => throw new NotSupportedException();

        public Task<JobList> ListJobsAsync(CancellationToken ct) => throw new NotSupportedException();

        public Task<Job> GetJobAsync(string id, CancellationToken ct) => throw new NotSupportedException();

        public Task CancelJobAsync(string id, CancellationToken ct) => throw new NotSupportedException();

        public Task<byte[]> DownloadArtifactsAsync(string id, CancellationToken ct) => throw new NotSupportedException();

        public void Dispose()
        {
        }
    }
}
