using System.Diagnostics;
using DiffPlex;
using DiffPlex.DiffBuilder;
using DiffPlex.DiffBuilder.Model;
using System.Security.Cryptography;
using System.Text;

namespace DevFactory.Core;

/// <summary>Project folder rules: which folder is the root and which paths may be touched.</summary>
public static class Workspace
{
    /// <summary>The Git root above <paramref name="path"/>, else the folder with a .sln, else the file's folder.</summary>
    public static string FindRoot(string path)
    {
        var start = Directory.Exists(path) ? path : Path.GetDirectoryName(Path.GetFullPath(path))!;
        string? solution = null;
        for (var dir = new DirectoryInfo(start); dir is not null; dir = dir.Parent)
        {
            if (Directory.Exists(Path.Combine(dir.FullName, ".git")) || File.Exists(Path.Combine(dir.FullName, ".git")))
            {
                return dir.FullName;
            }
            if (solution is null && dir.EnumerateFiles("*.sln").Any())
            {
                solution = dir.FullName;
            }
        }
        return solution ?? start;
    }

    /// <summary>The path as the server sees it: relative to the root, with '/'.</summary>
    public static string ToRelative(string root, string fullPath)
    {
        var relative = Path.GetRelativePath(root, Path.GetFullPath(fullPath));
        if (relative.StartsWith("..", StringComparison.Ordinal) || Path.IsPathRooted(relative))
        {
            throw new InvalidOperationException($"{fullPath} is outside the project folder {root}.");
        }
        return relative.Replace('\\', '/');
    }

    /// <summary>
    /// The full path for a path the model proposed. Refuses anything outside the root, inside .git, or
    /// reached through a link, whatever the server let through.
    /// </summary>
    public static string ToFull(string root, string relative)
    {
        if (string.IsNullOrWhiteSpace(relative) || Path.IsPathRooted(relative) || relative.Contains(':'))
        {
            throw new InvalidOperationException($"'{relative}' is not a relative path.");
        }
        var parts = relative.Replace('\\', '/').Split('/');
        if (parts.Any(p => p is "" or "." or ".." || p.Equals(".git", StringComparison.OrdinalIgnoreCase)))
        {
            throw new InvalidOperationException($"'{relative}' is not allowed.");
        }
        var fullRoot = Path.GetFullPath(root).TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
        var full = Path.GetFullPath(Path.Combine(fullRoot, Path.Combine(parts)));
        if (!full.StartsWith(fullRoot, StringComparison.OrdinalIgnoreCase))
        {
            throw new InvalidOperationException($"'{relative}' is outside the project folder.");
        }
        for (var dir = new DirectoryInfo(Path.GetDirectoryName(full)!); dir is not null && dir.FullName.Length >= fullRoot.Length - 1; dir = dir.Parent)
        {
            if (dir.Exists && dir.LinkTarget is not null)
            {
                throw new InvalidOperationException($"'{relative}' goes through a link; change it by hand.");
            }
        }
        return full;
    }

    /// <summary>Paths that deserve a second look before applying (CI, secrets, build scripts).</summary>
    public static bool IsSensitive(string relative)
    {
        var lower = relative.ToLowerInvariant();
        var name = Path.GetFileName(lower);
        return lower.StartsWith(".github/", StringComparison.Ordinal) || name.StartsWith(".env", StringComparison.Ordinal)
            || name is "nuget.config" or "directory.build.props" or "directory.build.targets" or "global.json"
            || name.EndsWith(".pfx", StringComparison.Ordinal) || name.EndsWith(".snk", StringComparison.Ordinal)
            || name.Contains("secret", StringComparison.Ordinal) || name.StartsWith("appsettings", StringComparison.Ordinal);
    }

    public static string Hash(string text) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(Normalize(text))));

    public static string Normalize(string text) => text.Replace("\r\n", "\n");

    /// <summary>Gives <paramref name="text"/> (always '\n' from the server) the line endings of <paramref name="like"/>.</summary>
    public static string MatchLineEndings(string text, string? like)
    {
        var normalized = Normalize(text);
        var crlf = like is null ? Environment.NewLine == "\r\n" : like.Contains("\r\n", StringComparison.Ordinal);
        return crlf ? normalized.Replace("\n", "\r\n") : normalized;
    }

    /// <summary>Looks like a text file worth sending (not a binary or a huge generated file).</summary>
    public static bool IsText(string fullPath, long maxBytes = 400_000)
    {
        var info = new FileInfo(fullPath);
        if (!info.Exists || info.Length > maxBytes)
        {
            return false;
        }
        using var stream = info.OpenRead();
        var buffer = new byte[Math.Min(8000, info.Length)];
        var read = stream.Read(buffer, 0, buffer.Length);
        return !buffer.AsSpan(0, read).Contains((byte)0);
    }

    /// <summary>
    /// The uncommitted changes (staged and not), plus new files not ignored by Git, as one unified diff.
    /// </summary>
    public static async Task<string> GitDiffAsync(string root, int maxChars, CancellationToken ct)
    {
        var diff = new StringBuilder(await GitAsync(root, ["diff", "HEAD", "--no-color", "--no-ext-diff", "--find-renames"], ct));
        var untracked = await GitAsync(root, ["ls-files", "--others", "--exclude-standard", "-z"], ct);
        foreach (var relative in untracked.Split('\0', StringSplitOptions.RemoveEmptyEntries))
        {
            var full = Path.Combine(root, relative);
            if (diff.Length < maxChars && IsText(full))
            {
                diff.Append(DiffText.NewFile(relative, await File.ReadAllTextAsync(full, ct)));
            }
        }
        if (diff.Length > maxChars)
        {
            throw new InvalidOperationException($"The changes are too large to review at once ({diff.Length} characters); commit part of them first.");
        }
        return diff.ToString();
    }

    public static async Task<string> GitAsync(string root, IEnumerable<string> arguments, CancellationToken ct)
    {
        var start = new ProcessStartInfo("git")
        {
            WorkingDirectory = root,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            UseShellExecute = false,
            CreateNoWindow = true,
            StandardOutputEncoding = Encoding.UTF8,
        };
        start.ArgumentList.Add("-c");
        start.ArgumentList.Add("core.quotepath=off");
        foreach (var argument in arguments)
        {
            start.ArgumentList.Add(argument);
        }
        using var process = Process.Start(start) ?? throw new InvalidOperationException("Git could not be started.");
        var output = process.StandardOutput.ReadToEndAsync(ct);
        var error = process.StandardError.ReadToEndAsync(ct);
        await process.WaitForExitAsync(ct);
        if (process.ExitCode != 0)
        {
            throw new InvalidOperationException($"git {string.Join(' ', arguments)} failed: {(await error).Trim()}");
        }
        return await output;
    }
}

public enum DiffLineKind { Context, Added, Removed, Hunk, Header }

public sealed record DiffLine(DiffLineKind Kind, string Text);

public static class DiffText
{
    public static IReadOnlyList<DiffLine> Parse(string diff, int maxLines = 3000)
    {
        var lines = new List<DiffLine>();
        foreach (var raw in Workspace.Normalize(diff).Split('\n'))
        {
            if (lines.Count == maxLines)
            {
                lines.Add(new DiffLine(DiffLineKind.Header, "... (the rest is not shown)"));
                break;
            }
            var kind = raw switch
            {
                _ when raw.StartsWith("+++", StringComparison.Ordinal) || raw.StartsWith("---", StringComparison.Ordinal) => DiffLineKind.Header,
                _ when raw.StartsWith("@@", StringComparison.Ordinal) => DiffLineKind.Hunk,
                _ when raw.StartsWith('+') => DiffLineKind.Added,
                _ when raw.StartsWith('-') => DiffLineKind.Removed,
                _ when raw.StartsWith("diff ", StringComparison.Ordinal) || raw.StartsWith("index ", StringComparison.Ordinal) => DiffLineKind.Header,
                _ => DiffLineKind.Context,
            };
            lines.Add(new DiffLine(kind, raw));
        }
        while (lines.Count > 0 && lines[^1] is { Kind: DiffLineKind.Context, Text: "" })
        {
            lines.RemoveAt(lines.Count - 1);
        }
        return lines;
    }

    /// <summary>A unified-style diff of two versions, with <paramref name="context"/> unchanged lines around each change.</summary>
    public static IReadOnlyList<DiffLine> Compute(string path, string? before, string? after, int context = 3, int maxLines = 3000)
    {
        var model = InlineDiffBuilder.Diff(Workspace.Normalize(before ?? ""), Workspace.Normalize(after ?? ""), ignoreWhiteSpace: false);
        var rows = model.Lines;
        var keep = new bool[rows.Count];
        for (var i = 0; i < rows.Count; i++)
        {
            if (rows[i].Type is ChangeType.Inserted or ChangeType.Deleted)
            {
                for (var j = Math.Max(0, i - context); j <= Math.Min(rows.Count - 1, i + context); j++)
                {
                    keep[j] = true;
                }
            }
        }
        var lines = new List<DiffLine>
        {
            new(DiffLineKind.Header, before is null ? $"new file {path}" : after is null ? $"deleted file {path}" : path),
        };
        int oldLine = 0, newLine = 0;
        var gap = true;
        for (var i = 0; i < rows.Count && lines.Count < maxLines; i++)
        {
            var row = rows[i];
            var isOld = row.Type != ChangeType.Inserted;
            var isNew = row.Type != ChangeType.Deleted;
            if (isOld) oldLine++;
            if (isNew) newLine++;
            if (!keep[i])
            {
                gap = true;
                continue;
            }
            if (gap)
            {
                lines.Add(new DiffLine(DiffLineKind.Hunk, $"@@ line {(isNew ? newLine : Math.Max(1, newLine))} @@"));
                gap = false;
            }
            lines.Add(row.Type switch
            {
                ChangeType.Inserted => new DiffLine(DiffLineKind.Added, "+" + row.Text),
                ChangeType.Deleted => new DiffLine(DiffLineKind.Removed, "-" + row.Text),
                _ => new DiffLine(DiffLineKind.Context, " " + row.Text),
            });
        }
        if (lines.Count >= maxLines)
        {
            lines.Add(new DiffLine(DiffLineKind.Header, "... (the rest is not shown)"));
        }
        return lines;
    }

    public static (int Added, int Removed) Count(IReadOnlyList<DiffLine> lines) =>
        (lines.Count(l => l.Kind == DiffLineKind.Added), lines.Count(l => l.Kind == DiffLineKind.Removed));

    public static (int Added, int Removed) Count(string diff)
    {
        var lines = Parse(diff, int.MaxValue);
        return (lines.Count(l => l.Kind == DiffLineKind.Added), lines.Count(l => l.Kind == DiffLineKind.Removed));
    }

    public static string NewFile(string relative, string content)
    {
        var lines = Workspace.Normalize(content).TrimEnd('\n').Split('\n');
        var builder = new StringBuilder($"diff --git a/{relative} b/{relative}\nnew file\n--- /dev/null\n+++ b/{relative}\n@@ -0,0 +1,{lines.Length} @@\n");
        foreach (var line in lines)
        {
            builder.Append('+').Append(line).Append('\n');
        }
        return builder.ToString();
    }
}
