using System.Globalization;
using System.IO.Compression;
using System.Text;
using System.Text.RegularExpressions;
using Newtonsoft.Json.Linq;

namespace DevFactory.Core;

/// <summary>
/// Stands in for the DevFactory server, with no server, model or network: to try the extension.
/// The chat always gives the same answer; proposals add a comment to the open file.
/// </summary>
public sealed class DemoClient(int delayMs = 600, int stepMs = 1500) : IDevFactoryApi
{
    /// <summary>Marks the comment the demo adds, so a refinement replaces it instead of adding another.</summary>
    public const string Marker = "Patogramer demo";

    private static readonly (string Start, string End, string Extensions)[] Comments =
    [
        ("//", "", "cs csx js mjs cjs jsx ts tsx java c h cc cpp cxx hpp hh go rs swift kt kts scala dart php fs fsx groovy gradle scss less proto jsonc"),
        ("#", "", "py pyw rb sh bash zsh ps1 psm1 psd1 yml yaml toml r pl pm conf cfg ini properties tf hcl cmake dockerfile makefile gitignore env editorconfig"),
        ("--", "", "sql lua hs"),
        ("'", "", "vb vbs bas"),
        ("REM", "", "bat cmd"),
        ("%", "", "tex m erl"),
        (";", "", "asm clj lisp"),
        ("<!--", "-->", "html htm xml xaml csproj vbproj fsproj vcxproj props targets config resx svg md vue slnx vsixmanifest"),
        ("@*", "*@", "razor cshtml"),
        ("/*", "*/", "css"),
    ];

    private readonly Dictionary<string, DemoJob> jobs = [];

    /// <summary>The tokens a month of each person; "" is everybody's.</summary>
    private readonly Dictionary<string, long> limits = new(StringComparer.OrdinalIgnoreCase) { [""] = 2_000_000, ["ana@example.com"] = 5_000_000 };

    /// <summary>Invented ones, and those given since Visual Studio opened.</summary>
    private readonly Dictionary<string, KindRatings> ratings =
        new KindRatings[] { new("agent", 14, 5), new("fix", 9, 4), new("ask", 31, 2) }.ToDictionary(r => r.Kind);

    /// <summary>Rules and commands: they last until Visual Studio closes.</summary>
    private readonly List<TeamItem> items =
    [
        Item("rule", "tests", T("Every change comes with its tests.")),
        Item("command", "new-endpoint", T("Add an endpoint for {input}, with its validation, its tests and its documentation, like those there are."), "agent"),
    ];

    private static TeamItem Item(string kind, string name, string text, string mode = "", string project = "") =>
        new(kind, name, text, project, mode, T("demo"), Stamp(DateTime.UtcNow), Editable: true);

    public string BaseUrl => "demo://devfactory/";

    public Task<ServerInfo> InfoAsync(CancellationToken ct) =>
        Task.FromResult(new ServerInfo(
            "DevFactory", "demo", "demo", "demo", true, Kinds.All, Features: ["ask_stream", "project_guide", "tools", "agent", "agent_plan", "usage", "limits", "summary", "team", "complete", "next_edit", "model_choice", "feedback", "status"], McpAllowed: ["*"]));

    public Task<WhoAmI> WhoAmIAsync(CancellationToken ct) => Task.FromResult(new WhoAmI(T("demo"), "demo", "demo", null, Manager: true));

    public async Task<AskResponse> AskAsync(AskRequest request, CancellationToken ct)
    {
        await Task.Delay(delayMs, ct);
        string? File(string path) => request.Files.FirstOrDefault(f => f.Path == path)?.Content;
        if (File(Git.DiffFile) is { } diff)
        {
            if (request.Question == Git.CommitPrompt)
            {
                return new AskResponse(Git.DemoCommitMessage(diff), 0);
            }
            if (request.Question == Git.PullRequestPrompt)
            {
                return new AskResponse(Git.DemoPullRequest(diff, File(Git.CommitsFile) ?? ""), 0);
            }
        }
        return new AskResponse(T("**Demo mode.** This answer is always the same: Patogramer is not connected to a server, so no model has read your code.\n\nWhat you can try:\n\n- **Edit**, **Tests**, **Fix**, **Refactor** and **Document** propose a comment in the open file (above the selection, if there is one). It appears in the file as a green line, with Keep and Discard above it; or write another message to refine it.\n- **Review changes** gives an example finding on your first uncommitted change.\n- **Full task** shows simulated progress and gives you a small zip.\n\nTo use the real agents, turn off demo mode and connect to your DevFactory server."), 0);
    }

    /// <summary>The same answer as AskAsync, a few words at a time, as a model would write it.</summary>
    public async Task<AskResponse> AskStreamAsync(AskRequest request, Action<string> onText, CancellationToken ct)
    {
        if (request.Tools?.Contains("search_code") == true && request.Steps is not { Count: > 0 })
        {
            // A real search, of the longest word, to show what the model can do by itself.
            await Task.Delay(delayMs / 2, ct);
            var words = Regex.Matches(ContextText.Without(request.Question), @"[\p{L}\p{N}_]+").Cast<Match>().Select(m => m.Value).ToList();
            var query = words.OrderByDescending(w => w.Length).FirstOrDefault() ?? "TODO";
            return new AskResponse("", 0, [new ToolCall("demo-1", "search_code", new JObject { ["query"] = query })]);
        }
        var response = await AskAsync(request, ct);
        foreach (Match piece in Regex.Matches(response.Answer, @"\S+\s*|\s+"))
        {
            if (stepMs > 100)
            {
                await Task.Delay(12, ct);
            }
            onText(piece.Value);
        }
        return response;
    }

    /// <summary>A small task: a plan, a change and a command, all of them real, to see how the agent works and asks.</summary>
    public async Task<AskResponse> AgentStreamAsync(AgentRequest request, Action<string> onText, CancellationToken ct)
    {
        await Task.Delay(delayMs, ct);
        static bool Planned(ToolStep step) => step.Calls.Any(c => c.Name == "propose_plan");
        var earlier = request.Steps ?? [];
        var done = earlier.Count(step => !Planned(step));
        string[] steps = [T("Look at the project"), T("Change a file"), T("Try it")];
        var approved = earlier.LastOrDefault() is { } last && Planned(last) && last.Results.Any(r => r.Text.StartsWith("The developer approves", StringComparison.Ordinal));
        if (request.Tools?.Contains("propose_plan") == true && done == 0 && request.Last != true && !approved)
        {
            var notes = earlier.Count > 0
                ? T("Another example plan: the demo always makes the same one.")
                : T("An example plan: change, add or delete steps, and then let it start.");
            return new AskResponse("", 0, [new ToolCall($"demo-plan-{earlier.Count}", "propose_plan", new JObject { ["steps"] = new JArray(steps), ["notes"] = notes })]);
        }
        (string, JObject) Plan(int doing) => ("update_plan", new JObject
        {
            ["steps"] = new JArray(steps.Select((text, i) => new JObject { ["text"] = text, ["status"] = i < doing ? "done" : i == doing ? "doing" : "pending" })),
        });
        var file = request.Files.FirstOrDefault(f => CommentSyntax(f.Path) is not null);
        var path = file?.Path ?? "patogramer-demo.md";
        var content = file is null
            ? $"# {Marker}\n\n{T("example proposal, no model was used")}\n"
            : AddComment(path, file.Content, ContextText.Without(request.Question), "edit");
        var page = request.Tools?.Contains("read_page") == true
            ? Regex.Match(ContextText.Without(request.Question), @"https?://[^\s<>"")]+").Value.TrimEnd('.', ',', ';', ':')
            : "";
        (string Name, JObject Arguments)[][] script =
        [
            .. page.Length > 0 ? new[] { new[] { ("read_page", new JObject { ["url"] = page, ["reason"] = T("The task links to it") }) } } : [],
            [Plan(0), ("list_files", new JObject())],
            [Plan(1), ("write_file", new JObject { ["path"] = path, ["content"] = content })],
            [Plan(2), ("run_command", new JObject { ["command"] = "git status --short", ["reason"] = T("To see what changed") })],
            [Plan(3)],
        ];
        if (request.Last != true && done < script.Length)
        {
            return new AskResponse("", 0, script[done].Select((c, i) => new ToolCall($"demo-{done}-{i}", c.Name, c.Arguments)).ToList());
        }
        var answer = T("**Demo mode**: no model was used. I made a plan, wrote an example comment in `{0}` and ran a command, all in a separate copy of your project. With a real model, this is where it works until your task is done.", path);
        onText(answer);
        return new AskResponse(answer, 0);
    }

    public async Task<Summary> SummarizeAsync(SummaryRequest request, CancellationToken ct)
    {
        await Task.Delay(delayMs, ct);
        return new Summary($"{T("**Demo mode**: no model was used.")} ({request.Steps.Count})", 0);
    }

    /// <summary>What the notes look like, with the names of the files and nothing else.</summary>
    public async Task<GuidePart> WriteGuideAsync(GuideRequest request, CancellationToken ct)
    {
        await Task.Delay(delayMs / 2, ct);
        var files = string.Join("\n", request.Files.Select(f => $"- `{f.Path}`"));
        return new GuidePart($"{T("**Demo mode**: no model read these files. The real notes explain what each one does and how they work together.")}\n\n## Files\n\n{files}", 0);
    }

    public async Task<Proposal> ProposeAsync(ProposeRequest request, CancellationToken ct)
    {
        await Task.Delay(delayMs, ct);
        var selected = request.Selection is null ? null : request.Files.FirstOrDefault(f => f.Path == request.Selection.Path);
        var file = selected ?? request.Files.FirstOrDefault() ?? throw new InvalidOperationException(T("Open a file first."));
        var conflicted = request.Files.Where(f => Conflicts.In(f.Content).Count > 0).ToList();
        if (conflicted.Count > 0)
        {
            return new Proposal(
                T("**Demo mode**: no model was used. I kept both sides of each conflict, one after the other: a model would join them."),
                conflicted.Select(f => new Change(f.Path, "modify", Conflicts.KeepBoth(f.Content), "")).ToList(), 0);
        }
        var content = AddComment(file.Path, file.Content, ContextText.Without(request.Instruction), request.Kind, selected is null ? null : request.Selection!.StartLine);
        return content is null
            ? new Proposal(T("Demo mode: {0} has no comment syntax (JSON), so there is nothing to propose. Try a code file.", file.Path), [], 0)
            : new Proposal(
                T("**Demo mode**: no model was used. I added a comment to `{0}`: it is the green line in the file. Keep it or discard it there, or from here.", file.Path),
                [new Change(file.Path, "modify", content, "")], 0);
    }

    public async Task<Review> ReviewAsync(ReviewRequest request, CancellationToken ct)
    {
        await Task.Delay(delayMs, ct);
        var where = FirstChangedLine(request.Diff);
        return new Review(
            T("**Demo review**: always the same. No model read your changes."),
            where is { } at ? [new Finding(at.Path, at.Line, "info", T("Example finding: click it to go to this line."))] : [], 0);
    }

    /// <summary>A comment that says where it comes from, at the end of the line.</summary>
    public async Task<Completion> CompleteAsync(CompleteRequest request, CancellationToken ct)
    {
        await Task.Delay(delayMs / 4, ct);
        if (request.Before.Trim().Length == 0 || CommentSyntax(request.Path) is not { } syntax)
        {
            return new Completion("", 0);
        }
        var space = char.IsWhiteSpace(request.Before[request.Before.Length - 1]) ? "" : " ";
        return new Completion($"{space}{syntax.Start} {Marker}{(syntax.End.Length > 0 ? $" {syntax.End}" : "")}", 0);
    }

    /// <summary>If the latest edit changed one word for another, the next line that still has the old one.</summary>
    public async Task<NextEdit> NextEditAsync(NextEditRequest request, CancellationToken ct)
    {
        await Task.Delay(delayMs / 4, ct);
        static List<string> Words(string code) => Regex.Matches(code, @"[\p{L}\p{N}_]+").Cast<Match>().Select(m => m.Value).ToList();
        var last = request.Edits.LastOrDefault();
        List<string> before = Words(last?.Before ?? ""), after = Words(last?.After ?? "");
        var changed = before.Count == after.Count ? before.Zip(after, (was, now) => (Was: was, Now: now)).Where(w => w.Was != w.Now).Distinct().ToList() : [];
        if (changed.Count == 1)
        {
            var (was, now) = changed[0];
            var lines = request.Text.Split('\n');
            var places = Enumerable.Range(0, lines.Length).Where(i => Words(lines[i]).Contains(was)).ToList();
            if (places.Count > 0)
            {
                var at = places.Any(i => i >= request.Line) ? places.First(i => i >= request.Line) : places[0];
                return new NextEdit(at, [lines[at]], [Regex.Replace(lines[at], $@"(?<!\w){Regex.Escape(was)}(?!\w)", now.Replace("$", "$$"))], 0);
            }
        }
        return new NextEdit(0, null, null, 0);
    }

    public Task SetLimitAsync(string? user, long? tokens, CancellationToken ct)
    {
        if (tokens is { } most)
        {
            limits[user ?? ""] = most;
        }
        else
        {
            limits.Remove(user ?? "");
        }
        return Task.CompletedTask;
    }

    public Task RateAsync(Rating rating, CancellationToken ct)
    {
        static int Change(bool? now, bool? before, bool value) => (now == value ? 1 : 0) - (before == value ? 1 : 0);
        var count = ratings.TryGetValue(rating.Kind, out var known) ? known : new KindRatings(rating.Kind, 0, 0);
        ratings[rating.Kind] = count with { Good = count.Good + Change(rating.Good, rating.Before, true), Bad = count.Bad + Change(rating.Good, rating.Before, false) };
        return Task.CompletedTask;
    }

    /// <summary>Invented people and numbers, to see what the page looks like.</summary>
    public Task<UsageReport> UsageAsync(string from, string to, bool everybody, CancellationToken ct)
    {
        var first = DateTime.ParseExact(from, "yyyy-MM-dd", CultureInfo.InvariantCulture);
        var count = Math.Min(800, (DateTime.ParseExact(to, "yyyy-MM-dd", CultureInfo.InvariantCulture) - first).Days + 1);
        var days = Enumerable.Range(0, Math.Max(0, count)).Select(i => first.AddDays(i).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture)).ToList();
        (string User, int Most, string[] Kinds)[] people =
        [
            ("ana@example.com", 9000, ["agent", "ask", "tests"]),
            ("luis@example.com", 5000, ["ask", "review", "edit"]),
            ("marta@example.com", 2000, ["fix", "ask", "commit"]),
        ];
        double[] shares = [0.6, 0.3, 0.1];
        var users = people.Select((person, p) =>
        {
            var each = days.Select((day, i) => new DayUsage(day, ((i * 7) + (p * 3)) % 5 * person.Most)).ToList();
            var tokens = each.Sum(d => d.Tokens);
            var kinds = person.Kinds.Select((kind, i) => new KindUsage(kind, (int)Math.Round(tokens * shares[i] / 4000), (long)Math.Round(tokens * shares[i]))).ToList();
            return new PersonUsage(person.User, days.LastOrDefault() ?? "", kinds.Sum(k => k.Messages), tokens, kinds, each);
        }).ToList();
        if (!everybody)
        {
            var own = users[0];
            var most = limits.TryGetValue(own.User, out var mine) || limits.TryGetValue("", out mine) ? mine : 0;
            return Task.FromResult(new UsageReport(from, to, own.Messages, own.Tokens, own.Kinds, own.Days, Allowance: most > 0 ? new Allowance(most, own.Tokens) : null));
        }
        return Task.FromResult(new UsageReport(
            from, to, users.Sum(u => u.Messages), users.Sum(u => u.Tokens),
            users.SelectMany(u => u.Kinds).GroupBy(k => k.Kind).Select(g => new KindUsage(g.Key, g.Sum(k => k.Messages), g.Sum(k => k.Tokens))).OrderByDescending(k => k.Tokens).ToList(),
            days.Select((day, i) => new DayUsage(day, users.Sum(u => u.Days[i].Tokens))).ToList(),
            users,
            Limit: limits.TryGetValue("", out var everybodys) ? everybodys : null,
            Limits: limits.Where(l => l.Key.Length > 0).Select(l => new PersonLimit(l.Key, l.Value, users.FirstOrDefault(u => string.Equals(u.User, l.Key, StringComparison.OrdinalIgnoreCase))?.Tokens ?? 0)).ToList(),
            Ratings: ratings.Values.Where(r => r.Good + r.Bad > 0).OrderByDescending(r => r.Bad).ToList()));
    }

    public async Task<WeekSummary> WeekSummaryAsync(string to, CancellationToken ct)
    {
        var week = await UsageAsync(Usage.AddDays(to, -6), to, true, ct);
        var people = week.Users!.Count;
        return new WeekSummary(
            week.From, week.To, week.Messages, week.Tokens, people, week.Kinds, new WeekTotals((int)(week.Messages * 0.8), (long)(week.Tokens * 0.8), people - 1),
            week.Ratings!, [new PersonLimit("luis@example.com", 2_000_000, 1_840_000)]);
    }

    public Task<ServerStatus> StatusAsync(CancellationToken ct)
    {
        var now = DateTime.UtcNow;
        var hours = Enumerable.Range(0, 24).Select(i =>
        {
            var hour = now.Date.AddHours(now.Hour - 23 + i);
            var work = hour.ToLocalTime().Hour is >= 8 and < 19;
            return new HourStatus(hour.ToString("o", CultureInfo.InvariantCulture), work ? 20 + (hour.Hour * 7 % 25) : hour.Hour % 3, hour.ToLocalTime().Hour == 11 ? 6 : 0);
        }).ToList();
        return Task.FromResult(new ServerStatus(
            now.AddDays(-3).ToString("o", CultureInfo.InvariantCulture), 2, 0, 0,
            [new KindStatus("agent", 640, 9, 14.2, 0.4), new KindStatus("ask", 310, 3, 6.1, 0.1), new KindStatus("edit", 95, 2, 21, 0.2)], [new ModelStatus("demo", 1045, 14, 11.8, 3)], hours));
    }

    public Task<TeamItems> TeamAsync(CancellationToken ct) => Task.FromResult(new TeamItems(items.ToList()));

    public Task SaveTeamItemAsync(TeamItem item, bool isNew, CancellationToken ct)
    {
        var at = items.FindIndex(i => i.Kind == item.Kind && i.Name == item.Name);
        if (isNew && at >= 0)
        {
            throw new InvalidOperationException(T("There is already one with that name: {0}.", item.Name));
        }
        if (at >= 0)
        {
            items.RemoveAt(at);
        }
        items.Add(Item(item.Kind, item.Name, item.Text, item.Mode, item.Project));
        return Task.CompletedTask;
    }

    public Task DeleteTeamItemAsync(string kind, string name, CancellationToken ct)
    {
        items.RemoveAll(i => i.Kind == kind && i.Name == name);
        return Task.CompletedTask;
    }

    public Task<JobSummary> CreateJobAsync(JobRequest request, CancellationToken ct)
    {
        var id = $"demo-{jobs.Count + 1}";
        jobs[id] = new DemoJob(request.Prompt, DateTime.UtcNow);
        return Task.FromResult(new JobSummary(id, "queued"));
    }

    public async Task<JobList> ListJobsAsync(CancellationToken ct)
    {
        var all = await Task.WhenAll(jobs.Keys.Reverse().Select(id => GetJobAsync(id, ct)));
        return new JobList(all.Select(j => new JobSummary(j.Id, j.Status, j.Created, j.Finished, j.Prompt)).ToList());
    }

    public Task<Job> GetJobAsync(string id, CancellationToken ct)
    {
        if (!jobs.TryGetValue(id, out var job))
        {
            throw new InvalidOperationException(T("There is no task {0}.", id));
        }
        string[] steps = [T("Planning the work"), T("Writing the code"), T("Writing the tests"), T("Running the tests"), T("Writing the documentation")];
        var elapsed = (DateTime.UtcNow - job.Created).TotalMilliseconds;
        var reached = Math.Min(steps.Length, (int)(elapsed / stepMs) + 1);
        var done = !job.Cancelled && elapsed >= steps.Length * stepMs;
        return Task.FromResult(new Job(
            id, job.Cancelled ? "cancelled" : done ? "done" : "running", Stamp(job.Created), null,
            done || job.Cancelled ? Stamp(DateTime.UtcNow) : null, job.Prompt,
            steps.Take(reached).Select((step, i) => $"{Stamp(job.Created.AddMilliseconds(i * stepMs))} {step}").ToList(),
            null, done ? new JObject { ["status"] = "passed" } : null));
    }

    public Task CancelJobAsync(string id, CancellationToken ct)
    {
        if (jobs.TryGetValue(id, out var job))
        {
            job.Cancelled = true;
        }
        return Task.CompletedTask;
    }

    public Task<byte[]> DownloadArtifactsAsync(string id, CancellationToken ct)
    {
        using var bytes = new MemoryStream();
        using (var zip = new ZipArchive(bytes, ZipArchiveMode.Create, leaveOpen: true))
        {
            using var writer = new StreamWriter(zip.CreateEntry("README.txt").Open(), new UTF8Encoding(false));
            writer.Write(T("Patogramer demo mode\n\nThis is an example result: no code was generated.\nTask: {0}\n", jobs.TryGetValue(id, out var job) ? job.Prompt : id));
        }
        return Task.FromResult(bytes.ToArray());
    }

    public void Dispose()
    {
    }

    /// <summary>How to write a comment in this file, or null if the format has none (JSON).</summary>
    public static (string Start, string End)? CommentSyntax(string path)
    {
        var name = path.ToLowerInvariant().Split('/').Last();
        var extension = name.Substring(name.LastIndexOf('.') + 1);
        if (extension == "json")
        {
            return null;
        }
        var known = Comments.FirstOrDefault(c => c.Extensions.Split(' ').Contains(extension));
        return known.Start is null ? ("//", "") : (known.Start, known.End); // unknown: the most common style
    }

    /// <summary>
    /// The file with one demo comment: above the selected lines, or at the top (after a shebang or an XML
    /// declaration). An earlier demo comment is removed first, so refinements replace it.
    /// </summary>
    public static string? AddComment(string path, string content, string instruction, string kind, int? selectionLine = null)
    {
        if (CommentSyntax(path) is not { } syntax)
        {
            return null;
        }
        var lines = Workspace.Normalize(content).Split('\n');
        var target = selectionLine is >= 1 ? Math.Min(selectionLine.Value - 1, lines.Length) : 0;
        var above = lines.Take(target).Count(l => l.Contains(Marker));
        var kept = lines.Where(l => !l.Contains(Marker)).ToList();
        target -= above;
        if (selectionLine is null && kept.Count > 0 && (kept[0].StartsWith("#!", StringComparison.Ordinal) || kept[0].StartsWith("<?xml", StringComparison.Ordinal)))
        {
            target = 1;
        }
        var indent = target < kept.Count ? Regex.Match(kept[target], @"^\s*").Value : "";
        var what = Regex.Replace(instruction, @"\s+", " ").Trim();
        what = what.Length == 0 ? KindText(kind) : what.Length > 120 ? what.Substring(0, 120) : what;
        var text = $"{Marker}: {T("example proposal, no model was used")} ({what})".Replace("*/", "* /").Replace("-->", "- ->");
        kept.Insert(target, $"{indent}{syntax.Start} {text}{(syntax.End.Length > 0 ? $" {syntax.End}" : "")}");
        return string.Join("\n", kept);
    }

    /// <summary>The file and first new line in a unified diff, for the demo finding.</summary>
    public static (string Path, int Line)? FirstChangedLine(string diff)
    {
        string? path = null;
        var line = 0;
        foreach (var text in Workspace.Normalize(diff).Split('\n'))
        {
            var hunk = Regex.Match(text, @"^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@");
            if (text.StartsWith("+++ ", StringComparison.Ordinal))
            {
                var target = text.Substring(4).Trim();
                path = target.StartsWith("b/", StringComparison.Ordinal) ? target.Substring(2) : null;
            }
            else if (hunk.Success)
            {
                line = int.Parse(hunk.Groups[1].Value);
            }
            else if (path is not null && text.StartsWith("+", StringComparison.Ordinal))
            {
                return (path, Math.Max(1, line));
            }
            else if (text.StartsWith(" ", StringComparison.Ordinal))
            {
                line++;
            }
        }
        return null;
    }

    private static string KindText(string kind) => kind switch
    {
        "tests" => T("the tests for this code would go here"),
        "fix" => T("the fix would go here"),
        "refactor" => T("the refactoring would go here"),
        "document" => T("the documentation would go here"),
        _ => T("example change"),
    };

    private static string Stamp(DateTime time) => $"{time:yyyy-MM-dd'T'HH:mm:ss}+00:00"; // the server's format

    private sealed class DemoJob(string prompt, DateTime created)
    {
        public string Prompt { get; } = prompt;

        public DateTime Created { get; } = created;

        public bool Cancelled { get; set; }
    }
}
