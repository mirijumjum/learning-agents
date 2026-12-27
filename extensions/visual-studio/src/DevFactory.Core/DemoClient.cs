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
    public const string Marker = "DevFactory demo";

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

    public string BaseUrl => "demo://devfactory/";

    public Task<ServerInfo> InfoAsync(CancellationToken ct) =>
        Task.FromResult(new ServerInfo("DevFactory", "demo", "demo", true, Kinds.All, null, ["ask_stream"]));

    public Task<WhoAmI> WhoAmIAsync(CancellationToken ct) => Task.FromResult(new WhoAmI(T("demo"), "demo", "demo", null));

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
        return new AskResponse(T("**Demo mode.** This answer is always the same: DevFactory is not connected to a server or to Palantir Foundry, so no model has read your code.\n\nWhat you can try:\n\n- **Edit**, **Tests**, **Fix**, **Refactor** and **Document** propose a comment in the open file (above the selection, if there is one). It appears in the file as a green line, with Keep and Discard above it; or write another message to refine it.\n- **Review changes** gives an example finding on your first uncommitted change.\n- **Full task** shows simulated progress and gives you a small zip.\n\nTo use the real agents, turn off demo mode and connect to your DevFactory server."), 0);
    }

    /// <summary>The same answer as AskAsync, a few words at a time, as a model would write it.</summary>
    public async Task<AskResponse> AskStreamAsync(AskRequest request, Action<string> onText, CancellationToken ct)
    {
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

    public async Task<Proposal> ProposeAsync(ProposeRequest request, CancellationToken ct)
    {
        await Task.Delay(delayMs, ct);
        var selected = request.Selection is null ? null : request.Files.FirstOrDefault(f => f.Path == request.Selection.Path);
        var file = selected ?? request.Files.FirstOrDefault() ?? throw new InvalidOperationException(T("Open a file first."));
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
            writer.Write(T("DevFactory demo mode\n\nThis is an example result: no code was generated.\nTask: {0}\n", jobs.TryGetValue(id, out var job) ? job.Prompt : id));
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
