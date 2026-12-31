namespace Patogramer.Core;

/// <summary>
/// What the files of each proposal round were before it, to put them back ("Undo this round"), also after closing
/// Visual Studio: they are kept on this computer, with the extension's data.
/// </summary>
public sealed class RoundSnapshots(IIde ide, string folder)
{
    private const int Keep = 60;
    private static readonly TimeSpan Life = TimeSpan.FromDays(30);
    private FileStore<List<FileBefore>> rounds = new(folder, Keep, Life);

    /// <summary>Another solution: its own rounds.</summary>
    public void Use(string otherFolder) => rounds = new(otherFolder, Keep, Life);

    /// <summary>Keeps a file's content the first time the round changes it (null: the round created it, or deleted it).</summary>
    public void Remember(string entryId, string root, string relative, string? before, string? after)
    {
        var files = rounds.Load(entryId) ?? [];
        var known = files.FindIndex(f => string.Equals(f.Relative, relative, StringComparison.OrdinalIgnoreCase));
        if (known >= 0)
        {
            files[known] = files[known] with { After = after };
        }
        else
        {
            files.Add(new FileBefore(root, relative, before, after));
        }
        rounds.Save(entryId, files);
    }

    /// <summary>The same, for a file that is not text.</summary>
    public void Remember(string entryId, string root, DocumentChange document)
    {
        var files = rounds.Load(entryId) ?? [];
        files.Add(new FileBefore(root, document.Path, ToText(document.Before), ToText(document.After), true));
        rounds.Save(entryId, files);
    }

    private static string? ToText(byte[]? bytes) => bytes is null ? null : Convert.ToBase64String(bytes);

    private static byte[]? ToBytes(string? text) => text is null ? null : Convert.FromBase64String(text);

    public bool Has(string entryId) => rounds.Has(entryId);

    public void Clear() => rounds.Clear();

    /// <summary>What undoing a file would do now.</summary>
    private async Task<Undo> PrepareAsync(FileBefore file)
    {
        var path = Workspace.ToFull(file.Root, file.Relative);
        if (file.Whole)
        {
            var current = Documents.Read(path);
            var untouched = Documents.Same(current, ToBytes(file.After)) || Documents.Same(current, ToBytes(file.Before));
            return new Undo(path, file, null, file.Before, untouched ? "" : T(" (you changed the same lines later: that is LOST)"));
        }
        var now = await ide.ReadAsync(path);
        if (Same(now, file.After) || Same(now, file.Before))
        {
            return new Undo(path, file, now, file.Before, "");
        }
        var merged = now is not null && file.Before is not null && file.After is not null ? await WorkCopy.MergeAsync(now, file.After, file.Before) : null;
        return new Undo(path, file, now, merged ?? file.Before, merged is null ? T(" (you changed the same lines later: that is LOST)") : T(" (your later changes stay)"));
    }

    private static bool Same(string? a, string? b) => (a is null) == (b is null) && Workspace.Normalize(a ?? "") == Workspace.Normalize(b ?? "");

    /// <summary>
    /// Puts back every file of the round (files it created are deleted). Returns how many, or null if there is
    /// nothing to undo or the developer said no.
    /// </summary>
    public async Task<int?> UndoAsync(string entryId)
    {
        var files = new List<Undo>();
        foreach (var file in rounds.Load(entryId) ?? [])
        {
            files.Add(await PrepareAsync(file));
        }
        if (files.Count == 0 || !await ide.ConfirmAsync(
            T("Undo this round? {0} file(s) go back to how they were before it.", files.Count), string.Join("\n", files.Select(f => f.File.Relative + f.Later)), T("Undo the round")))
        {
            return null;
        }
        foreach (var (path, file, now, wanted, _) in files.OrderByDescending(f => f.File.Whole)) // those another program may have open, first
        {
            if (file.Whole)
            {
                Documents.Write(path, file.Relative, ToBytes(wanted));
                continue;
            }
            if (wanted is null)
            {
                if (now is not null)
                {
                    await ide.DeleteAsync(path);
                }
                continue;
            }
            if (now is null)
            {
                await ide.CreateAsync(path);
            }
            await ide.SetTextAsync(path, Workspace.MatchLineEndings(wanted, now ?? wanted));
        }
        rounds.Remove(entryId);
        return files.Count;
    }

    /// <param name="Before">Null: the round created the file.</param>
    /// <param name="After">As the round left it. Null: it deleted the file.</param>
    /// <param name="Whole">Both are bytes, in base64: it is not text.</param>
    private sealed record FileBefore(string Root, string Relative, string? Before, string? After, bool Whole = false);

    /// <param name="Wanted">What the file will have.</param>
    /// <param name="Later">What happens to what was changed after the round, if anything was.</param>
    private sealed record Undo(string Path, FileBefore File, string? Now, string? Wanted, string Later);
}
