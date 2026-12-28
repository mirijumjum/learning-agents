namespace DevFactory.Core;

/// <summary>Why some lines are as they are: the commits that wrote them, for the model.</summary>
public static class LineHistory
{
    private const int MaxCommits = 8, MaxMessage = 1500, MaxPatch = 2500;

    private const string Rules =
        "The developer wants to know why these lines are as they are. Below is their history in Git, the newest commit first. Explain the reasons, " +
        "naming the commits (short hash and date) they come from. Keep apart what the messages say and what you deduce from the changes, and if " +
        "nothing says why, say so: do not make up a reason. A commit that only moves or reformats the lines is not the reason. End with what to bear " +
        "in mind before changing them.";

    /// <summary>The same lines (1-based, both included) in an earlier text; null if none of them was there.</summary>
    public static (int Start, int End, bool Changed)? Before(string before, string now, int start, int end)
    {
        int was = 0, current = 0, last = 0;
        int? first = null;
        var changed = false;
        foreach (var op in LineDiff.Compute(before, now))
        {
            was += op.Kind == '+' ? 0 : 1;
            current += op.Kind == '-' ? 0 : 1;
            if (op.Kind == '-')
            {
                changed |= current >= start && current < end;
            }
            else if (current >= start && current <= end)
            {
                if (op.Kind == '+')
                {
                    changed = true;
                }
                else
                {
                    first ??= was;
                    last = was;
                }
            }
        }
        return first is { } found ? (found, last, changed) : null;
    }

    /// <summary>The history of some lines (1-based) of a file whose text is now <paramref name="text"/>, or null if no commit has them.</summary>
    public static async Task<string?> TextAsync(string root, string relative, string text, int start, int end, int room, CancellationToken ct)
    {
        // Without it: a new file, or no commits yet.
        if (await Git.TryTextAsync(root, ct, "show", $"HEAD:./{relative}") is not { } committed || Before(committed, text, start, end) is not var (first, last, changed))
        {
            return null;
        }
        var log = OldEncoding.ToText(await Git.BytesAsync(
            root, ct, 0, "log", $"-{MaxCommits}", "--no-color", "--no-ext-diff", "--no-textconv", "--date=short", "--format=%x00%h %ad%n%B%x00", $"-L{first},{last}:{relative}")).Text;
        var pieces = log.Split('\0');
        var parts = new List<string> { Rules };
        if (changed)
        {
            parts.Add("Some of these lines have changes that are not committed yet: nothing is known of those.");
        }
        var commits = parts.Count;
        var left = room - Rules.Length - 200;
        for (var i = 1; i + 1 < pieces.Length && left > 0; i += 2)
        {
            var patch = pieces[i + 1];
            var hunk = patch.Substring(Math.Max(0, patch.IndexOf("@@", StringComparison.Ordinal))).Trim();
            var commit = Cut($"Commit {Cut(pieces[i].Trim(), MaxMessage)}\n{Cut(hunk, MaxPatch)}", left);
            parts.Add(commit);
            left -= commit.Length;
        }
        return parts.Count > commits ? string.Join("\n\n", parts) : null;
    }

    private static string Cut(string text, int max) => text.Length > max ? text.Substring(0, max) : text;
}
