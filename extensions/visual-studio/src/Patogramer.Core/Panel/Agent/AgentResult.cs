namespace Patogramer.Core;

/// <summary>What the agent leaves: the changes for the developer to decide, and how sure they can be of them.</summary>
/// <param name="Files">The files as the developer has them now; <paramref name="Changes"/>, as the agent leaves them.</param>
/// <param name="Sound">The check passes. Without one, nothing says that it works: the developer decides.</param>
/// <param name="Failure">It stopped half way: there may be changes all the same.</param>
public sealed record AgentResult(string Summary, IReadOnlyList<SourceFile> Files, IReadOnlyList<WantedFile> Changes, bool Sound, int Tokens, Exception? Failure, AgentReport? Report = null)
{
    /// <summary>What it leaves that is not text, over what the developer has now.</summary>
    public IReadOnlyList<DocumentChange> Documents { get; init; } = [];
}

/// <summary>Puts what the agent changed in its copy over the files as they are now.</summary>
internal static class AgentChanges
{
    /// <summary>The changes, over the files as the developer has them now (they may have gone on working meanwhile).</summary>
    public static async Task<AgentResult> CollectAsync(InlinePreviews previews, string root, WorkCopy copy, string summary, bool sound, int tokens, Exception? failure, Tried? tried = null)
    {
        var (changes, made, skipped) = await copy.ChangesAsync();
        var files = new List<SourceFile>();
        var wanted = new List<WantedFile>();
        var clashes = new List<string>();
        foreach (var change in changes)
        {
            var current = await previews.ReadProjectAsync(Workspace.ToFull(root, change.Path));
            if (current is not null)
            {
                files.Add(new SourceFile(change.Path, current));
            }
            var (content, clash) = await MergeAsync(current, change);
            wanted.Add(new WantedFile(change.Path, content));
            if (clash)
            {
                clashes.Add(change.Path);
            }
        }
        var documents = new List<DocumentChange>();
        foreach (var document in made)
        {
            var current = Documents.Read(Workspace.ToFull(root, document.Path));
            if (Documents.Same(current, document.After))
            {
                continue; // the developer already has it
            }
            if (!Documents.Same(current, document.Before))
            {
                clashes.Add(document.Path);
            }
            documents.Add(document with { Before = current });
        }
        string[] notes = [summary, string.Join(" ", tried?.Checks().Select(c => c.Text) ?? []), .. AgentReport.NotesOf(clashes, skipped)];
        return new AgentResult(
            string.Join("\n\n", notes.Where(n => n.Length > 0)), files, wanted, sound && clashes.Count == 0, tokens, failure,
            tried is null ? null : AgentReport.Of(tried, changes, clashes, skipped, documents)) { Documents = documents };
    }

    /// <summary>A change of the agent over the file as it is now. <c>Clash</c>: both touch the same lines, and the agent's stay.</summary>
    public static async Task<(string? Content, bool Clash)> MergeAsync(string? current, WorkChange change)
    {
        if ((current is null ? null : Workspace.Normalize(current).TrimStart('\uFEFF')) == change.Before)
        {
            return (change.After, false);
        }
        var merged = current is not null && change.Before is not null && change.After is not null ? await WorkCopy.MergeAsync(current, change.Before, change.After) : null;
        return (merged ?? change.After, merged is null);
    }
}
