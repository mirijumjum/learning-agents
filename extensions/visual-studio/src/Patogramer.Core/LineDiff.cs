using System.Text;

namespace Patogramer.Core;

/// <summary>One line of a diff: ' ' the same, '+' added, '-' removed.</summary>
public readonly struct DiffOp(char kind, string text)
{
    public char Kind { get; } = kind;

    public string Text { get; } = text;
}

public static class LineDiff
{
    private const long MaxCells = 6_000_000; // beyond this, the text is first split at the lines that appear once on each side

    private static string[] Lines(string? text)
    {
        if (string.IsNullOrEmpty(text))
        {
            return [];
        }
        var normalized = Workspace.Normalize(text!);
        return (normalized.EndsWith("\n", StringComparison.Ordinal) ? normalized.Substring(0, normalized.Length - 1) : normalized).Split('\n');
    }

    /// <summary>
    /// Line diff: the longest common subsequence, after trimming the common head and tail. Long texts are first
    /// split at the lines they surely share (patience diff), so two small changes far apart stay two changes.
    /// </summary>
    public static List<DiffOp> Compute(string? before, string? after)
    {
        var ops = new List<DiffOp>();
        Compute(ops, new ArraySegment<string>(Lines(before)), new ArraySegment<string>(Lines(after)));
        return ops;
    }

    private static ArraySegment<string> Slice(ArraySegment<string> lines, int from, int to) => new(lines.Array!, lines.Offset + from, to - from);

    private static void Compute(List<DiffOp> ops, ArraySegment<string> whole, ArraySegment<string> other)
    {
        IList<string> a = whole, b = other;
        void Push(char kind, IEnumerable<string> lines) => ops.AddRange(lines.Select(l => new DiffOp(kind, l)));
        var start = 0;
        while (start < a.Count && start < b.Count && a[start] == b[start])
        {
            start++;
        }
        int endA = a.Count, endB = b.Count;
        while (endA > start && endB > start && a[endA - 1] == b[endB - 1])
        {
            endA--;
            endB--;
        }
        Push(' ', Slice(whole, 0, start));
        var midA = Slice(whole, start, endA);
        var midB = Slice(other, start, endB);
        if ((midA.Count + 1L) * (midB.Count + 1L) <= MaxCells)
        {
            LongestCommon(ops, midA, midB);
        }
        else if (Anchors(midA, midB) is { Count: > 0 } shared)
        {
            int i = 0, j = 0;
            foreach (var (x, y) in shared)
            {
                Compute(ops, Slice(midA, i, x), Slice(midB, j, y));
                Push(' ', Slice(midA, x, x + 1));
                i = x + 1;
                j = y + 1;
            }
            Compute(ops, Slice(midA, i, midA.Count), Slice(midB, j, midB.Count));
        }
        else
        {
            Push('-', midA);
            Push('+', midB);
        }
        Push(' ', Slice(whole, endA, a.Count));
    }

    /// <summary>Pairs of positions of the lines that appear exactly once in both texts, as many as keep their order.</summary>
    private static List<(int A, int B)> Anchors(IList<string> a, IList<string> b)
    {
        static Dictionary<string, int> Once(IList<string> lines)
        {
            var at = new Dictionary<string, int>(StringComparer.Ordinal);
            for (var i = 0; i < lines.Count; i++)
            {
                at[lines[i]] = at.ContainsKey(lines[i]) ? -1 : i;
            }
            return at;
        }
        var inB = Once(b);
        var pairs = Once(a).Where(p => p.Value >= 0 && inB.TryGetValue(p.Key, out var j) && j >= 0).Select(p => (A: p.Value, B: inB[p.Key])).OrderBy(p => p.A).ToList();
        // Longest increasing run of positions in b: ends[k] is the pair that best ends a run of k + 1.
        var ends = new List<int>();
        var previous = new int[pairs.Count];
        for (var index = 0; index < pairs.Count; index++)
        {
            int low = 0, high = ends.Count;
            while (low < high)
            {
                var middle = (low + high) / 2;
                if (pairs[ends[middle]].B < pairs[index].B)
                {
                    low = middle + 1;
                }
                else
                {
                    high = middle;
                }
            }
            previous[index] = low > 0 ? ends[low - 1] : -1;
            if (low == ends.Count)
            {
                ends.Add(index);
            }
            else
            {
                ends[low] = index;
            }
        }
        var run = new List<(int A, int B)>();
        for (var index = ends.Count > 0 ? ends[ends.Count - 1] : -1; index >= 0; index = previous[index])
        {
            run.Add(pairs[index]);
        }
        run.Reverse();
        return run;
    }

    private static void LongestCommon(List<DiffOp> ops, IList<string> a, IList<string> b)
    {
        int n = a.Count, m = b.Count, width = m + 1;
        var table = new int[(n + 1) * width];
        for (var x = n - 1; x >= 0; x--)
        {
            for (var y = m - 1; y >= 0; y--)
            {
                table[(x * width) + y] = a[x] == b[y] ? table[((x + 1) * width) + y + 1] + 1 : Math.Max(table[((x + 1) * width) + y], table[(x * width) + y + 1]);
            }
        }
        int i = 0, j = 0;
        while (i < n && j < m)
        {
            if (a[i] == b[j])
            {
                ops.Add(new DiffOp(' ', a[i]));
                i++;
                j++;
            }
            else if (table[((i + 1) * width) + j] >= table[(i * width) + j + 1])
            {
                ops.Add(new DiffOp('-', a[i++]));
            }
            else
            {
                ops.Add(new DiffOp('+', b[j++]));
            }
        }
        while (i < n)
        {
            ops.Add(new DiffOp('-', a[i++]));
        }
        while (j < m)
        {
            ops.Add(new DiffOp('+', b[j++]));
        }
    }

    public static (int Added, int Removed) Count(IReadOnlyList<DiffOp> ops) => (ops.Count(o => o.Kind == '+'), ops.Count(o => o.Kind == '-'));

    /// <summary>A unified diff with <paramref name="context"/> lines around each change, as git prints it.</summary>
    public static string Unified(string relative, string? before, string? after, int context = 3)
    {
        var ops = Compute(before, after);
        if (ops.All(o => o.Kind == ' '))
        {
            return "";
        }
        var text = new StringBuilder($"diff --git a/{relative} b/{relative}\n")
            .Append($"--- {(before is null ? "/dev/null" : $"a/{relative}")}\n+++ {(after is null ? "/dev/null" : $"b/{relative}")}\n");
        var index = 0;
        while (index < ops.Count)
        {
            while (index < ops.Count && ops[index].Kind == ' ')
            {
                index++;
            }
            if (index >= ops.Count)
            {
                break;
            }
            var from = Math.Max(0, index - context);
            var to = index;
            // Extend the hunk while the next change is within 2*context unchanged lines.
            while (true)
            {
                while (to < ops.Count && ops[to].Kind != ' ')
                {
                    to++;
                }
                var gap = to;
                while (gap < ops.Count && ops[gap].Kind == ' ' && gap - to < 2 * context)
                {
                    gap++;
                }
                if (gap < ops.Count && ops[gap].Kind != ' ')
                {
                    to = gap;
                    continue;
                }
                to = Math.Min(ops.Count, to + context);
                break;
            }
            int oldStart = 1 + ops.Take(from).Count(o => o.Kind != '+'), newStart = 1 + ops.Take(from).Count(o => o.Kind != '-');
            var slice = ops.GetRange(from, to - from);
            int oldCount = slice.Count(o => o.Kind != '+'), newCount = slice.Count(o => o.Kind != '-');
            text.Append($"@@ -{(oldCount == 0 ? oldStart - 1 : oldStart)},{oldCount} +{(newCount == 0 ? newStart - 1 : newStart)},{newCount} @@\n");
            foreach (var op in slice)
            {
                text.Append(op.Kind).Append(op.Text).Append('\n');
            }
            index = to;
        }
        return text.ToString();
    }
}
