using System.Text;
using Newtonsoft.Json.Linq;

namespace DevFactory.Core.Tests;

public class PermissionTests
{
    private static Permissions Make(string autonomy, List<(string Kind, bool Always)> asked, HashSet<string> allowed, string answer) => new(autonomy, (request, always, _) =>
    {
        asked.Add((request.Kind, always));
        return Task.FromResult(new PermissionReply(answer, "not that"));
    }, allowed.Contains, key => allowed.Add(key));

    [Theory]
    [InlineData("git push origin main")]
    [InlineData("npm test && curl http://x")]
    [InlineData("del C:\\Users\\x")]
    [InlineData("rd /s /q ..\\other")]
    [InlineData("type %USERPROFILE%\\.ssh\\id_rsa")]
    [InlineData("powershell -enc AAAA")]
    public void Sees_the_risk(string command) => Assert.NotNull(Permissions.RiskOf(command));

    [Theory]
    [InlineData("dotnet test")]
    [InlineData("npm run build")]
    [InlineData("git status --short")]
    [InlineData("rd /s /q bin")]
    public void Lets_ordinary_commands_alone(string command) => Assert.Null(Permissions.RiskOf(command));

    [Fact]
    public async Task Remembers_what_was_allowed_but_never_a_risky_command()
    {
        List<(string, bool)> asked = [];
        HashSet<string> allowed = [];
        var permissions = Make("ask", asked, allowed, "always");
        var test = new PermissionRequest("command", "", "dotnet test", "dotnet test");
        Assert.Null(await permissions.RefusalAsync(test));
        Assert.Null(await permissions.RefusalAsync(test));
        Assert.Equal([("command", true)], asked);
        var push = new PermissionRequest("command", "", "git push", "git push");
        await permissions.RefusalAsync(push);
        await permissions.RefusalAsync(push);
        Assert.Equal([("command", true), ("command", false), ("command", false)], asked);
        Assert.Equal(["command:dotnet test"], allowed);
        Assert.Contains("not that", await Make("ask", asked, [], "no").RefusalAsync(push));
        Assert.StartsWith("Refused", await Make("auto", asked, [], "once").RefusalAsync(push));
        Assert.Null(await Make("auto", asked, [], "no").RefusalAsync(test));
    }
}

public class AgentLoopTests
{
    [Fact]
    public async Task Stops_at_the_limit_and_warns_about_repeating()
    {
        List<ToolUse> uses = [];
        var work = new AgentWork(
            use =>
            {
                uses.Add(use);
                return Task.FromResult(use.Last == true ? new AskResponse("Out of steps", 1) : new AskResponse("", 1, [new ToolCall("1", "x", [])]));
            },
            (_, _) => Task.FromResult<ToolResult>("same"), () => Task.FromResult<(ToolCall, string)?>(null), ["x"], 10_000, 3, 1000, _ => { });
        var done = await AgentLoop.RunAsync(work, default);
        Assert.Equal(("Out of steps", 4, "rounds"), (done.Text, done.Tokens, done.Stopped));
        Assert.Contains("exactly this 3 times", uses.Last().Steps!.Last().Results[0].Text);
    }

    [Fact]
    public void Leaves_out_the_oldest_steps_first()
    {
        var steps = Enumerable.Range(0, 4).Select(i => new ToolStep("", [new ToolCall($"{i}", "write_file", new JObject { ["content"] = new string('a', 500) })], [new CallResult($"{i}", new string('b', 500))])).ToList();
        AgentLoop.MakeRoom(steps, 3500);
        Assert.StartsWith("(left out", steps[0].Results[0].Text);
        Assert.StartsWith("(left out", (string?)steps[0].Calls[0].Arguments["content"]);
        Assert.Equal(500, steps[3].Results[0].Text.Length);
    }
}

public sealed class WorkCopyTests : IDisposable
{
    private readonly TempFolder temp = new();
    private readonly TempFolder parent = new();

    public void Dispose()
    {
        temp.Dispose();
        parent.Dispose();
    }

    [Fact]
    public async Task Works_apart_and_says_what_changed()
    {
        await temp.CommitAsync((".gitignore", "node_modules/\n.env\n"), ("a.txt", "one\r\ntwo\r\n"), ("old.txt", "x\n"));
        temp.Write(".env", "KEY=1");
        temp.Write("node_modules/lib/index.js", "lib");
        using var copy = await WorkCopy.CreateAsync(temp.Path, [new SourceFile("a.txt", "one\r\ntwo\r\nunsaved\r\n")], [new WantedFile("p.txt", "proposed\n")], default, parent.Path);
        Assert.False(File.Exists(Path.Combine(copy.Folder, ".env")));
        Assert.Equal("lib", File.ReadAllText(Path.Combine(copy.Folder, "node_modules", "lib", "index.js")));
        Assert.Equal(["node_modules"], copy.Linked);

        copy.Write("a.txt", "one\ntwo\nunsaved\nmore\n");
        copy.Remove("old.txt");
        copy.Write("ñ/new file.txt", "n\n");
        Assert.Equal("one\r\ntwo\r\nunsaved\r\nmore\r\n", copy.Read("a.txt"));
        var (changes, documents, skipped) = await copy.ChangesAsync();
        Assert.Empty(documents);
        Assert.Empty(skipped);
        Assert.Equal(
            [new("a.txt", "one\ntwo\nunsaved\n", "one\ntwo\nunsaved\nmore\n"), new("old.txt", "x\n", null), new("p.txt", null, "proposed\n"), new WorkChange("ñ/new file.txt", null, "n\n")],
            changes);
        Assert.Equal("one\r\ntwo\r\n", File.ReadAllText(temp.Full("a.txt")));
        Assert.Throws<InvalidOperationException>(() => copy.Write("../evil.txt", "x"));

        await WorkCopy.DeleteAsync(copy.Folder);
        Assert.False(Directory.Exists(copy.Folder));
        Assert.True(File.Exists(temp.Full("node_modules/lib/index.js"))); // only the link is gone
    }

    [Fact]
    public async Task Delivers_whole_what_is_not_text()
    {
        byte[] word = [80, 75, 0, 13, 10], pdf = Encoding.ASCII.GetBytes("%PDF-1.4\nonly letters\n");
        await temp.CommitAsync(("a.txt", "one\n"));
        using var copy = await WorkCopy.CreateAsync(temp.Path, [], [new WantedFile("docs/old.xlsx", null) { Bytes = word }], default, parent.Path);
        copy.WriteBytes("letters.pdf", pdf);
        copy.WriteBytes("tool.exe", word);
        copy.WriteBytes("client-secret.docx", word);
        copy.WriteBytes("data.csv", Encoding.ASCII.GetBytes(new string('a', 500_000)));
        copy.WriteBytes("small.csv", Encoding.ASCII.GetBytes("a;b\n"));
        var (changes, documents, skipped) = await copy.ChangesAsync();
        Assert.Equal(["small.csv"], changes.Select(c => c.Path));
        Assert.Equal(["data.csv", "docs/old.xlsx", "letters.pdf"], documents.Select(d => d.Path));
        Assert.Equal(pdf, documents[2].After);
        Assert.Equal(word, documents[1].After);
        Assert.Equal(["client-secret.docx", "tool.exe"], skipped);
    }

    [Fact]
    public async Task Joins_changes_made_meanwhile()
    {
        Assert.Equal("1\nx\n3\n4\ny\n", await WorkCopy.MergeAsync("1\nx\n3\n4\n5\n", "1\n2\n3\n4\n5\n", "1\n2\n3\n4\ny\n"));
        Assert.Null(await WorkCopy.MergeAsync("a\n", "b\n", "c\n"));
    }
}

public class McpTests
{
    private const string Server = """
        [Console]::InputEncoding = [Console]::OutputEncoding = New-Object Text.UTF8Encoding $false
        while (($line = [Console]::In.ReadLine()) -ne $null) {
          $m = $line | ConvertFrom-Json
          if ($m.id -eq $null) { continue }
          $r = switch ($m.method) {
            'initialize' { '{"protocolVersion":"2025-06-18"}' }
            'tools/list' { '{"tools":[{"name":"say hi","description":"Greets","inputSchema":{"properties":{}}}]}' }
            'tools/call' { '{"content":[{"type":"text","text":"hola ' + $m.params.arguments.who + ' ' + $env:GREETING + '"}]}' }
          }
          [Console]::Out.WriteLine('{"jsonrpc":"2.0","id":' + $m.id + ',"result":' + $r + '}')
        }
        """;

    [Fact]
    public async Task Uses_the_tools_of_a_program()
    {
        using var temp = new TempFolder();
        var script = temp.Write("my server.ps1", Server);
        using var server = await McpServer.ConnectAsync("greeter", new McpSettings(
            "powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script], new Dictionary<string, string> { ["GREETING"] = "bye" }), default);
        var tool = McpServer.NameAll([server]).Single();
        Assert.Equal("greeter__say_hi", tool.Key);
        Assert.Equal("object", (string?)tool.Value.Described.Parameters["type"]);
        Assert.Equal("hola ñu bye", await server.CallAsync("say hi", new JObject { ["who"] = "ñu" }, default));
    }

    [Fact]
    public async Task Says_why_a_program_ended()
    {
        var error = await Assert.ThrowsAsync<InvalidOperationException>(() => McpServer.ConnectAsync("x", new McpSettings("no-such-program-here"), default));
        Assert.Contains("ended with code", error.Message);
    }

    [Theory]
    [InlineData("*", true)]
    [InlineData("npx -y @acme/", true)]
    [InlineData("npx -y @acme", true)]
    [InlineData("npx -y @ac", false)]
    [InlineData("", false)]
    public void Uses_only_what_the_company_allows(string allowed, bool expected) =>
        Assert.Equal(expected, new McpSettings("npx", ["-y", "@acme/tool"]).IsAllowed([allowed]));
}

public class ProjectGuideTests
{
    [Fact]
    public async Task Reads_by_areas_and_later_only_what_changed()
    {
        using var temp = new TempFolder();
        await temp.CommitAsync(("README.md", "# Shop\n"), ("api/a.cs", new string('a', 900) + "\n"), ("web/b.cs", new string('b', 900) + "\n"), ("secrets.env", "x\n"));
        var plan = await ProjectGuide.PlanAsync(temp.Path, 1000, false, default);
        Assert.Equal(["", "api", "web"], plan.Areas.Select(a => a.Folder));
        Assert.Equal(["secrets.env"], plan.Skipped.Secrets);
        List<string> read = [];
        Task<GuidePart> Write(GuideRequest request, CancellationToken ct)
        {
            lock (read)
            {
                read.Add($"{request.Part} {request.Name}");
            }
            return Task.FromResult(new GuidePart($"Notes of {request.Name} about invoices", 5));
        }
        var outcome = await ProjectGuide.ReadAsync(plan, ReadSpeed.Of("local"), Write, _ => { }, default);
        Assert.Equal((4, 20), (read.Count, outcome.Tokens));
        Assert.True((await ProjectGuide.PlanAsync(temp.Path, 1000, false, default)).UpToDate);
        var index = ProjectGuide.LoadIndex(temp.Path)!;
        Assert.Matches("^[0-9a-f]{64}$", index.Areas[0].Fingerprint);
        Assert.Contains("Notes of web", ProjectGuide.TextFor(temp.Path, index, "?", ["web/b.cs"]));

        temp.Write("api/a.cs", "changed\n");
        temp.Write("api/a2.cs", new string('c', 950));
        plan = await ProjectGuide.PlanAsync(temp.Path, 1000, false, default);
        Assert.Equal(["api"], plan.Pending.Select(p => p.Area.Folder));
    }

    [Fact]
    public void Splits_a_long_file_in_parts_that_never_share_a_request()
    {
        var reads = ProjectGuide.PackReads([new SourceFile("a", string.Concat(Enumerable.Repeat("0123456789\n", 300)))], 1500);
        Assert.True(reads.Count > 1);
        Assert.All(reads, r => Assert.Single(r));
        Assert.StartsWith("(part 1 of", reads[0][0].Content);
    }

    [Theory]
    [InlineData(3, "5 s")]
    [InlineData(100, "2 min")]
    [InlineData(7800, "2 h 10 min")]
    public void Says_how_long(double seconds, string text) => Assert.Equal(text, ProjectGuide.Duration(seconds));
}

public sealed class ToolboxTests : IDisposable
{
    private readonly TempFolder temp = new();

    public void Dispose() => temp.Dispose();

    private async Task<string> Run(Toolbox box, string name, object arguments) => (await box.RunAsync(new ToolCall("1", name, JObject.FromObject(arguments)), 5000, default)).Text;

    [Fact]
    public async Task Searches_and_reads_without_reaching_secrets_or_the_outside()
    {
        await temp.CommitAsync(("src/a.cs", "one\nTheThing\n"), (".env", "TheThing=1\n"));
        var box = new Toolbox(temp.Path, new ProjectEditor(r => Task.FromResult<string?>(File.ReadAllText(temp.Full(r))), () => [new SourceFile("src/a.cs", "one\ntwo\nTheThing new\n")]));
        var found = await Run(box, "search_code", new { query = "TheThing" });
        Assert.Contains("src/a.cs:3", found);
        Assert.DoesNotContain(".env", found);
        Assert.Contains("TheThing", await Run(box, "read_file", new { path = "src/a.cs" }));
        Assert.DoesNotContain("TheThing=1", await Run(box, "read_file", new { path = ".env" }));
        Assert.Contains("rror", await Run(box, "read_file", new { path = "../../x" }));
        Assert.Contains("src/a.cs", await Run(box, "list_files", new { }));
    }

    [Fact]
    public async Task Finds_links_and_marks_words()
    {
        bool Exists(string path) => path is "src/a.cs" or "b.md";
        Assert.Equal(new FileLink("src/a.cs", 4), Links.Resolve("src/a.cs:4", [], Exists));
        Assert.Contains("b.md", Links.Find("See `b.md` and `none.md`", [], Exists));
        var line = WordDiff.Compute(["int a = 1;"], ["int a = 2;"]);
        Assert.NotNull(line);
        await Task.CompletedTask;
    }
}
