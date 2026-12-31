using System.Net;
using System.Net.Sockets;
using Newtonsoft.Json.Linq;

namespace DevFactory.Core.Tests;

/// <summary>Regular expressions, what a file has, some tests, the tables of a database and a page in a real browser.</summary>
public sealed class NewToolsTests : IDisposable
{
    private readonly TempFolder temp = new();
    private readonly TempFolder parent = new();

    public void Dispose()
    {
        temp.Dispose();
        parent.Dispose();
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task It_searches_a_regular_expression_in_some_files_and_with_the_lines_around(bool git)
    {
        await temp.CommitAsync(("src/A.cs", "class A\n{\n    void Pay1() {}\n}\n"), ("src/ui/B.cs", "// pay2()\n"), ("c.txt", "pay3\n"));
        IReadOnlyList<SourceFile> unsaved = [];
        IReadOnlyList<OutlineItem> known = [];
        var box = new Toolbox(temp.Path, new ProjectEditor(
            name => Task.FromResult<string?>(unsaved.FirstOrDefault(f => f.Path == name)?.Content ?? File.ReadAllText(temp.Full(name))), () => unsaved, (_, _, _) => Task.FromResult(known)), git);
        async Task<string> Run(string name, object arguments) => (await box.RunAsync(new ToolCall("1", name, JObject.FromObject(arguments)), 5000, default)).Text;
        Assert.Equal("2 matches:\nsrc/A.cs:3:     void Pay1() {}\nsrc/ui/B.cs:1: // pay2()", await Run("search_code", new { query = @"pay(?:\d)\(", regex = true }));
        Assert.Equal("1 matches:\nsrc/A.cs:3:     void Pay1() {}", await Run("search_code", new { query = "pay", files = "src/*.cs" }));
        Assert.Equal("1 matches:\nsrc/A.cs:\n2- {\n3:     void Pay1() {}\n4- }", await Run("search_code", new { query = "pay1", context = 1 }));
        unsaved = [new SourceFile("src/ui/B.cs", "// other\n// pay44\n")];
        Assert.Equal("1 matches:\nsrc/ui/B.cs:2: // pay44", await Run("search_code", new { query = @"pay[\d]{2}", regex = true }));
        Assert.StartsWith("Nothing contains", await Run("search_code", new { query = @"pay2\(", regex = true }));
        Assert.StartsWith("Error: git grep", await Run("search_code", new { query = "(", regex = true }));
        Assert.StartsWith("Error: \"files\" cannot", await Run("search_code", new { query = "a", files = "{" }));
        Assert.Equal("src/A.cs, 5 lines:\n1: class A", await Run("file_outline", new { path = "src/a.cs" }));
        known = [new OutlineItem("class", "A", 1, 4, 0), new OutlineItem("method", "Pay1()", 3, 3, 1)];
        Assert.Equal("src/A.cs, 5 lines:\n1-4: class A\n  3: method Pay1()", await Run("file_outline", new { path = "src/A.cs" }));
    }

    [Fact]
    public async Task The_ide_says_who_calls_and_who_implements()
    {
        await temp.CommitAsync(("A.cs", "class A\n{\n    void Pay() {}\n}\n"));
        var ide = new FakeIde(temp.Path);
        ide.Places.Add(new CodePlace(temp.Full("A.cs"), 3));
        using var previews = new InlinePreviews(ide);
        var tools = ProjectTools.Create(ide, previews, temp.Path, 5000, [], _ => { }, "echo CREATE TABLE a (id int);");
        async Task<string> Run(string name, object arguments) => (await tools.RunAsync(new ToolCall("1", name, JObject.FromObject(arguments)), 5000, default)).Text;
        var place = new { path = "A.cs", line = 2, name = "Pay" };
        Assert.Equal("A.cs:3: void Pay() {}", await Run("find_implementations", place));
        Assert.Equal("A.cs:3: (in Caller) void Pay() {}", await Run("find_calls", place));
        Assert.Equal("A.cs:3: void Pay() {}", await Run("find_calls", new { path = "A.cs", line = 3, name = "Pay", direction = "callees" }));
        Assert.StartsWith("Error: None is not in", await Run("find_calls", new { path = "A.cs", line = 3, name = "None" }));
        Assert.Equal("CREATE TABLE a (id int);", await Run("database_schema", new { }));
        Assert.DoesNotContain("database_schema", ProjectTools.Create(ide, previews, temp.Path, 5000, [], _ => { }).Names);
    }

    [Fact]
    public async Task The_command_of_the_schema_may_fail_or_take_too_long()
    {
        var failed = await Assert.ThrowsAsync<ToolException>(() => DatabaseSchema.ReadAsync("echo password=x& exit 3", temp.Path, default));
        Assert.Contains("exit code 3", failed.Message);
        Assert.DoesNotContain("password", failed.Message);
        var slow = await Assert.ThrowsAsync<ToolException>(() => DatabaseSchema.ReadAsync("ping -n 60 127.0.0.1 >nul", temp.Path, default, TimeSpan.FromSeconds(1)));
        Assert.Contains("did not end", slow.Message);
    }

    [Fact]
    public async Task Only_some_tests_run_and_they_do_not_stand_for_the_check()
    {
        await temp.CommitAsync(("a_test.go", "1\n"));
        using var copy = await WorkCopy.CreateAsync(temp.Path, [], [], default, parent.Path);
        var box = new Toolbox(copy.Folder, new ProjectEditor(name => Task.FromResult(copy.Read(name)), () => []));
        var asked = new List<PermissionRequest>();
        var permissions = new Permissions("ask", (request, _, _) =>
        {
            asked.Add(request);
            return Task.FromResult(new PermissionReply("once"));
        }, _ => false, _ => { });
        using var tools = await AgentTools.CreateAsync(copy, box, permissions, new AgentToolsOptions(
            "the check", true, _ => { }, (_, _) => { }, Only: (files, name) => name == "unknown" ? null : $"echo --- FAIL: {name}{string.Join("", files)}& exit 1"));
        async Task<string> Run(object arguments) => (await box.RunAsync(new ToolCall("1", "run_tests", JObject.FromObject(arguments)), 5000, default)).Text;
        Assert.Contains("It failed (exit code 1).\nTests that fail:\n- TestAdda_test.go\nOutput:", await Run(new { files = new[] { "A_test.go" }, name = "TestAdd" }));
        Assert.Equal("the check", asked.Single().Key);
        Assert.Contains("not known how", await Run(new { name = "unknown" }));
        Assert.Contains("is needed", await Run(new { }));
        Assert.True(await tools.NeedsCheckAsync());
    }

    [Fact]
    public async Task Only_the_latest_screenshot_goes_to_the_model()
    {
        var seen = new List<string?[]>();
        var asked = new Queue<string[]>([["a"], ["b", "c"], []]);
        await AgentLoop.RunAsync(new AgentWork(
            use =>
            {
                seen.Add(use.Steps!.SelectMany(s => s.Results.Select(r => r.Image)).ToArray());
                return Task.FromResult(new AskResponse("", 1, asked.Dequeue().Select(id => new ToolCall(id, "look_at_page", new JObject { ["url"] = id })).ToList()));
            },
            (call, _) => Task.FromResult(new ToolResult(call.Id, Image: call.Id == "c" ? null : $"image of {call.Id}")),
            () => Task.FromResult<(ToolCall, string)?>(null), [], 10_000, 5, 100, _ => { }), default);
        Assert.Equal([[], ["image of a"], [null, "image of b", null]], seen);
    }

    [Fact]
    public async Task A_page_is_seen_in_a_real_browser()
    {
        if (Browser.Find() is null)
        {
            return; // there is none in this computer
        }
        using var site = new Site();
        bool Mine(string url) => url.StartsWith(site.Url, StringComparison.Ordinal);
        var look = await Browser.LookAsync(new Look($"{site.Url}/", true, true, Mine), 5000, default);
        Assert.Contains("(200)\nTitle: Shop\nIts screenshot", look.Text);
        Assert.Contains("- error: oh ", look.Text);
        Assert.Contains("- error: ReferenceError: boom is not defined", look.Text);
        Assert.Matches(@"- request: 404 .*missing\.png", look.Text);
        Assert.Contains("Text:\nready", look.Text);
        Assert.Equal([0xff, 0xd8], Convert.FromBase64String(look.Image!).Take(2));
        var away = await Browser.LookAsync(new Look($"{site.Url}/away", false, true, Mine), 5000, default);
        Assert.StartsWith("The page went to another place, http://127.0.0.1:", away.Text);
        Assert.Null(away.Image);
        using var stop = new CancellationTokenSource(TimeSpan.FromMilliseconds(500));
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => Browser.LookAsync(new Look($"{site.Url}/", false, false, Mine), 5000, stop.Token));
    }

    private sealed class Site : IDisposable
    {
        private readonly TcpListener listener = new(IPAddress.Loopback, 0);
        private readonly int port;

        public Site()
        {
            listener.Start();
            port = ((IPEndPoint)listener.LocalEndpoint).Port;
            _ = ServeAsync();
        }

        public string Url => $"http://localhost:{port}";

        private async Task ServeAsync()
        {
            try
            {
                while (true)
                {
                    _ = AnswerAsync(await listener.AcceptTcpClientAsync());
                }
            }
            catch (Exception ex) when (ex is ObjectDisposedException or SocketException)
            {
                // it has ended
            }
        }

        private async Task AnswerAsync(TcpClient client)
        {
            using (client)
            {
                try
                {
                    var stream = client.GetStream();
                    var asked = (await new StreamReader(stream).ReadLineAsync())?.Split(' ')[1];
                    var page = asked switch
                    {
                        "/" => "<title>Shop</title><body><p id=a>wait</p><img src=/missing.png><script>setTimeout(() => { document.getElementById('a').textContent = 'ready'; console.error('oh', {a: 1}); alert('x'); boom(); }, 200)</script>",
                        "/away" => $"<script>location.href = 'http://127.0.0.1:{port}/'</script>",
                        _ => null,
                    };
                    var writer = new StreamWriter(stream);
                    await writer.WriteAsync($"HTTP/1.1 {(page is null ? "404 Not Found" : "200 OK")}\r\nContent-Type: text/html\r\nContent-Length: {page?.Length ?? 0}\r\nConnection: close\r\n\r\n{page}");
                    await writer.FlushAsync();
                }
                catch (IOException)
                {
                    // the browser has gone
                }
            }
        }

        public void Dispose() => listener.Stop();
    }
}
