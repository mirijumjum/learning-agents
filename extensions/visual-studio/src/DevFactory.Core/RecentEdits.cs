namespace DevFactory.Core;

/// <summary>What the developer has just changed by hand, for the model to guess what comes next. Only in memory.</summary>
public sealed class RecentEdits
{
    private const int MaxFiles = 10;
    private const int MaxEdits = 8;
    private const int MaxChars = 5000;

    /// <summary>Longer than this it was pasted, generated or brought by Git.</summary>
    private const int MaxLines = 20;

    /// <summary>What was changed longer ago says little about what comes next.</summary>
    private static readonly TimeSpan Recent = TimeSpan.FromMinutes(5);
    private readonly Dictionary<string, Seen> files = new(StringComparer.OrdinalIgnoreCase);

    public bool Knows(string path) => files.ContainsKey(path);

    /// <summary>A file as it is before it is changed.</summary>
    public void Look(string path, string text, DateTime now)
    {
        if (files.ContainsKey(path))
        {
            return;
        }
        files[path] = new Seen(Workspace.Normalize(text), now);
        if (files.Count > MaxFiles)
        {
            files.Remove(files.OrderBy(f => f.Value.Used).First().Key);
        }
    }

    public void Changed(string path, string text, DateTime now)
    {
        if (files.TryGetValue(path, out var file))
        {
            file.Change(Workspace.Normalize(text), now);
        }
        else
        {
            Look(path, text, now);
        }
    }

    /// <summary>What changed was not written by the developer (a proposal, a checkout), or nobody is following it.</summary>
    public void Forget(string path) => files.Remove(path);

    /// <summary>The latest edits, the oldest first. In the file of the caret, the one nearest to <paramref name="line"/> (from 0) goes last.</summary>
    public IReadOnlyList<RecentEdit> List(string path, int line, DateTime now)
    {
        var edits = files.Where(f => now - f.Value.ChangedAt < Recent)
            .OrderBy(f => Workspace.SamePath(f.Key, path)).ThenBy(f => f.Value.ChangedAt)
            .SelectMany(f =>
            {
                var found = Between(f.Value.Before, f.Value.Text);
                return (Workspace.SamePath(f.Key, path) ? found.OrderByDescending(e => Math.Abs(e.Line - line)) : found.AsEnumerable())
                    .Select(e => new RecentEdit(f.Key, string.Join("\n", e.Before), string.Join("\n", e.After)));
            }).Reverse();
        var kept = new List<RecentEdit>();
        var room = MaxChars;
        foreach (var edit in edits)
        {
            room -= edit.Path.Length + edit.Before.Length + edit.After.Length;
            if (room < 0 || kept.Count == MaxEdits)
            {
                break;
            }
            kept.Insert(0, edit);
        }
        return kept;
    }

    /// <summary>The lines that changed together, and where they are now.</summary>
    private static List<(int Line, List<string> Before, List<string> After)> Between(string before, string after)
    {
        var edits = new List<(int Line, List<string> Before, List<string> After)>();
        var line = 0;
        var open = false;
        foreach (var op in LineDiff.Compute(before, after))
        {
            if (op.Kind == ' ')
            {
                open = false;
                line++;
                continue;
            }
            if (!open)
            {
                edits.Add((line, [], []));
                open = true;
            }
            var edit = edits[edits.Count - 1];
            (op.Kind == '-' ? edit.Before : edit.After).Add(op.Text);
            line += op.Kind == '+' ? 1 : 0;
        }
        return edits.Where(e => e.Before.Count <= MaxLines && e.After.Count <= MaxLines && e.Before.Concat(e.After).Any(l => l.Trim().Length > 0)).ToList();
    }

    /// <summary>A file at two moments: the older one is left behind when the newer is old enough.</summary>
    private sealed class Seen(string text, DateTime now)
    {
        private (string Text, DateTime At) older = (text, now), newer = (text, now);

        public string Before => older.Text;

        public string Text { get; private set; } = text;

        public DateTime ChangedAt { get; private set; }

        public DateTime Used => ChangedAt > newer.At ? ChangedAt : newer.At;

        public void Change(string text, DateTime now)
        {
            if (now - newer.At > Recent)
            {
                older = newer.At < ChangedAt && now - ChangedAt < Recent ? newer : (Text, now);
                newer = (Text, now);
            }
            (Text, ChangedAt) = (text, now);
        }
    }
}
