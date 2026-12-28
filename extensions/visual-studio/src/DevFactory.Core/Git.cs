using System.Collections.Concurrent;
using System.ComponentModel;
using System.Text;
using System.Text.RegularExpressions;

namespace DevFactory.Core;

/// <summary>What is read from Git: uncommitted changes, and what a commit or a pull request has.</summary>
public static class Git
{
    public const string DiffFile = "git.diff";
    public const string CommitsFile = "commits.txt";

    /// <summary>Sent to the model in English, whatever the panel's language.</summary>
    public const string CommitPrompt =
        "Write the git commit message for the changes in git.diff. Format: a summary line in the imperative mood, at most 72 " +
        "characters, no period at the end; then a blank line and, only if it helps, a short body (plain sentences or '- ' bullets, " +
        "lines up to 72 characters) saying what changed and why. Write in the language of the repository's existing text " +
        "(English if unsure). Do not mention AI, assistants or tools that wrote it, and add no trailers such as Co-Authored-By. " +
        "Answer with the message only, without quotes or code fences.";

    public const string PullRequestPrompt =
        "Write the pull request description for the changes in git.diff (commits.txt lists the commits). Markdown: a first line " +
        "'# <title>' (at most 72 characters), then '## Summary' with 1-3 sentences, '## Changes' with bullets grouped by area, and " +
        "'## How to test' with concrete steps. Write in the language of the repository's existing text (English if unsure). " +
        "Do not invent anything that is not in the diff. Do not mention AI, assistants or tools that wrote it. Answer with the " +
        "description only.";

    public static Task<string> RunAsync(string root, CancellationToken ct, params string[] arguments) => RunAsync(root, ct, 0, arguments);

    /// <param name="fine">The highest exit code that is not a failure.</param>
    public static Task<string> RunAsync(string root, CancellationToken ct, int fine, params string[] arguments) => RunAsync(root, ct, fine, null, arguments);

    /// <summary>What Git answers, as it is: the content of files that may not be in UTF-8.</summary>
    public static async Task<byte[]> BytesAsync(string root, CancellationToken ct, int fine, params string[] arguments)
    {
        using var raw = new MemoryStream();
        await RunAsync(root, ct, fine, raw, arguments);
        return raw.ToArray();
    }

    private static async Task<string> RunAsync(string root, CancellationToken ct, int fine, Stream? raw, string[] arguments)
    {
        ProcessResult result;
        try
        {
            result = await Processes.RunAsync("git", string.Join(" ", new[] { "-c", "core.quotepath=off" }.Concat(arguments).Select(Processes.Quote)), root, ct, raw: raw);
        }
        catch (Win32Exception)
        {
            throw new InvalidOperationException(T("Git is not installed or not on the PATH."));
        }
        return result.ExitCode >= 0 && result.ExitCode <= fine ? result.Output : throw new InvalidOperationException($"git {arguments[0]}: {result.Error.Trim()}");
    }

    /// <summary>The same as text, whatever its encoding, or null if Git says no.</summary>
    public static async Task<string?> TryTextAsync(string root, CancellationToken ct, params string[] arguments)
    {
        try
        {
            return OldEncoding.ToText(await BytesAsync(root, ct, 0, arguments)).Text;
        }
        catch (InvalidOperationException)
        {
            return null;
        }
    }

    private static async Task<string?> TryAsync(string root, CancellationToken ct, params string[] arguments)
    {
        try
        {
            return await RunAsync(root, ct, arguments);
        }
        catch (InvalidOperationException)
        {
            return null;
        }
    }

    /// <summary>The uncommitted changes (staged and not), plus new files not ignored by Git, as one unified diff. Without the project guide: it is not code to review.</summary>
    public static async Task<string> DiffAsync(string root, CancellationToken ct, int maxChars = Workspace.MaxContextChars)
    {
        var diff = new StringBuilder(await RunAsync(root, ct, "diff", "HEAD", "--no-color", "--no-ext-diff", "--find-renames", "--", ".", $":(exclude){Workspace.GuideFolder}"));
        var untracked = await RunAsync(root, ct, "ls-files", "--others", "--exclude-standard", "-z");
        foreach (var relative in untracked.Split(['\0'], StringSplitOptions.RemoveEmptyEntries))
        {
            var full = Path.Combine(root, relative);
            if (diff.Length < maxChars && !relative.StartsWith(Workspace.GuideFolder + "/", StringComparison.Ordinal) && !Workspace.MayHoldSecrets(relative) && Workspace.IsText(full))
            {
                diff.Append(NewFileDiff(relative, OldEncoding.ReadFile(full) ?? ""));
            }
        }
        return diff.Length <= maxChars
            ? diff.ToString()
            : throw new InvalidOperationException(T("The changes are too large to review at once ({0} characters); commit part of them first.", diff.Length));
    }

    private static readonly ConcurrentDictionary<string, string> Names = new(StringComparer.OrdinalIgnoreCase);

    /// <summary>What the project is called, the same on every computer: its repository's name, or else its folder's.</summary>
    public static async Task<string> ProjectNameAsync(string root)
    {
        if (!Names.TryGetValue(root, out var name))
        {
            var url = await TryAsync(root, CancellationToken.None, "config", "--get", "remote.origin.url") ?? "";
            name = Regex.Replace(url.Trim().TrimEnd('/', '\\'), @"\.git$", "").Split('/', '\\', ':').Last();
            Names[root] = name = name.Length > 0 ? name : Path.GetFileName(root.TrimEnd('/', '\\'));
        }
        return name;
    }

    /// <summary>A new file as a unified diff (for untracked files in a review).</summary>
    public static string NewFileDiff(string relative, string content)
    {
        var lines = Workspace.Normalize(content).TrimEnd('\n').Split('\n');
        return $"diff --git a/{relative} b/{relative}\nnew file\n--- /dev/null\n+++ b/{relative}\n@@ -0,0 +1,{lines.Length} @@\n"
            + string.Concat(lines.Select(l => $"+{l}\n"));
    }

    /// <summary>The changes to describe in a commit: the staged ones, or else all of them (new files included).</summary>
    public static async Task<(string Diff, bool Staged)> CommitDiffAsync(string root, CancellationToken ct)
    {
        var staged = await RunAsync(root, ct, "diff", "--cached", "--no-color", "--no-ext-diff");
        return staged.Trim().Length > 0 ? (Cut(staged, Workspace.MaxContextChars), true) : (await DiffAsync(root, ct), false);
    }

    /// <summary>The branch a pull request would go into: origin's default branch, else main or master.</summary>
    public static async Task<string?> BaseBranchAsync(string root, CancellationToken ct)
    {
        if ((await TryAsync(root, ct, "symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"))?.Trim() is { Length: > 0 } head)
        {
            return head;
        }
        foreach (var candidate in new[] { "origin/main", "origin/master", "main", "master" })
        {
            if (await TryAsync(root, ct, "rev-parse", "--verify", "--quiet", candidate) is not null)
            {
                return candidate;
            }
        }
        return null;
    }

    /// <summary>The diff and commits of the current branch against its base, as files for the model.</summary>
    public static async Task<(string Base, IReadOnlyList<SourceFile> Files)> BranchAsync(string root, CancellationToken ct)
    {
        var target = await BaseBranchAsync(root, ct) ?? throw new InvalidOperationException(T("No base branch found (origin's default branch, main or master)."));
        var diff = await RunAsync(root, ct, "diff", "--no-color", "--no-ext-diff", $"{target}...HEAD");
        var commits = await RunAsync(root, ct, "log", "--no-color", "--format=%h %s", $"{target}..HEAD");
        return (target, [new SourceFile(DiffFile, Cut(diff, Workspace.MaxContextChars - 20_000)), new SourceFile(CommitsFile, Cut(commits, 20_000))]);
    }

    private static string Cut(string text, int max) => text.Length > max ? text.Substring(0, max) : text;

    /// <summary>The model's answer without quotes or a fence around it, and without trailers.</summary>
    public static string CleanAnswer(string text)
    {
        var clean = Workspace.Normalize(text).Trim();
        var fence = Regex.Match(clean, @"^```[\w-]*\n([\s\S]*?)\n?```$");
        if (fence.Success)
        {
            clean = fence.Groups[1].Value.Trim();
        }
        if (Regex.IsMatch(clean, "^[\"'“][\\s\\S]*[\"'”]$") && clean.Length > 1 && !clean.Contains("\n\n"))
        {
            clean = clean.Substring(1, clean.Length - 2).Trim();
        }
        return Regex.Replace(clean, @"\n*^Co-Authored-By:.*$", "", RegexOptions.IgnoreCase | RegexOptions.Multiline).Trim();
    }

    /// <summary>The files changed in a unified diff, with lines added and removed.</summary>
    public static List<(string Path, int Added, int Removed)> Stats(string diff)
    {
        var stats = new List<(string Path, int Added, int Removed)>();
        foreach (var line in diff.Split('\n'))
        {
            var file = Regex.Match(line, @"^diff --git a/(.+?) b/(.+)$");
            if (file.Success)
            {
                stats.Add((file.Groups[2].Value.TrimEnd('\r'), 0, 0));
            }
            else if (stats.Count > 0 && line.Length > 0)
            {
                var last = stats[stats.Count - 1];
                if (line[0] == '+' && !line.StartsWith("+++", StringComparison.Ordinal))
                {
                    last.Added++;
                }
                else if (line[0] == '-' && !line.StartsWith("---", StringComparison.Ordinal))
                {
                    last.Removed++;
                }
                stats[stats.Count - 1] = last;
            }
        }
        return stats;
    }

    /// <summary>What demo mode answers: built from the diff alone, no model.</summary>
    public static string DemoCommitMessage(string diff)
    {
        var stats = Stats(diff);
        var summary = stats.Count == 1 ? $"Update {stats[0].Path.Split('/').Last()}" : $"Update {stats.Count} files";
        return string.Join("\n", new[] { Cut(summary, 72), "" }.Concat(stats.Select(s => $"- {s.Path}: +{s.Added} -{s.Removed}")));
    }

    public static string DemoPullRequest(string diff, string commits)
    {
        var first = commits.Split('\n').FirstOrDefault(l => l.Length > 0);
        var title = first is null ? DemoCommitMessage(diff).Split('\n')[0] : Regex.Replace(first, @"^[0-9a-f]{7,40}\s+", "");
        return string.Join("\n", new[] { $"# {title}", "", "## Summary", "", "(Demo mode: written from the diff, without a model.)", "", "## Changes", "" }
            .Concat(Stats(diff).Select(s => $"- `{s.Path}` (+{s.Added} −{s.Removed})"))
            .Concat(["", "## How to test", "", "1. Build the project and run its tests."]));
    }
}
