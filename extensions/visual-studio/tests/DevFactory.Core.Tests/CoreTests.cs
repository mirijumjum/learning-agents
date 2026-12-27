using System.IO.Compression;
using System.Net;
using System.Text;
using System.Text.RegularExpressions;
using Newtonsoft.Json;

namespace DevFactory.Core.Tests;

public class DemoTests
{
    private const string Calc = "namespace Demo;\n\npublic static class Calc\n{\n    public static int Add(int a, int b) => a - b;\n}\n";
    private readonly DemoClient demo = new(1, 20);

    [Fact]
    public async Task Streams_the_answer_it_gives_at_once()
    {
        var pieces = new List<string>();
        var streamed = await demo.AskStreamAsync(new AskRequest("q", []), pieces.Add, default);
        Assert.True(pieces.Count > 3);
        Assert.Equal(streamed.Answer, string.Concat(pieces));
        Assert.Equal(streamed.Answer, (await demo.AskAsync(new AskRequest("other", []), default)).Answer);
        Assert.StartsWith("Update 1 files".Replace("1 files", "a.cs"), (await demo.AskAsync(new AskRequest(Git.CommitPrompt, [new SourceFile(Git.DiffFile, "diff --git a/a.cs b/a.cs\n+x\n")]), default)).Answer);
    }

    [Fact]
    public async Task Proposes_a_comment_above_the_selection_and_refines_it()
    {
        var conversation = new ProposalConversation("fix", [new SourceFile("src/Calc.cs", Calc)], new Selection("src/Calc.cs", "a - b", 5, 5));
        conversation.Accept("Make Add add", await demo.ProposeAsync(conversation.Request("Make Add add"), default));
        var lines = conversation.Changes.Single().Change.Content.Split('\n');
        Assert.Equal("    // Patogramer demo: example proposal, no model was used (Make Add add)", lines[4]);
        Assert.Equal((1, 0), conversation.Changes[0].Counts);
        conversation.Accept("Use checked", await demo.ProposeAsync(conversation.Request("Use checked"), default));
        Assert.Equal((1, 0), conversation.Changes.Single().Counts);
        Assert.Contains("(Use checked)", conversation.Changes[0].Change.Content);
    }

    [Fact]
    public void Uses_the_comments_of_each_language()
    {
        Assert.Matches(@"^#!/usr/bin/env python\n# Patogramer demo: .*\(the tests for this code would go here\)\nprint", DemoClient.AddComment("app.py", "#!/usr/bin/env python\nprint(1)\n", "", "tests"));
        Assert.Matches(@"^<\?xml.*\n<!-- Patogramer demo: .* -->\n<Window", DemoClient.AddComment("Main.xaml", "<?xml version=\"1.0\"?>\n<Window/>\n", "x", "edit"));
        Assert.Matches(@"^/\* Patogramer demo: .*\(\* / evil\) \*/\n", DemoClient.AddComment("site.css", "a{}\n", "*/ evil", "edit"));
        Assert.Null(DemoClient.AddComment("data.json", "{}", "x", "edit"));
        Assert.Equal(("#", ""), DemoClient.CommentSyntax("Makefile"));
        Assert.Equal(("//", ""), DemoClient.CommentSyntax("Thing.unknown"));
    }

    [Fact]
    public void Finds_the_first_changed_line() =>
        Assert.Equal(("f.cs", 12), DemoClient.FirstChangedLine("diff --git a/f.cs b/f.cs\n--- a/f.cs\n+++ b/f.cs\n@@ -10,3 +10,4 @@\n a\n b\n+c\n d\n"));

    [Fact]
    public async Task Simulates_a_task_with_its_zip()
    {
        var id = (await demo.CreateJobAsync(new JobRequest("Add a calculator", null), default)).Id;
        Assert.Equal("running", (await demo.GetJobAsync(id, default)).Status);
        await Task.Delay(150);
        var done = await demo.GetJobAsync(id, default);
        Assert.Equal(("done", 5), (done.Status, done.Progress!.Count));
        using var zip = new ZipArchive(new MemoryStream(await demo.DownloadArtifactsAsync(id, default)));
        using var reader = new StreamReader(zip.GetEntry("README.txt")!.Open());
        Assert.Contains("Task: Add a calculator", reader.ReadToEnd());
    }
}

public class HistoryTests
{
    [Fact]
    public void Survives_a_reload_and_keeps_every_kind_of_message()
    {
        string? stored = null;
        var history = new ChatHistory(null, s => stored = s);
        history.Add(Entry.User("ask", "What does Add do?", ["src/Calc.cs"]));
        history.Add(new Entry { Role = "assistant", Kind = "proposal", Summary = "Adds", Files = Entry.Changes([new FileChange("a.cs", "modify", 3, 1)]) });
        history.Add(new Entry { Role = "assistant", Kind = "review", Summary = "r", Findings = [new Finding("a.cs", 2, "info", "m")] });
        var again = new ChatHistory(stored, _ => { });
        Assert.Equal("What does Add do?", again.Current.Title);
        Assert.Equal(["src/Calc.cs"], again.All[0].FileNames);
        Assert.Equal(new FileChange("a.cs", "modify", 3, 1), again.All[1].FileChanges.Single());
        Assert.Equal(2, again.All[2].Findings!.Single().Line);
        Assert.Empty(new ChatHistory("{ damaged", _ => { }).All);
    }

    [Fact]
    public void Keeps_the_newest_messages()
    {
        var history = new ChatHistory(null, _ => { }, maxEntries: 3);
        for (var i = 0; i < 5; i++)
        {
            history.Add(Entry.Note($"n{i}"));
        }
        Assert.Equal(["n2", "n3", "n4"], history.All.Select(e => e.Text));
    }

    [Fact]
    public void Has_several_conversations()
    {
        var history = new ChatHistory(null, _ => { });
        var first = history.Current.Id;
        Assert.Equal(first, history.NewThread().Id);
        history.Add(Entry.User("fix", "Fix the parser"));
        var second = history.NewThread().Id;
        history.Add(Entry.User("ask", "Explain the cache"));
        history.SwitchTo(first);
        history.Rename(first, "  Parser  ");
        Assert.Equal("Parser", history.Current.Title);
        var deleted = history.Remove(first)!;
        Assert.Equal(second, history.Current.Id);
        history.Restore(deleted);
        Assert.Equal(("Parser", 2), (history.Current.Title, history.List.Count));
        history.Remove(first);
        history.Remove(second);
        Assert.Empty(history.All);
        Assert.Single(history.List);
    }

    [Fact]
    public void Searches_without_case_or_accents()
    {
        var history = new ChatHistory(null, _ => { });
        history.Add(Entry.User("ask", "¿Qué hace la Función de caché?"));
        history.NewThread();
        history.Add(new Entry { Role = "assistant", Kind = "check", Command = "npm test", ExitCode = 1, Output = "TypeError in parser.ts" });
        Assert.Single(history.Search("funcion CACHE"));
        Assert.Contains("TypeError", history.Search("parser typeerror").Single().Snippet);
        Assert.Empty(history.Search("   "));
    }

    [Fact]
    public void Exports_markdown()
    {
        var history = new ChatHistory(null, _ => { });
        history.Add(Entry.User("edit", "Add logging", ["src/app.ts"]));
        history.Add(new Entry { Role = "assistant", Kind = "proposal", Summary = "Adds a logger.", Files = Entry.Changes([new FileChange("src/app.ts", "modify", 3, 1)]) });
        history.Add(new Entry { Role = "assistant", Kind = "check", Command = "npm test", ExitCode = 0, Output = "ok" });
        var markdown = ChatHistory.ToMarkdown(history.Current);
        Assert.StartsWith("# Add logging\n", markdown);
        Assert.Matches(@"## You · \d{4}-\d\d-\d\d \d\d:\d\d\n\nAdd logging", markdown);
        Assert.Contains("- `src/app.ts` (modify, +3 −1)", markdown);
        Assert.Contains("`npm test` → 0\n\n```\nok\n```", markdown);
    }
}

public class CheckAndContextTests
{
    [Theory]
    [InlineData("npm test", "package.json", "{\"scripts\":{\"test\":\"node --test\"}}")]
    [InlineData("npm run build", "package.json", "{\"scripts\":{\"test\":\"echo no test specified\",\"build\":\"tsc\"}}")]
    [InlineData("dotnet build", "App.csproj", "")]
    [InlineData("python -m pytest -q", "pyproject.toml", "")]
    [InlineData("cargo test", "Cargo.toml", "")]
    [InlineData(null, "notes.txt", "")]
    public void Finds_the_check_of_the_project(string? expected, string file, string content)
    {
        using var temp = new TempFolder();
        temp.Write(file, content);
        Assert.Equal(expected, Check.Detect(temp.Path));
    }

    [Fact]
    public async Task Runs_the_command_and_keeps_its_output()
    {
        using var temp = new TempFolder();
        var result = await Check.RunAsync("echo out& echo err 1>&2& exit 3", temp.Path, default);
        Assert.Equal(3, result.ExitCode);
        Assert.Contains("out", result.Output);
        Assert.Contains("err", result.Output);
        using var stop = new CancellationTokenSource(300);
        var watch = System.Diagnostics.Stopwatch.StartNew();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => Check.RunAsync("ping -n 20 127.0.0.1", temp.Path, stop.Token));
        Assert.True(watch.Elapsed < TimeSpan.FromSeconds(10));
    }

    [Fact]
    public void Strips_terminal_codes_and_cuts_at_a_line()
    {
        Assert.Equal("ok\r\n", Check.StripAnsi("\u001b]633;A\u0007\u001b[1;32mok\u001b[0m\r\n"));
        var cut = Check.Tail(string.Join("\n", Enumerable.Range(0, 100).Select(i => $"line {i}")), 50);
        Assert.StartsWith("…\nline ", cut);
        Assert.EndsWith("line 99", cut);
    }

    [Fact]
    public void Follows_relative_imports()
    {
        var files = new HashSet<string> { "src/util.ts", "src/lib/index.ts", "src/view.tsx", "pkg/models.py", "pkg/__init__.py", "pkg/sub/helpers.py" };
        Assert.Equal(["src/util.ts", "src/lib/index.ts", "src/view.tsx"], ContextText.ImportedFiles("src/main.ts",
            "import { a } from './util.js';\nimport * as lib from \"./lib\";\nconst v = require('./view');\nimport x from 'react';", files.Contains));
        Assert.Equal(["pkg/models.py", "pkg/sub/helpers.py"], ContextText.ImportedFiles("pkg/api.py", "from .models import User\nfrom .sub import helpers\nimport os\n", files.Contains));
        Assert.Equal(["total", "computeTotal", "items"], ContextText.Identifiers("const total = computeTotal(items); return total + computeTotal(other);", 3));
    }

    [Fact]
    public void Cleans_the_models_commit_message()
    {
        Assert.Equal("Fix the parser", Git.CleanAnswer("```text\nFix the parser\n\nCo-Authored-By: Bot <b@x>\n```"));
        Assert.Equal("Add logging", Git.CleanAnswer("\"Add logging\""));
        Assert.Equal("Add logging\n\n- one", Git.CleanAnswer("Add logging\n\n- one"));
    }
}

public class WireTests
{
    private static ServerClient Client(string body, HttpStatusCode status = HttpStatusCode.OK, List<string>? sent = null) =>
        new("http://localhost:1", (_, _) => Task.FromResult<string?>("t"), new FakeHttp((_, text) =>
        {
            sent?.Add(text);
            return FakeHttp.Json(body, status);
        }));

    [Fact]
    public async Task Speaks_the_servers_snake_case()
    {
        var info = await Client("""{"name":"DevFactory","version":"1","mode":"palantir","auth":"company","enabled":true,"kinds":["edit"],"features":["ask_stream"],"mcp_allowed":["npx "],"tool_chars":9,"sign_in":{"issuer":"u","authorize_url":"a","token_url":"t","client_id":"c","scopes":"s","redirect_uri":"r"}}""").InfoAsync(default);
        Assert.Equal(new SignInInfo("u", "a", "t", "c", "s", "r"), info.SignIn);
        Assert.Equal(("palantir", true, false, 9), (info.Mode, info.Can("ask_stream"), info.Can("agent"), info.ToolChars));
        Assert.Equal(["npx "], info.McpAllowed!);
        var sent = new List<string>();
        await Client("""{"answer":"x","tokens":3}""", sent: sent).AskAsync(new AskRequest("q", [new SourceFile("a", "b")], new Selection("a", "b", 1, 2)), default);
        Assert.Equal("""{"question":"q","files":[{"path":"a","content":"b"}],"selection":{"path":"a","text":"b","start_line":1,"end_line":2}}""", sent.Single());
    }

    [Fact]
    public async Task Streams_and_reports_errors_in_the_middle()
    {
        var pieces = new List<string>();
        var answer = await Client("{\"delta\":\"Hola, \"}\n{\"delta\":\"¿qué tal?\"}\n{\"done\":true,\"tokens\":12}\n").AskStreamAsync(new AskRequest("q", []), pieces.Add, default);
        Assert.Equal(new AskResponse("Hola, ¿qué tal?", 12), answer);
        Assert.Equal(["Hola, ", "¿qué tal?"], pieces);
        var error = await Assert.ThrowsAsync<ApiException>(() => Client("{\"error\":\"Sign in again\",\"status\":401,\"auth\":\"sign_in\"}\n").AskStreamAsync(new AskRequest("q", []), _ => { }, default));
        Assert.True(error.NeedsSignIn);
        error = await Assert.ThrowsAsync<ApiException>(() => Client("{\"delta\":\"Ho\"}\n").AskStreamAsync(new AskRequest("q", []), _ => { }, default));
        Assert.Contains("cut off", error.Message);
    }

    [Fact]
    public async Task Says_when_the_address_is_not_a_devfactory_server()
    {
        var error = await Assert.ThrowsAsync<ApiException>(() => Client("<html>hello</html>").InfoAsync(default));
        Assert.Contains("not a DevFactory server", error.Message);
    }
}

[Collection("language")]
public class LanguageTests
{
    private static readonly string Extensions = FindExtensions();

    private static string FindExtensions()
    {
        var dir = new DirectoryInfo(AppDomain.CurrentDomain.BaseDirectory);
        while (!Directory.Exists(Path.Combine(dir!.FullName, "extensions", "vscode")))
        {
            dir = dir.Parent;
        }
        return Path.Combine(dir.FullName, "extensions");
    }

    private static string Placeholders(string text) => string.Join(",", Regex.Matches(text, @"\{\d+\}").Cast<System.Text.RegularExpressions.Match>().Select(m => m.Value).OrderBy(x => x));

    [Fact]
    public void Every_message_has_a_spanish_translation()
    {
        var keys = new HashSet<string>();
        foreach (var file in Directory.EnumerateFiles(Path.Combine(Extensions, "visual-studio", "src"), "*.cs", SearchOption.AllDirectories).Where(f => !f.Contains(@"\obj\")))
        {
            foreach (System.Text.RegularExpressions.Match match in Regex.Matches(File.ReadAllText(file, Encoding.UTF8), "\\bT(?:Name|Text|Section)?\\(\\s*\"((?:[^\"\\\\]|\\\\.)*)\""))
            {
                keys.Add(JsonConvert.DeserializeObject<string>($"\"{match.Groups[1].Value}\"")!);
            }
        }
        var all = I18n.Load("bundle.es.json", "visual-studio.es.json");
        Assert.Equal([], keys.Where(k => !all.ContainsKey(k)).ToArray());
        var shared = I18n.Load("bundle.es.json");
        foreach (var pair in I18n.Load("visual-studio.es.json"))
        {
            Assert.True(keys.Contains(pair.Key), $"unused: {pair.Key}");
            Assert.False(shared.ContainsKey(pair.Key), $"twice: {pair.Key}");
            Assert.Equal(Placeholders(pair.Key), Placeholders(pair.Value));
        }
    }

    [Fact]
    public void Follows_visual_studio_or_the_setting()
    {
        Assert.Equal("es", I18n.Pick("auto", "es-ES"));
        Assert.Equal("en", I18n.Pick("auto", "de-DE"));
        Assert.Equal("en", I18n.Pick("en", "es-ES"));
    }

    [Fact]
    public void Settings_are_cleaned_and_kept()
    {
        using var temp = new TempFolder();
        var path = Path.Combine(temp.Path, "x", "settings.json");
        var settings = ClientSettings.Load(path);
        settings.ProposalMode = "nonsense";
        settings.DemoMode = true;
        settings.Languages = "en, es";
        settings.Save();
        var again = ClientSettings.Load(path);
        Assert.Equal(("review", true), (again.ProposalMode, again.DemoMode));
        Assert.Equal(["en", "es"], again.LanguageList());
    }
}
