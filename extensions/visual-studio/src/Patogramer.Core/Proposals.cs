namespace Patogramer.Core;

public enum ChangeStatus { Pending, Applied, Discarded, Failed }

/// <summary>One proposed change, measured against the file as it was when proposed (the baseline).</summary>
/// <param name="document">If it is not text: the whole file, before and after.</param>
public sealed class PendingChange(Change change, string? baseline, DocumentChange? document = null)
{
    private static int nextId = 1;
    private (int Added, int Removed)? counts;
    private Risk? risk;

    public string Id { get; } = $"c{nextId++}";

    public Change Change { get; } = change;

    /// <summary>The file when the change was proposed, or null if it did not exist.</summary>
    public string? Baseline { get; } = baseline;

    public ChangeStatus Status { get; set; } = ChangeStatus.Pending;

    public DocumentChange? Document { get; } = document;

    /// <summary>Its size, if it is not text.</summary>
    public int? Size => (Document?.After ?? Document?.Before)?.Length;

    public string? Error { get; set; }

    /// <summary>Why it is not shown in its file, when it should be.</summary>
    public string? Note { get; set; }

    public string Path => Change.Path;

    public string Action => Change.Action;

    public string? After => Change.Action == "delete" || Document is not null ? null : Change.Content;

    public bool Sensitive => Workspace.IsSensitive(Change.Path);

    public (int Added, int Removed) Counts => counts ??= LineDiff.Count(LineDiff.Compute(Baseline, After));

    /// <summary>How closely it deserves to be looked at.</summary>
    public Risk Risk => risk ??= Risk.Of(Path, Action, Baseline, After);

    public string UnifiedDiff() => LineDiff.Unified(Path, Baseline, After);

    /// <summary>Whether the file changed since the proposal (null: it does not exist).</summary>
    public bool Conflicts(string? current) =>
        current is null || Baseline is null ? (current is null) != (Baseline is null) : Workspace.Hash(current) != Workspace.Hash(Baseline);
}

/// <summary>
/// A conversation of proposals over some files. The baseline is what the editor had; each round is sent the
/// baseline plus the earlier, not discarded, proposals, so refinements build on them; the changes shown are
/// always measured against the baseline.
/// </summary>
public sealed class ProposalConversation
{
    private const int MaxRounds = 10; // the server accepts at most 10 earlier rounds
    private readonly List<Round> rounds = [];
    private readonly OrderedFiles baseline = new();
    private readonly OrderedFiles working = new();

    /// <summary>Those still to be decided that are not text: the model never gets them.</summary>
    private readonly List<DocumentChange> documents = [];
    private Selection? selection;
    private string? focus;

    /// <param name="focus">The open file: what the message is about unless it says otherwise. It is sent first.</param>
    public ProposalConversation(string kind, IReadOnlyList<SourceFile> files, Selection? selection, string? focus = null)
    {
        Kind = kind;
        this.selection = selection;
        this.focus = focus ?? files.FirstOrDefault()?.Path;
        foreach (var file in files)
        {
            baseline.Set(file);
            working.Set(file);
        }
    }

    /// <summary>What rounds said that the developer found no good: the model is not told again.</summary>
    private readonly HashSet<string> bad = [];

    /// <summary>The files before the latest round, to take it back.</summary>
    private IReadOnlyList<SourceFile>? before;

    public string Kind { get; set; }

    public IReadOnlyList<Round> History => rounds;

    public IReadOnlyList<PendingChange> Changes { get; private set; } = [];

    /// <summary>What is sent: the open file first.</summary>
    public IReadOnlyList<SourceFile> Files
    {
        get
        {
            var first = focus is null ? null : working.Get(focus);
            return [.. first is null ? Array.Empty<SourceFile>() : [first], .. working.All.Where(f => f != first)];
        }
    }

    public ProposeRequest Request(string instruction, string? guide = null) => new(instruction, Kind, Files, selection, rounds.Select(r => bad.Contains(r.Summary) ? r with { Summary = "" } : r).ToList(), guide);

    /// <summary>Files the model read by itself: it may change them, so they are now part of the conversation.</summary>
    public void Open(IEnumerable<SourceFile> files)
    {
        foreach (var file in files.Where(f => baseline.Get(f.Path) is null && working.Get(f.Path) is null))
        {
            baseline.Set(file);
            working.Set(file);
        }
    }

    /// <summary>Takes a proposal. Files it does not mention keep their earlier proposed content.</summary>
    public void Accept(string instruction, Proposal proposal)
    {
        before = working.All.ToList();
        foreach (var change in proposal.Changes)
        {
            if (change.Action == "delete")
            {
                working.Remove(change.Path);
            }
            else
            {
                working.Set(new SourceFile(change.Path, change.Content));
            }
        }
        foreach (var document in proposal.Documents)
        {
            documents.RemoveAll(d => Same(d.Path, document.Path));
            documents.Add(document);
        }
        rounds.Add(new Round(instruction, Short(proposal.Summary)));
        if (rounds.Count > MaxRounds)
        {
            rounds.RemoveAt(0);
        }
        Changes = Recompute();
    }

    private static string Short(string summary) => summary.Length > 1000 ? summary.Substring(0, 1000) : summary;

    /// <summary>Whether what a round said is any good.</summary>
    public void Judge(string summary, bool good)
    {
        if (good)
        {
            bad.Remove(Short(summary));
        }
        else
        {
            bad.Add(Short(summary));
        }
    }

    /// <summary>Takes back the latest round: what it proposed and is not decided goes, and what was proposed before it stays.</summary>
    public void TakeBack()
    {
        if (before is null)
        {
            return;
        }
        foreach (var path in Changes.Where(c => c.Status == ChangeStatus.Pending).Select(c => c.Path))
        {
            if (before.FirstOrDefault(f => Same(f.Path, path)) is { } was)
            {
                working.Set(was);
            }
            else
            {
                working.Remove(path);
            }
        }
        before = null;
        rounds.RemoveAt(rounds.Count - 1);
        Changes = Recompute();
    }

    /// <summary>The delicate changes first, and the trivial ones last.</summary>
    public void SortByRisk() => Changes = Risk.Sort(Changes);

    /// <summary>The change was written: the editor now has it.</summary>
    public void MarkApplied(PendingChange pending)
    {
        pending.Status = ChangeStatus.Applied;
        if (pending.Document is not null)
        {
            documents.Remove(pending.Document);
            return;
        }
        if (pending.Action == "delete")
        {
            baseline.Remove(pending.Path);
        }
        else
        {
            baseline.Set(new SourceFile(pending.Path, pending.Change.Content));
        }
    }

    /// <summary>
    /// The developer went through the change block by block in the file: what the file has now is the new
    /// starting point for that file, in later rounds too.
    /// </summary>
    public void Settle(PendingChange pending, string content, bool accepted)
    {
        pending.Status = accepted ? ChangeStatus.Applied : ChangeStatus.Discarded;
        baseline.Set(new SourceFile(pending.Path, content));
        working.Set(new SourceFile(pending.Path, content));
    }

    /// <summary>
    /// A new message: its files as the editor has them now, its selection and its open file replace those of
    /// the earlier message. Of the earlier files only those with undecided changes stay.
    /// </summary>
    public void Follow(IReadOnlyList<SourceFile> files, Selection? newSelection, string? newFocus)
    {
        var known = Known().ToList();
        var undecided = new HashSet<string>(known.Where(Differs), StringComparer.OrdinalIgnoreCase);
        foreach (var path in known)
        {
            if (!undecided.Contains(path) && !files.Any(f => Same(f.Path, path)))
            {
                baseline.Remove(path);
                working.Remove(path);
            }
        }
        foreach (var file in files)
        {
            baseline.Set(file);
            if (!undecided.Contains(file.Path))
            {
                working.Set(file);
            }
        }
        // Refining what is proposed for the same file, with nothing selected now, is still about those lines.
        var refining = newFocus is not null && selection is not null && Same(selection.Path, newFocus) && undecided.Contains(newFocus);
        selection = newSelection ?? (refining ? selection : null);
        focus = newFocus;
    }

    /// <summary>The developer does not want it: later rounds start from the baseline for that file.</summary>
    public void Discard(PendingChange pending)
    {
        pending.Status = ChangeStatus.Discarded;
        if (pending.Document is not null)
        {
            documents.Remove(pending.Document);
            return;
        }
        if (baseline.Get(pending.Path) is { } original)
        {
            working.Set(original);
        }
        else
        {
            working.Remove(pending.Path);
        }
    }

    private static bool Same(string a, string b) => string.Equals(a, b, StringComparison.OrdinalIgnoreCase);

    private IEnumerable<string> Known() => baseline.All.Concat(working.All).Select(f => f.Path).Distinct(StringComparer.OrdinalIgnoreCase);

    private bool Differs(string path) =>
        baseline.Get(path) is not { } before || working.Get(path) is not { } after || Workspace.Hash(before.Content) != Workspace.Hash(after.Content);

    private List<PendingChange> Recompute() =>
        Known().Where(Differs).OrderBy(p => p.ToLowerInvariant(), StringComparer.Ordinal).Select(path =>
        {
            var before = baseline.Get(path);
            var after = working.Get(path);
            var change = after is null
                ? new Change(before!.Path, "delete", "", "")
                : new Change(after.Path, before is null ? "create" : "modify", after.Content, "");
            return new PendingChange(change, before?.Content);
        }).Concat(documents.Select(d => new PendingChange(new Change(d.Path, d.Action, "", ""), null, d))).ToList();

    /// <summary>Files by path (case ignored), in the order they were added.</summary>
    private sealed class OrderedFiles
    {
        private readonly List<SourceFile> files = [];

        public IReadOnlyList<SourceFile> All => files;

        public SourceFile? Get(string path) => files.Find(f => Same(f.Path, path));

        public void Remove(string path) => files.RemoveAll(f => Same(f.Path, path));

        public void Set(SourceFile file)
        {
            var index = files.FindIndex(f => Same(f.Path, file.Path));
            if (index < 0)
            {
                files.Add(file);
            }
            else
            {
                files[index] = file;
            }
        }
    }
}
