using System.Text;

namespace DevFactory.Core;

/// <summary>One line of a diff: ' ' the same, '+' added, '-' removed.</summary>
public readonly struct DiffOp(char kind, string text)
{
    public char Kind { get; } = kind;

    public string Text { get; } = text;
}

public static class LineDiff
{
    private const long MaxCells = 6_000_000; // beyond this, the whole file is shown as replaced

    private static string[] Lines(string? text)
    {
        if (string.IsNullOrEmpty(text))
        {
            return [];
        }
        var normalized = Workspace.Normalize(text!);
        return (normalized.EndsWith("\n", StringComparison.Ordinal) ? normalized.Substring(0, normalized.Length - 1) : normalized).Split('\n');
    }

    /// <summary>Line diff by longest common subsequence (after trimming the common head and tail).</summary>
    public static List<DiffOp> Compute(string? before, string? after)
    {
        var a = Lines(before);
        var b = Lines(after);
        var start = 0;
        while (start < a.Length && start < b.Length && a[start] == b[start])
        {
            start++;
        }
        int endA = a.Length, endB = b.Length;
        while (endA > start && endB > start && a[endA - 1] == b[endB - 1])
        {
            endA--;
            endB--;
        }
        var ops = new List<DiffOp>(a.Length + b.Length);
        for (var k = 0; k < start; k++)
        {
            ops.Add(new DiffOp(' ', a[k]));
        }
        int n = endA - start, m = endB - start, i = 0, j = 0;
        if ((n + 1L) * (m + 1L) <= MaxCells)
        {
            var width = m + 1;
            var table = new int[(n + 1) * width];
            for (i = n - 1; i >= 0; i--)
            {
                for (j = m - 1; j >= 0; j--)
                {
                    table[(i * width) + j] = a[start + i] == b[start + j]
                        ? table[((i + 1) * width) + j + 1] + 1
                        : Math.Max(table[((i + 1) * width) + j], table[(i * width) + j + 1]);
                }
            }
            i = 0;
            j = 0;
            while (i < n && j < m)
            {
                if (a[start + i] == b[start + j])
                {
                    ops.Add(new DiffOp(' ', a[start + i]));
                    i++;
                    j++;
                }
                else if (table[((i + 1) * width) + j] >= table[(i * width) + j + 1])
                {
                    ops.Add(new DiffOp('-', a[start + i++]));
                }
                else
                {
                    ops.Add(new DiffOp('+', b[start + j++]));
                }
            }
        }
        while (i < n)
        {
            ops.Add(new DiffOp('-', a[start + i++]));
        }
        while (j < m)
        {
            ops.Add(new DiffOp('+', b[start + j++]));
        }
        for (var k = endA; k < a.Length; k++)
        {
            ops.Add(new DiffOp(' ', a[k]));
        }
        return ops;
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
