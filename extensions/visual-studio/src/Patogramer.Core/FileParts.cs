using System.Text.RegularExpressions;

namespace Patogramer.Core;

/// <summary>
/// What the model needs of a file to say what should change next: the lines around the caret and, of the rest, those
/// that have to do with what has just been changed.
/// </summary>
/// <param name="Lines">Which line of the file each line of <paramref name="Text"/> is. Null: a gap.</param>
public sealed record FileParts(string Text, IReadOnlyList<int?> Lines)
{
    /// <summary>Stands for the lines that are left out.</summary>
    public const string Gap = "[...]";

    /// <summary>A file shorter than this goes whole.</summary>
    private const int Whole = 6000;
    private const int MaxChars = 12_000;

    /// <summary>Lines on each side of the caret, and of a line that has to do with the change.</summary>
    private const int Near = 40;
    private const int Around = 2;
    private static readonly Regex Word = new(@"[\p{L}_][\p{L}\p{N}_]{2,}");

    /// <param name="caret">Its line, from 0.</param>
    /// <param name="edit">The latest change.</param>
    public static FileParts For(string text, int caret, RecentEdit edit)
    {
        var all = text.Split('\n');
        if (text.Length <= Whole)
        {
            return new FileParts(text, all.Select((_, i) => (int?)i).ToList());
        }
        var chosen = new SortedSet<int>();
        var room = MaxChars;
        bool Take(int line)
        {
            if (line >= 0 && line < all.Length && !chosen.Contains(line))
            {
                if (all[line].Length + 1 > room)
                {
                    return false;
                }
                room -= all[line].Length + 1;
                chosen.Add(line);
            }
            return true;
        }
        for (var away = 0; away <= Near && Take(caret - away) && Take(caret + away); away++)
        {
        }
        var score = Scorer(edit);
        foreach (var line in all.Select((content, i) => (Line: i, Score: score(content))).Where(l => l.Score > 0)
            .OrderByDescending(l => l.Score).ThenBy(l => Math.Abs(l.Line - caret)).ThenBy(l => l.Line).Select(l => l.Line))
        {
            if (Enumerable.Range(line - Around, (2 * Around) + 1).Count(l => !Take(l)) > 0)
            {
                break;
            }
        }
        var lines = new List<int?>();
        var last = -1;
        foreach (var line in chosen)
        {
            if (line > last + 1)
            {
                lines.Add(null);
            }
            lines.Add(line);
            last = line;
        }
        if (last < all.Length - 1)
        {
            lines.Add(null);
        }
        return new FileParts(string.Join("\n", lines.Select(line => line is { } at ? all[at] : Gap)), lines);
    }

    /// <summary>Where a line of the file is in the text.</summary>
    public int IndexOf(int line) => Math.Max(0, Lines.ToList().IndexOf(line));

    /// <summary>The line of the file where some lines of the text are, if they are together there too.</summary>
    public int? LineIn(int first, int count) =>
        first >= 0 && count > 0 && first + count <= Lines.Count && Lines[first] is { } start && Lines[first + count - 1] == start + count - 1 ? start : null;

    private static HashSet<string> WordsOf(string text) => new(Word.Matches(text).Cast<Match>().Select(m => m.Value));

    /// <summary>How much a line has to do with an edit: it uses a name that is gone, one that is new, or another of the same line.</summary>
    private static Func<string, int> Scorer(RecentEdit edit)
    {
        var (was, now) = (WordsOf(edit.Before), WordsOf(edit.After));
        var (gone, added, kept) = (was.Except(now).ToList(), now.Except(was).ToList(), was.Intersect(now).ToList());
        return line =>
        {
            var words = WordsOf(line);
            return gone.Any(words.Contains) ? 3 : added.Any(words.Contains) ? 2 : kept.Any(words.Contains) ? 1 : 0;
        };
    }
}
