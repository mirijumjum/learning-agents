namespace Patogramer.Core;

public enum HunkKind { Add, Delete, Modify }

/// <summary>A block of a proposal shown in the file. <see cref="Start"/> is its first document line (0-based).</summary>
public sealed class Hunk(string id, HunkKind kind, int start, IReadOnlyList<string> oldLines, IReadOnlyList<string> newLines)
{
    public string Id { get; } = id;

    public HunkKind Kind { get; } = kind;

    public int Start { get; set; } = start;

    public IReadOnlyList<string> OldLines { get; } = oldLines;

    public IReadOnlyList<string> NewLines { get; } = newLines;

    /// <summary>The lines it takes in the document.</summary>
    public int Length => Kind == HunkKind.Delete ? OldLines.Count : NewLines.Count;

    public bool Contains(int line) => line >= Start && line < Start + Math.Max(1, Length);
}

/// <summary>Replace the document lines [Start, End) with <paramref name="Lines"/>.</summary>
public sealed record LineEdit(int Start, int End, IReadOnlyList<string> Lines);

/// <summary>An edit made by the developer: 0-based positions before it, and the line breaks in the new text.</summary>
public sealed record TextEdit(int StartLine, int StartChar, int EndLine, int EndChar, int InsertedLines);

/// <summary>
/// A proposal shown inside the file. The document holds the added lines (green) and the new version of the
/// modified ones (yellow) in place, and the deleted lines (red) until the deletion is accepted. Accepting or
/// rejecting a block gives the edit to make in the document.
/// </summary>
public sealed class PreviewModel
{
    private static int nextId = 1;
    private readonly List<Hunk> hunks = [];

    public PreviewModel(string original, string proposed)
    {
        var ops = LineDiff.Compute(original, proposed);
        var lines = new List<string>();
        var i = 0;
        while (i < ops.Count)
        {
            if (ops[i].Kind == ' ')
            {
                lines.Add(ops[i++].Text);
                continue;
            }
            List<string> oldLines = [], newLines = [];
            for (; i < ops.Count && ops[i].Kind != ' '; i++)
            {
                (ops[i].Kind == '-' ? oldLines : newLines).Add(ops[i].Text);
            }
            var kind = oldLines.Count == 0 ? HunkKind.Add : newLines.Count == 0 ? HunkKind.Delete : HunkKind.Modify;
            hunks.Add(new Hunk($"h{nextId++}", kind, lines.Count, oldLines, newLines));
            lines.AddRange(kind == HunkKind.Delete ? oldLines : newLines);
        }
        PreviewLines = lines;
    }

    /// <summary>The blocks left, from the top of the file down.</summary>
    public IReadOnlyList<Hunk> Hunks => hunks;

    /// <summary>The document's lines while the preview is shown (without the final line break).</summary>
    public IReadOnlyList<string> PreviewLines { get; }

    public int Accepted { get; private set; }

    public int Rejected { get; private set; }

    public bool Done => hunks.Count == 0;

    /// <summary>Keeps the block. Only a deletion changes the document (the red lines go).</summary>
    public LineEdit? Accept(string id)
    {
        if (Take(id) is not { } hunk)
        {
            return null;
        }
        Accepted++;
        if (hunk.Kind != HunkKind.Delete)
        {
            return null;
        }
        Shift(hunk.Start, -hunk.OldLines.Count);
        return new LineEdit(hunk.Start, hunk.Start + hunk.OldLines.Count, []);
    }

    /// <summary>Puts the file back as it was for this block.</summary>
    public LineEdit? Reject(string id)
    {
        if (Take(id) is not { } hunk)
        {
            return null;
        }
        Rejected++;
        if (hunk.Kind == HunkKind.Delete)
        {
            return null;
        }
        Shift(hunk.Start, hunk.OldLines.Count - hunk.NewLines.Count);
        return new LineEdit(hunk.Start, hunk.Start + hunk.NewLines.Count, hunk.OldLines);
    }

    /// <summary>The document's lines without what is still to be decided.</summary>
    public List<string> WithoutUndecided(IEnumerable<string> lines)
    {
        var result = lines.ToList();
        foreach (var hunk in hunks.OrderByDescending(h => h.Start))
        {
            result.RemoveRange(hunk.Start, hunk.Length);
            result.InsertRange(hunk.Start, hunk.OldLines);
        }
        return result;
    }

    /// <summary>
    /// The developer edited the document: blocks after the edit move; a block the edit touches leaves the
    /// preview as it is now (its lines stay, so it counts as accepted, except a deletion, which is kept).
    /// </summary>
    public IReadOnlyList<Hunk> ExternalChange(TextEdit edit)
    {
        var delta = edit.InsertedLines - (edit.EndLine - edit.StartLine);
        var dropped = new List<Hunk>();
        foreach (var hunk in hunks.ToList())
        {
            var insertAtStart = edit.StartLine == edit.EndLine && edit.StartChar == edit.EndChar && edit.StartChar == 0 && edit.StartLine == hunk.Start;
            if (edit.EndLine < hunk.Start || insertAtStart)
            {
                hunk.Start += delta;
            }
            else if (edit.StartLine < hunk.Start + hunk.Length)
            {
                Take(hunk.Id);
                if (hunk.Kind == HunkKind.Delete)
                {
                    Rejected++;
                }
                else
                {
                    Accepted++;
                }
                dropped.Add(hunk);
            }
        }
        return dropped;
    }

    private Hunk? Take(string id)
    {
        var hunk = hunks.Find(h => h.Id == id);
        if (hunk is not null)
        {
            hunks.Remove(hunk);
        }
        return hunk;
    }

    private void Shift(int after, int delta)
    {
        foreach (var hunk in hunks.Where(h => h.Start > after))
        {
            hunk.Start += delta;
        }
    }
}
