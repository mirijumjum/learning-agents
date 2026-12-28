using System.Text.RegularExpressions;

namespace DevFactory.Core;

/// <summary>The conflicts Git leaves in the files when it cannot join two changes, and what each side wanted, for the model.</summary>
public static class Conflicts
{
    private const string Rules =
        "These files have conflicts that Git left. Resolve all of them, and change nothing else. Return each file whole and without any conflict " +
        "mark (<<<<<<<, |||||||, =======, >>>>>>>). Join what both sides wanted; if both cannot be, choose one and say why. In the summary say, " +
        "for each conflict, what each side wanted and how you joined them, and what the developer should check.";

    private static readonly Regex Start = new("^<{7}( |$)"), Base = new(@"^\|{7}( |$)"), Middle = new("^={7}$"), End = new("^>{7}( |$)");

    /// <summary>What Git was doing, by the reference it leaves, and what each side is. A rebase goes first: it may leave the next one too.</summary>
    private static readonly (string Ref, string Upper, string Lower, bool Whole)[] Doing =
    [
        ("REBASE_HEAD", "the branch the developer is rebasing onto, with their commits already moved", "the developer's own commit that is being moved", false),
        ("MERGE_HEAD", "the developer's branch", "the branch that is being merged into it", true),
        ("CHERRY_PICK_HEAD", "the developer's branch", "the commit that is being brought to it", false),
        ("REVERT_HEAD", "the developer's branch", "the code without the commit below, that is being undone", false),
    ];

    /// <summary>The lines (0-based) where each conflict starts. Only whole ones count: a text may have a line of "=======".</summary>
    public static IReadOnlyList<int> In(string text)
    {
        var starts = new List<int>();
        if (!text.Contains("<<<<<<<"))
        {
            return starts; // almost always: it is looked at often
        }
        int? start = null;
        var middle = false;
        var lines = Workspace.Normalize(text).Split('\n');
        for (var i = 0; i < lines.Length; i++)
        {
            if (Start.IsMatch(lines[i]))
            {
                (start, middle) = (i, false);
            }
            else if (Middle.IsMatch(lines[i]))
            {
                middle = start is not null;
            }
            else if (middle && End.IsMatch(lines[i]))
            {
                starts.Add(start!.Value);
                (start, middle) = (null, false);
            }
        }
        return starts;
    }

    /// <summary>Some mark is left, even of a conflict that was only half resolved.</summary>
    public static bool HasMarks(string text) => Workspace.Normalize(text).Split('\n').Any(l => Start.IsMatch(l) || Base.IsMatch(l) || End.IsMatch(l));

    /// <summary>Both sides, one after the other, without the marks: what the demo does.</summary>
    public static string KeepBoth(string text)
    {
        bool inside = false, inBase = false;
        var kept = new List<string>();
        foreach (var line in Workspace.Normalize(text).Split('\n'))
        {
            if (Start.IsMatch(line))
            {
                (inside, inBase) = (true, false);
            }
            else if (inside && Base.IsMatch(line))
            {
                inBase = true;
            }
            else if (inside && Middle.IsMatch(line))
            {
                inBase = false;
            }
            else if (inside && End.IsMatch(line))
            {
                inside = false;
            }
            else if (!inBase)
            {
                kept.Add(line);
            }
        }
        return string.Join("\n", kept);
    }

    /// <summary>The files Git says are in conflict, relative to the root.</summary>
    public static async Task<IReadOnlyList<string>> FilesAsync(string root, CancellationToken ct) =>
        (await Git.RunAsync(root, ct, "diff", "--name-only", "--relative", "--diff-filter=U", "-z")).Split(['\0'], StringSplitOptions.RemoveEmptyEntries).Distinct().ToList();

    /// <summary>What the model needs to know to join both sides: which is which, their commits, and what each one changed.</summary>
    public static async Task<string> TextAsync(string root, IReadOnlyList<string> files, int room, CancellationToken ct)
    {
        async Task<string> Ask(params string[] arguments) => (await Git.TryTextAsync(root, ct, arguments))?.Trim() ?? "";
        (string Ref, string Upper, string Lower, bool Whole)? doing = null;
        foreach (var one in Doing)
        {
            if ((await Ask("rev-parse", "--verify", "--quiet", one.Ref)).Length > 0)
            {
                doing = one;
                break;
            }
        }
        var parts = new List<string>
        {
            $"{Rules}\n\nIn each conflict, the upper side (after <<<<<<<) is {doing?.Upper ?? "the code the developer had"}. " +
            $"The lower side (before >>>>>>>) is {doing?.Lower ?? "the changes that are being applied to it"}.",
        };
        var each = ((room - parts[0].Length) / Math.Max(1, files.Count)) - 200;
        foreach (var file in files.Where(f => !Workspace.MayHoldSecrets(f)))
        {
            Task<string> Log(params string[] range) => Ask(["log", "-8", "--no-color", "--date=short", "--format=%h %ad %s", .. range]);
            string upper = "", lower = "";
            if (doing is var (reference, _, _, whole))
            {
                var from = await Ask("merge-base", "HEAD", reference);
                upper = from.Length > 0 ? await Log($"{from}..HEAD", "--", file) : "";
                lower = !whole ? await Log("-1", reference) : from.Length > 0 ? await Log($"{from}..{reference}", "--", file) : "";
            }
            foreach (var (name, stage, commits) in new[] { ("upper", 2, upper), ("lower", 3, lower) })
            {
                var diff = await Ask("diff", "--no-color", "--no-ext-diff", $":1:./{file}", $":{stage}:./{file}");
                var changed = diff.Substring(Math.Max(0, diff.IndexOf("@@", StringComparison.Ordinal))); // without the names, that are those of two blobs
                var about = new List<string>();
                if (commits.Length > 0)
                {
                    about.Add($"Its commits:\n{Cut(commits, 800)}");
                }
                if (changed.Length > 0)
                {
                    about.Add($"What it changed:\n{Cut(changed, (each / 2) - Math.Min(800, commits.Length))}");
                }
                if (about.Count > 0)
                {
                    parts.Add($"{file}, the {name} side. {string.Join("\n", about)}");
                }
            }
        }
        return string.Join("\n\n", parts);
    }

    private static string Cut(string text, int room) => text.Length > room ? $"{text.Substring(0, Math.Max(0, room))}\n[cut]" : text;
}
