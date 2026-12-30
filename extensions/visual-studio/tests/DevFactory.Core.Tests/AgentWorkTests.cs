using System.Net;
using System.Net.Sockets;
using System.Text;
using Newtonsoft.Json.Linq;

namespace DevFactory.Core.Tests;

/// <summary>What helps the agent in long and difficult work: old encodings, applications it starts, tests that prove a fix, several helpers at once, and what it remembers.</summary>
public sealed class AgentWorkTests : IDisposable
{
    private static readonly Encoding Latin1 = Encoding.GetEncoding(28591);
    private readonly TempFolder temp = new();
    private readonly TempFolder parent = new();

    public void Dispose()
    {
        temp.Dispose();
        parent.Dispose();
    }

    private sealed class Bench(WorkCopy copy, AgentTools tools, Toolbox box) : IDisposable
    {
        public WorkCopy Copy => copy;

        public AgentTools Tools => tools;

        public async Task<string> RunAsync(string name, object? arguments = null) => (await box.RunAsync(new ToolCall("1", name, JObject.FromObject(arguments ?? new { })), 8000, default)).Text;

        public void Dispose()
        {
            tools.Dispose();
            copy.Dispose();
        }
    }

    private async Task<Bench> WorkAsync(string? check = null, Func<IReadOnlyList<string>, Task<string?>>? narrow = null)
    {
        var copy = await WorkCopy.CreateAsync(temp.Path, [], [], default, parent.Path);
        var box = new Toolbox(copy.Folder, new ProjectEditor(name => Task.FromResult(copy.Read(name)), () => []));
        var permissions = new Permissions("auto", (_, _, _) => Task.FromResult(new PermissionReply("no")), _ => false, _ => { });
        return new Bench(copy, await AgentTools.CreateAsync(copy, box, permissions, new AgentToolsOptions(check, false, _ => { }, (_, _) => { }, Proves: true, Narrow: narrow)), box);
    }

    [Fact]
    public async Task The_related_tests_run_while_it_works_and_the_whole_check_when_it_finishes()
    {
        await temp.CommitAsync(("a.txt", "1\n"));
        var asked = new List<string>();
        using var work = await WorkAsync("echo everything", changed =>
        {
            asked.AddRange(changed);
            return Task.FromResult<string?>("findstr 2 a.txt");
        });
        work.Copy.Write("a.txt", "3\n");
        Assert.Matches("(?s)^Only the tests of what you changed ran\\..*exit code 1", await work.RunAsync("run_check"));
        work.Copy.Write("a.txt", "2\n");
        Assert.Contains("by themselves when you finish", await work.RunAsync("run_check"));
        Assert.Equal(["a.txt", "a.txt"], asked);
        Assert.True(await work.Tools.NeedsCheckAsync()); // all of them are still to run
        Assert.Contains("everything", await work.RunAsync("run_check")); // asked again with nothing changed
        work.Copy.Write("a.txt", "4\n");
        work.Tools.Finishing = true;
        Assert.Contains("everything", await work.RunAsync("run_check"));
        Assert.False(await work.Tools.NeedsCheckAsync());
    }

    // --- Old encodings ----------------------------------------------------------------------------------------
    [Fact]
    public void Every_byte_of_the_old_encoding_is_kept()
    {
        var every = Enumerable.Repeat((byte)'x', 128).Concat(Enumerable.Range(128, 128).Select(i => (byte)i)).ToArray();
        var read = OldEncoding.Decode(every)!;
        Assert.True(read.Old);
        Assert.Equal(every, OldEncoding.Encode(read.Text, true));
        Assert.Equal("5 €á", OldEncoding.Decode([53, 32, 0x80, 0xe1])!.Text);
        Assert.Null(OldEncoding.Decode(Enumerable.Repeat((byte)0xe9, 50).ToArray())); // a binary file
        Assert.Null(OldEncoding.Decode([65, 0, 66, 0]));
        Assert.Equal(new Decoded("España", false), OldEncoding.Decode(Encoding.UTF8.GetBytes("España")));
        Assert.Equal("ł", Assert.Throws<MissingCharacterException>(() => OldEncoding.Encode("ół", true)).Character); // not "l", the most like it
    }

    [Fact]
    public async Task A_file_in_the_old_encoding_is_read_and_saved_in_it()
    {
        File.WriteAllBytes(temp.Full("old.cs"), Latin1.GetBytes("// Informaci\u00f3n\r\nprecio = 1;\r\n"));
        await temp.CommitAsync(("new.cs", "// año\n"));
        using var work = await WorkAsync();
        Assert.Contains("Información", await work.RunAsync("read_file", new { path = "old.cs" }));
        Assert.Contains("old.cs:1: // Información", await work.RunAsync("search_code", new { query = "informaci" }));
        Assert.Contains("new.cs:1: // año", await work.RunAsync("search_code", new { query = "año" }));
        Assert.StartsWith("Written", await work.RunAsync("edit_file", new { path = "old.cs", old_text = "precio = 1;", new_text = "precio = 2; // 5 € más" }));
        Assert.Equal(Latin1.GetBytes("// Informaci\u00f3n\r\nprecio = 2; // 5 \u0080 m\u00e1s\r\n"), File.ReadAllBytes(work.Copy.Full("old.cs")));
        Assert.Contains("Windows-1252, where \"✓\" does not exist", await work.RunAsync("edit_file", new { path = "old.cs", old_text = "precio = 2;", new_text = "precio = 2; // ✓" }));
        var (changes, _, _) = await work.Copy.ChangesAsync();
        Assert.Equal([new WorkChange("old.cs", "// Información\nprecio = 1;\n", "// Información\nprecio = 2; // 5 € más\n")], changes);
    }

    // --- The copies of a copy ---------------------------------------------------------------------------------
    [Fact]
    public async Task A_test_proves_a_fix_only_if_it_fails_without_it_and_passes_with_it()
    {
        await temp.CommitAsync(("sum.txt", "a - b\n"));
        using var work = await WorkAsync();
        Task<string> Prove() => work.RunAsync("prove_fix", new { tests = new[] { "test.cmd" }, command = ".\\test.cmd" });
        await work.RunAsync("write_file", new { path = "test.cmd", content = "@findstr /c:\"a \" sum.txt\n" });
        await work.RunAsync("write_file", new { path = "sum.txt", content = "a + b\n" });
        Assert.StartsWith("NOT PROVEN: the test also passes without", await Prove());
        Assert.False(work.Tools.Proof!.Proven);

        await work.RunAsync("write_file", new { path = "test.cmd", content = "@findstr /c:\"a + b\" sum.txt || (echo BUG& exit /b 1)\n" });
        Assert.True(await work.Tools.NeedsProofAsync());
        var proof = await Prove();
        Assert.StartsWith("The test fails without your fix and passes with it", proof);
        Assert.Contains("--- Without your changes ---\nIt failed (exit code 1).\nBUG", proof);
        Assert.Contains("--- With your changes ---\nIt worked (exit code 0).\na + b", proof);
        Assert.True(work.Tools.Proof!.Proven);
        Assert.False(await work.Tools.NeedsProofAsync());

        await work.RunAsync("write_file", new { path = "sum.txt", content = "0\n" });
        Assert.True(await work.Tools.NeedsProofAsync());
        Assert.StartsWith("NOT PROVEN: the test still fails", await work.Tools.ProveAgainAsync(8000, default));
        Assert.StartsWith("Error", await work.RunAsync("prove_fix", new { tests = new[] { "../x.cmd" }, command = ".\\test.cmd" }));
    }

    [Fact]
    public async Task Several_helpers_change_different_parts_and_all_of_it_is_put_together()
    {
        var lines = string.Concat(Enumerable.Range(0, 20).Select(i => $"line {i}\n"));
        await temp.CommitAsync((".gitignore", "node_modules/\n"), ("a.txt", "a\n"), ("shared.txt", lines), ("gone.txt", "x\n"), ("same.txt", "one\n"));
        temp.Write("node_modules/lib/index.js", "lib");
        using var work = await WorkAsync();
        var copy = work.Copy;
        copy.Write("mine.txt", "what the agent did before\n");
        var parts = SharedWork.PartsOf(JObject.Parse("{ parts: [{ title: 'First', task: '1', simple: true }, { title: 'Second', task: '2' }, { title: 'Broken', task: '3' }] }"));
        Assert.Equal([true, false, false], parts.Select(p => p.Simple));
        var report = await SharedWork.ShareAsync(copy, parts, (part, own) =>
        {
            Assert.Equal("what the agent did before\n", own.Read("mine.txt"));
            Assert.True(File.Exists(Path.Combine(own.Folder, "node_modules", "lib", "index.js")));
            switch (part.Title)
            {
                case "First":
                    own.Write("a.txt", "changed\n");
                    own.Write("shared.txt", lines.Replace("line 1\n", "FIRST\n"));
                    own.Write("same.txt", "first\n");
                    own.Remove("gone.txt");
                    break;
                case "Second":
                    own.Write("shared.txt", lines.Replace("line 18\n", "SECOND\n"));
                    own.Write("new/b.txt", "b\n");
                    own.Write("same.txt", "second\n");
                    break;
                default:
                    own.Write("half.txt", "half\n");
                    throw new InvalidOperationException("no more tokens");
            }
            return Task.FromResult($"{part.Title} is done");
        }, default);
        Assert.Equal("changed\n", copy.Read("a.txt"));
        Assert.Equal(lines.Replace("line 1\n", "FIRST\n").Replace("line 18\n", "SECOND\n"), copy.Read("shared.txt"));
        Assert.Equal("b\n", copy.Read("new/b.txt"));
        Assert.Equal("half\n", copy.Read("half.txt"));
        Assert.Null(copy.Read("gone.txt"));
        Assert.Equal("first\n", copy.Read("same.txt")); // the second does not step on the first
        Assert.Contains("lines: same.txt", report);
        Assert.Contains("## Broken\n\nIt stopped: no more tokens", report);
        Assert.Equal("lib", File.ReadAllText(temp.Full("node_modules/lib/index.js"))); // only the links are gone
        Assert.Throws<ToolException>(() => SharedWork.PartsOf(JObject.Parse("{ parts: [{ title: 'Only one', task: 'x' }] }")));
    }

    // --- Applications -----------------------------------------------------------------------------------------
    private const string Server = """
        $listener = New-Object Net.HttpListener
        $listener.Prefixes.Add("http://localhost:$($args[0])/")
        $listener.Start()
        [Console]::WriteLine("ready")
        while ($true) {
            $context = $listener.GetContext()
            $body = (New-Object IO.StreamReader $context.Request.InputStream).ReadToEnd()
            [Console]::WriteLine("asked for " + $context.Request.RawUrl)
            if ($context.Request.RawUrl -eq "/no") { $context.Response.StatusCode = 404 }
            $bytes = [Text.Encoding]::UTF8.GetBytes($context.Request.HttpMethod + "|" + $body + "|" + $context.Request.ContentType)
            $context.Response.OutputStream.Write($bytes, 0, $bytes.Length)
            $context.Response.Close()
        }
        """;

    /// <summary>Below those that Windows gives to anybody (from 49152): another test cannot take it meanwhile.</summary>
    private static int FreePort()
    {
        var used = System.Net.NetworkInformation.IPGlobalProperties.GetIPGlobalProperties().GetActiveTcpListeners().Select(l => l.Port).ToList();
        var random = new Random(Guid.NewGuid().GetHashCode());
        return Enumerable.Repeat(0, 100).Select(_ => random.Next(20_000, 45_000)).First(p => !used.Contains(p));
    }

    [Fact]
    public async Task The_agent_starts_an_application_calls_it_reads_what_it_writes_and_stops_it()
    {
        await temp.CommitAsync(("server.ps1", Server));
        using var work = await WorkAsync();
        var port = FreePort();
        var command = $"powershell -NoProfile -ExecutionPolicy Bypass -File server.ps1 {port}";
        var url = $"http://localhost:{port}/";
        const string OnlyMine = "only the applications you have started";
        Assert.Contains(OnlyMine, await work.RunAsync("call_app", new { url }));
        Assert.StartsWith($"app1 listens on port {port}", await work.RunAsync("start_app", new { command, reason = "try", port }));
        var answer = await work.RunAsync("call_app", new { url = $"{url}a?b=1", method = "post", body = new { x = 1 } });
        Assert.StartsWith("200 OK", answer);
        Assert.EndsWith("POST|{\"x\":1}|application/json", answer);
        Assert.StartsWith("404 Not Found", await work.RunAsync("call_app", new { url = $"{url}no" }));
        var output = await work.RunAsync("app_output");
        Assert.StartsWith("app1 is running", output);
        Assert.Contains("asked for /a?b=1", output);
        Assert.Contains("already in use", await work.RunAsync("start_app", new { command, reason = "again", port }));
        foreach (var other in new[] { "http://example.com/", $"http://localhost:{port + 1}/", $"http://example.com:{port}/", "file:///c:/x.txt" })
        {
            Assert.Contains(OnlyMine, await work.RunAsync("call_app", new { url = other }));
        }
        Assert.Contains("stopped", await work.RunAsync("stop_app", new { id = "app1" }));
        Assert.Contains(OnlyMine, await work.RunAsync("call_app", new { url }));
        Assert.Contains("Refused", await work.RunAsync("start_app", new { command = "git push", reason = "x" }));
        var broken = await work.RunAsync("start_app", new { command = "echo broken& exit 3", reason = "x", port });
        Assert.StartsWith("It ended by itself (exit code 3)", broken);
        Assert.Contains("broken", broken);
    }

    [Fact]
    public async Task An_application_that_never_listens_is_stopped_and_one_without_a_port_just_runs()
    {
        using var apps = new Apps(TimeSpan.FromSeconds(1.2), TimeSpan.FromSeconds(0.5));
        var none = new Dictionary<string, string>();
        const string Waits = "echo hello& ping -n 60 127.0.0.1 >nul";
        var stopped = await apps.StartAsync(Waits, FreePort(), temp.Path, none, default);
        Assert.StartsWith("It did not listen", stopped);
        Assert.Contains("hello", stopped);
        Assert.StartsWith("app2 is running", await apps.StartAsync(Waits, null, temp.Path, none, default));
        Assert.StartsWith("app2 is stopped", await apps.StopAsync(null));
        Assert.Contains("there is no app9", (await Assert.ThrowsAsync<ToolException>(() => apps.OutputAsync("app9"))).Message);
    }

    // --- What it remembers ------------------------------------------------------------------------------------
    private static AgentWork Work(Queue<AskResponse> replies, List<ToolUse> sent, Func<IReadOnlyList<ToolStep>, WorkSummary?, Task>? onStep = null) => new(
        use =>
        {
            sent.Add(use);
            return Task.FromResult(replies.Count > 0 ? replies.Dequeue() : new AskResponse("Done", 10));
        },
        (call, _) => Task.FromResult<ToolResult>($"did {call.Name} ".PadRight(300, '.')), () => Task.FromResult<(ToolCall, string)?>(null), ["x"], 1000, 20, 10_000, _ => { },
        OnStep: onStep);

    private static Queue<AskResponse> Calls(string names) => new(names.Select(n => new AskResponse("", 10, [new ToolCall($"{n}", $"{n}", [])])));

    [Fact]
    public async Task The_first_steps_become_a_summary_when_they_no_longer_fit_and_none_is_lost()
    {
        List<ToolUse> sent = [];
        List<IReadOnlyList<ToolStep>> summed = [];
        (IReadOnlyList<ToolStep> Steps, WorkSummary? Memory) saved = ([], null);
        var spent = 0;
        var work = Work(Calls("abcdefg"), sent, (steps, memory) =>
        {
            saved = (steps, memory);
            return Task.CompletedTask;
        }) with
        {
            Summarize = steps =>
            {
                summed.Add(steps);
                return Task.FromResult(new Summary($"summary {summed.Count}", 5));
            },
            OnTokens = more => spent += more,
        };
        var done = await AgentLoop.RunAsync(work, default);
        Assert.True(summed.Count >= 2);
        Assert.Equal(["a", "b", "c"], summed[0].Select(s => s.Calls[0].Name));
        Assert.StartsWith("did a", summed[0][0].Results[0].Text);
        Assert.Equal("summary 1", summed[1][0].Results[0].Text); // the second one starts from the first
        var last = sent.Last().Steps!;
        Assert.Equal("summary_of_your_work", last[0].Calls[0].Name);
        Assert.StartsWith("did g", last.Last().Results[0].Text);
        Assert.Equal(7, saved.Steps.Count); // all of them are kept, to go back to any
        Assert.Equal(spent, done.Tokens);

        var run = new SavedRun("r", "", "", [], null, null, null, saved.Steps, [], [], true, Memory: new WorkSummary("s", 3),
            Back: new Checkpoints { Points = [new("", 2, [], []), new("", 4, [], [])] });
        Assert.Null(Checkpoints.RunAt(run, 0)!.Memory);
        Assert.Equal(3, Checkpoints.RunAt(run, 1)!.Memory!.Covers);
    }

    [Fact]
    public async Task Without_a_summary_the_oldest_steps_are_cut_down()
    {
        List<ToolUse> sent = [];
        var asked = 0;
        var work = Work(Calls("abcdef"), sent) with
        {
            Summarize = _ =>
            {
                asked++;
                throw new InvalidOperationException("no luck");
            },
        };
        Assert.Equal("Done", (await AgentLoop.RunAsync(work, default)).Text);
        Assert.Equal(1, asked);
        Assert.StartsWith("(left out", sent.Last().Steps![0].Results[0].Text);

        // A summary that is already there is not cut down with them.
        sent.Clear();
        await AgentLoop.RunAsync(Work(Calls("def"), sent) with { Steps = [new("", [new("a", "a", [])], [new("a", "x")])], Memory = new WorkSummary(new string('m', 300), 1) }, default);
        Assert.Equal(300, sent.Last().Steps![0].Results[0].Text.Length);
        Assert.StartsWith("(left out", sent.Last().Steps![1].Results[0].Text);
    }

    [Fact]
    public async Task What_the_developer_says_is_heard_before_the_next_step_and_also_at_the_end()
    {
        List<ToolUse> sent = [];
        Queue<string?> said = new([null, "Use tabs", null, "And one more thing"]);
        var work = Work(Calls("ab"), sent) with { News = () => said.Count > 0 ? said.Dequeue() : null };
        Assert.Equal("Done", (await AgentLoop.RunAsync(work, default)).Text);
        Assert.Equal(4, sent.Count);
        var heard = sent[1].Steps!.Last();
        Assert.Equal(("developer_says", "Use tabs"), (heard.Calls[0].Name, heard.Results[0].Text));
        Assert.Equal(("Done", "And one more thing"), (sent[3].Steps!.Last().Text, sent[3].Steps!.Last().Results[0].Text)); // it was finishing
    }

    [Fact]
    public void Each_model_does_what_suits_it()
    {
        Assert.Equal(["strong", "fast", "strong", "fast", "fast"], new[] { Part.Plan, Part.Work, Part.Review, Part.Search, Part.Simple }.Select(p => ModelParts.For(p, "fast")));
        Assert.Equal("strong", ModelParts.For(Part.Work, "strong"));
    }

    [Fact]
    public async Task The_developer_is_asked_for_one_thing_at_a_time()
    {
        int now = 0, most = 0;
        var permissions = new Permissions("ask", async (_, _, _) =>
        {
            most = Math.Max(most, Interlocked.Increment(ref now));
            await Task.Delay(30);
            Interlocked.Decrement(ref now);
            return new PermissionReply("once");
        }, _ => false, _ => { });
        await Task.WhenAll(Enumerable.Range(0, 3).Select(i => permissions.RefusalAsync(new PermissionRequest("command", "", $"x{i}"))));
        Assert.Equal(1, most);
    }
}
