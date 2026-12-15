namespace DevFactory.Core;

public enum ChangeStatus { Pending, Applied, Discarded, Failed }

/// <summary>One proposed change, measured against the file as it is on disk (the baseline).</summary>
public sealed class PendingChange(Change change, string? baseline)
{
    public Change Change { get; } = change;

    public string Path => Change.Path;

    public string Action => Change.Action;

    /// <summary>The file on disk when the change was proposed, or null if it did not exist.</summary>
    public string? Baseline { get; } = baseline;

    public ChangeStatus Status { get; set; } = ChangeStatus.Pending;

    public bool IsSensitive => Workspace.IsSensitive(Change.Path);

    public string? After => Change.Action == "delete" ? null : Change.Content;

    public IReadOnlyList<DiffLine> Diff() => DiffText.Compute(Change.Path, Baseline, After);

    /// <summary>
    /// Whether the file changed since the proposal was made (edited by hand, or another proposal applied).
    /// <paramref name="current"/> is null when the file does not exist.
    /// </summary>
    public bool Conflicts(string? current)
    {
        if (current is null || Baseline is null)
        {
            return (current is null) != (Baseline is null);
        }
        return Workspace.Hash(current) != Workspace.Hash(Baseline);
    }
}

/// <summary>
/// A conversation of proposals over some files. The baseline is what is on disk; each round is sent
/// the baseline plus the earlier, not discarded, proposals, so refinements build on them; the
/// changes shown are always measured against the baseline.
/// </summary>
public sealed class ProposalConversation
{
    private readonly List<Round> history = [];
    private readonly Dictionary<string, string> baseline;
    private readonly Dictionary<string, string> working;

    public ProposalConversation(string kind, IReadOnlyList<SourceFile> files, Selection? selection)
    {
        Kind = kind;
        Selection = selection;
        baseline = files.ToDictionary(f => f.Path, f => f.Content, StringComparer.OrdinalIgnoreCase);
        working = new Dictionary<string, string>(baseline, StringComparer.OrdinalIgnoreCase);
    }

    public string Kind { get; }

    public Selection? Selection { get; }

    public IReadOnlyList<Round> History => history;

    public IReadOnlyList<PendingChange> Changes { get; private set; } = [];

    public IReadOnlyList<SourceFile> Files => working.Select(kv => new SourceFile(kv.Key, kv.Value)).ToList();

    public ProposeRequest Request(string instruction) => new(instruction, Kind, Files, Selection, history.ToList());

    /// <summary>Takes a proposal. Files it does not mention keep their earlier proposed content.</summary>
    public void Accept(string instruction, Proposal proposal)
    {
        foreach (var change in proposal.Changes)
        {
            if (change.Action == "delete")
            {
                working.Remove(change.Path);
            }
            else
            {
                working[change.Path] = change.Content;
            }
        }
        history.Add(new Round(instruction, proposal.Summary.Length > 1000 ? proposal.Summary[..1000] : proposal.Summary));
        Changes = Recompute();
    }

    /// <summary>The change was written: the disk now has it.</summary>
    public void MarkApplied(PendingChange pending)
    {
        pending.Status = ChangeStatus.Applied;
        if (pending.Action == "delete")
        {
            baseline.Remove(pending.Path);
        }
        else
        {
            baseline[pending.Path] = pending.Change.Content;
        }
    }

    /// <summary>The developer does not want it: later rounds start from the baseline for that file.</summary>
    public void Discard(PendingChange pending)
    {
        pending.Status = ChangeStatus.Discarded;
        if (baseline.TryGetValue(pending.Path, out var original))
        {
            working[pending.Path] = original;
        }
        else
        {
            working.Remove(pending.Path);
        }
    }

    private List<PendingChange> Recompute()
    {
        var changes = new List<PendingChange>();
        foreach (var path in working.Keys.Union(baseline.Keys, StringComparer.OrdinalIgnoreCase).Order(StringComparer.OrdinalIgnoreCase))
        {
            var before = baseline.GetValueOrDefault(path);
            var after = working.GetValueOrDefault(path);
            if (before is not null && after is not null && Workspace.Hash(before) == Workspace.Hash(after))
            {
                continue;
            }
            var change = after is null
                ? new Change(path, "delete", "", "")
                : new Change(path, before is null ? "create" : "modify", after, "");
            changes.Add(new PendingChange(change, before));
        }
        return changes;
    }
}
