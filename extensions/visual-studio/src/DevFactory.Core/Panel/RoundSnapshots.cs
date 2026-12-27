namespace DevFactory.Core;

/// <summary>What the files of each proposal round were before it, to put them back ("Undo this round").</summary>
public sealed class RoundSnapshots(IIde ide)
{
    private readonly Dictionary<string, List<Before>> rounds = [];

    /// <summary>Keeps a file's content the first time the round changes it (null: the round created it).</summary>
    public void Remember(string? entryId, string root, string relative, string? before)
    {
        if (entryId is null)
        {
            return;
        }
        if (!rounds.TryGetValue(entryId, out var files))
        {
            rounds[entryId] = files = [];
        }
        if (!files.Any(f => string.Equals(f.Relative, relative, StringComparison.OrdinalIgnoreCase)))
        {
            files.Add(new Before(root, relative, before));
        }
    }

    public bool Has(string entryId) => rounds.ContainsKey(entryId);

    public void Clear() => rounds.Clear();

    public async Task<bool> ConfirmAsync(string entryId) =>
        rounds.TryGetValue(entryId, out var files) && await ide.ConfirmAsync(
            T("Undo this round? {0} file(s) go back to how they were before it.", files.Count),
            string.Join("\n", files.Select(f => f.Relative)),
            T("Undo the round"));

    /// <summary>Puts back every file of the round (files it created are deleted). Returns how many.</summary>
    public async Task<int> UndoAsync(string entryId)
    {
        var files = rounds[entryId];
        foreach (var file in files)
        {
            var path = Workspace.ToFull(file.Root, file.Relative);
            var exists = await ide.ReadAsync(path) is not null;
            if (file.Content is null)
            {
                if (exists)
                {
                    await ide.DeleteAsync(path);
                }
                continue;
            }
            if (!exists)
            {
                await ide.CreateAsync(path);
            }
            await ide.SetTextAsync(path, file.Content);
        }
        rounds.Remove(entryId);
        return files.Count;
    }

    private sealed record Before(string Root, string Relative, string? Content);
}
