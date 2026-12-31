using System.Text.RegularExpressions;

namespace Patogramer.Core;

/// <summary>A piece of a new line: characters [Start, End).</summary>
public sealed record Piece(int Start, int End);

/// <param name="Old">The old line this one replaces, or null if it is new.</param>
/// <param name="Pieces">The words of the new line that are not in the old one; empty if only something was taken out.</param>
/// <param name="OldAt">Where the old line starts to be different.</param>
public sealed record LineChange(string? Old, IReadOnlyList<Piece> Pieces, int OldAt);

/// <summary>
/// What changes inside the lines of a modified block: which old line each new line comes from, and which words
/// are different.
/// </summary>
public static class WordDiff
{
    private const int MaxPairs = 4000; // lines × lines: beyond it, lines are paired in order
    private const int MaxTokens = 400;

    /// <summary>Less alike than this, a line is not "changed" but another one.</summary>
    private const double Alike = 0.4;

    private static readonly Regex Token = new(@"[\p{L}\p{N}_]+|\s+|[^\p{L}\p{N}_\s]");

    private static List<string> Tokens(string line) => Token.Matches(line).Cast<Match>().Select(m => m.Value).ToList();

    /// <summary>What happened to every new line of a modified block.</summary>
    public static IReadOnlyList<LineChange> Compute(IReadOnlyList<string> oldLines, IReadOnlyList<string> newLines) =>
        Pair(oldLines, newLines).Select((i, j) => i < 0 ? new LineChange(null, [], 0) : Compare(oldLines[i], newLines[j])).ToList();

    /// <summary>At most <paramref name="max"/> characters of a line, those around <paramref name="at"/>, without its indentation.</summary>
    public static string Around(string line, int at, int max = 60)
    {
        var text = line.Trim();
        if (text.Length <= max)
        {
            return text;
        }
        var from = Math.Max(0, Math.Min(at - (line.Length - line.TrimStart().Length) - (max / 3), text.Length - max));
        return $"{(from > 0 ? "…" : "")}{text.Substring(from, max)}{(from + max < text.Length ? "…" : "")}";
    }

    /// <summary>The longest common subsequence of two lists, as marks on each one.</summary>
    private static (bool[] InA, bool[] InB) Common(List<string> a, List<string> b)
    {
        var table = new int[a.Count + 1, b.Count + 1];
        for (var x = a.Count - 1; x >= 0; x--)
        {
            for (var y = b.Count - 1; y >= 0; y--)
            {
                table[x, y] = a[x] == b[y] ? table[x + 1, y + 1] + 1 : Math.Max(table[x + 1, y], table[x, y + 1]);
            }
        }
        var inA = new bool[a.Count];
        var inB = new bool[b.Count];
        for (int i = 0, j = 0; i < a.Count && j < b.Count;)
        {
            if (a[i] == b[j])
            {
                inA[i++] = inB[j++] = true;
            }
            else if (table[i + 1, j] >= table[i, j + 1])
            {
                i++;
            }
            else
            {
                j++;
            }
        }
        return (inA, inB);
    }

    private static Dictionary<string, int> Words(string line) =>
        Tokens(line).Where(t => t.Trim().Length > 0).GroupBy(t => t).ToDictionary(g => g.Key, g => g.Count());

    /// <summary>How much two lines share, from 0 to 1, wherever it is. Words count double: most lines share their signs.</summary>
    private static double Likeness(Dictionary<string, int> a, Dictionary<string, int> b)
    {
        if (a.Count == 0 || b.Count == 0)
        {
            return a.Count == b.Count ? 1 : 0;
        }
        static int Weight(string word) => char.IsLetterOrDigit(word[0]) || word[0] == '_' ? 2 : 1;
        var total = a.Concat(b).Sum(w => Weight(w.Key) * w.Value);
        var shared = a.Sum(w => b.TryGetValue(w.Key, out var n) ? Weight(w.Key) * Math.Min(n, w.Value) : 0);
        return 2.0 * shared / total;
    }

    /// <summary>For every new line, the index of the old line it comes from (in order), or -1.</summary>
    private static int[] Pair(IReadOnlyList<string> oldLines, IReadOnlyList<string> newLines)
    {
        int n = oldLines.Count, m = newLines.Count;
        var before = oldLines.Select(Words).ToList();
        var after = newLines.Select(Words).ToList();
        if ((long)n * m > MaxPairs)
        {
            return after.Select((line, j) => j < n && Likeness(before[j], line) >= Alike ? j : -1).ToArray();
        }
        var alike = new double[n, m];
        var best = new double[n + 1, m + 1];
        double Take(int i, int j) => alike[i, j] >= Alike ? alike[i, j] + best[i + 1, j + 1] : -1;
        for (var i = n - 1; i >= 0; i--)
        {
            for (var j = m - 1; j >= 0; j--)
            {
                alike[i, j] = Likeness(before[i], after[j]);
                best[i, j] = Math.Max(Math.Max(best[i + 1, j], best[i, j + 1]), Take(i, j));
            }
        }
        var pairs = Enumerable.Repeat(-1, m).ToArray();
        for (int i = 0, j = 0; i < n && j < m;)
        {
            if (best[i, j] == Take(i, j))
            {
                pairs[j++] = i++;
            }
            else if (best[i, j] == best[i + 1, j])
            {
                i++;
            }
            else
            {
                j++;
            }
        }
        return pairs;
    }

    private static LineChange Compare(string before, string after)
    {
        var a = Tokens(before);
        var b = Tokens(after);
        if (a.Count > MaxTokens || b.Count > MaxTokens)
        {
            return new LineChange(before, [new Piece(0, after.Length)], 0);
        }
        var (inA, inB) = Common(a, b);
        var pieces = new List<Piece>();
        var at = 0;
        for (var i = 0; i < b.Count; i++)
        {
            var end = at + b[i].Length;
            if (!inB[i])
            {
                // Words changed one after another are one piece, with the spaces between them.
                if (pieces.Count > 0 && after.Substring(pieces[pieces.Count - 1].End, at - pieces[pieces.Count - 1].End).Trim().Length == 0)
                {
                    pieces[pieces.Count - 1] = pieces[pieces.Count - 1] with { End = end };
                }
                else
                {
                    pieces.Add(new Piece(at, end));
                }
            }
            at = end;
        }
        var first = Array.IndexOf(inA, false);
        return new LineChange(before, pieces, first < 0 ? 0 : a.Take(first).Sum(t => t.Length));
    }
}
