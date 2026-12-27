namespace DevFactory.Core;

/// <param name="Content">What the file has now.</param>
/// <param name="Accepted">Whether anything of the proposal was kept.</param>
/// <param name="Original">The file before the proposal was shown in it (null: it did not exist).</param>
public sealed record Settled(PendingChange Pending, string Content, bool Accepted, string? Original);

/// <summary>
/// Shows proposals inside the files: added lines in green, removed lines in red (still in the file until the
/// removal is accepted) and modified lines in yellow. The editor draws <see cref="HunksOf"/>.
/// </summary>
public sealed class InlinePreviews : IDisposable
{
    private readonly IIde ide;
    private readonly Dictionary<string, Preview> previews = new(StringComparer.OrdinalIgnoreCase);
    private int selfEdits;
    private long shown;

    public InlinePreviews(IIde ide)
    {
        this.ide = ide;
        ide.DocumentChanged += OnDocumentChanged;
        ide.DocumentClosed += OnDocumentClosed;
        ide.DocumentSaved += OnDocumentSaved;
    }

    /// <summary>The blocks of a file changed (its path): draw them again.</summary>
    public event Action<string>? Changed;

    /// <summary>Every block of a file was decided.</summary>
    public event Action<Settled>? Settled;

    public Func<bool> SaveAfter { get; set; } = () => false;

    /// <summary>Files of the round, and how many are decided.</summary>
    public Func<(int Decided, int Total)> Progress { get; set; } = () => (0, 0);

    public void Dispose()
    {
        ide.DocumentChanged -= OnDocumentChanged;
        ide.DocumentClosed -= OnDocumentClosed;
        ide.DocumentSaved -= OnDocumentSaved;
    }

    public IReadOnlyList<Hunk> HunksOf(string path) => previews.TryGetValue(path, out var preview) ? preview.Model.Hunks : [];

    /// <summary>Files with blocks to decide.</summary>
    public int FilesShown => previews.Count;

    /// <summary>A file as it is without the changes shown in it to be decided: they are not part of the project yet.</summary>
    public async Task<string?> ReadProjectAsync(string path) => await ide.ReadAsync(path) is { } text ? WithoutUndecided(path, text) : null;

    /// <summary>The open files with changes that are not saved, without those to be decided.</summary>
    public IReadOnlyList<SourceFile> UnsavedProject() => ide.Unsaved().Select(f => f with { Content = WithoutUndecided(f.Path, f.Content) }).ToList();

    private string WithoutUndecided(string path, string text) => previews.TryGetValue(path, out var preview)
        ? Workspace.MatchLineEndings(string.Join("\n", preview.Model.WithoutUndecided(Workspace.Normalize(text).Split('\n'))), text)
        : text;

    public bool IsSensitive(string path) => previews.TryGetValue(path, out var preview) && preview.Pending.Sensitive;

    /// <summary>Blocks left to review for a change, or null if it is not shown in its file.</summary>
    public int? BlocksLeft(PendingChange pending) => previews.Values.FirstOrDefault(p => p.Pending == pending)?.Model.Hunks.Count;

    /// <summary>
    /// Writes the proposal into the file, marked block by block, sensitive files too: nothing reaches the disk until
    /// the developer saves. False if it was not shown (a deleted file).
    /// </summary>
    public async Task<bool> ShowAsync(string root, PendingChange pending, bool focus, bool reveal)
    {
        pending.Note = null;
        if (pending.After is not { } after)
        {
            return false;
        }
        var path = Workspace.ToFull(root, pending.Path);
        if (previews.TryGetValue(path, out var existing))
        {
            if (existing.Pending == pending)
            {
                await RevealAsync(existing, true);
                return true;
            }
            await WithdrawAsync(existing);
        }
        var original = await ide.ReadAsync(path);
        var created = original is null;
        if (created)
        {
            await ide.CreateAsync(path);
            original = "";
        }
        var model = new PreviewModel(original!, after);
        var preview = new Preview(path, pending, model, created, original!, shown++);
        if (model.Done)
        {
            Settled?.Invoke(new Settled(pending, original!, true, created ? null : original));
            return true;
        }
        var text = string.Join("\n", model.PreviewLines) + (Workspace.Normalize(after).EndsWith("\n", StringComparison.Ordinal) ? "\n" : "");
        await EditAsync(() => ide.SetTextAsync(path, Workspace.MatchLineEndings(text, created || !original!.Contains("\n") ? null : original)));
        previews[path] = preview;
        Changed?.Invoke(path);
        if (reveal)
        {
            await RevealAsync(preview, focus);
        }
        return true;
    }

    /// <summary>Asks before touching a sensitive file (CI, settings, dependencies, secrets).</summary>
    public static async Task<bool> ConfirmSensitiveAsync(IIde ide, PendingChange pending) =>
        !pending.Sensitive || await ide.ConfirmAsync(
            T("{0} is a sensitive file (CI, settings, dependencies or secrets).", pending.Path),
            T("Check the diff before applying: a change here affects the build, the deployment or the credentials."),
            T("Apply"));

    /// <summary>Keeps or drops every block left in the file of this change.</summary>
    public async Task DecideChangeAsync(PendingChange pending, bool accept)
    {
        if (previews.Values.FirstOrDefault(p => p.Pending == pending) is { } preview)
        {
            await DecideFileAsync(preview, accept);
        }
    }

    /// <summary>Puts every previewed file back as it was, without settling the changes (a new round replaces them).</summary>
    public async Task WithdrawAllAsync()
    {
        foreach (var preview in previews.Values.ToList())
        {
            await WithdrawAsync(preview);
        }
    }

    public async Task DecideAsync(string path, string id, bool accept)
    {
        if (!previews.TryGetValue(path, out var preview) || preview.Model.Hunks.FirstOrDefault(h => h.Id == id) is not { } hunk)
        {
            return;
        }
        await ApplyAsync(preview, accept ? preview.Model.Accept(id) : preview.Model.Reject(id));
        await AfterDecisionAsync(preview);
        var left = preview.Model.Hunks.Count;
        ide.Announce($"{(accept ? T("Kept") : T("Discarded"))}: {Describe(hunk)}. {(left > 0 ? T("{0} change(s) left in this file.", left) : T("No changes left in this file."))}");
        await NextIfDecidedAsync(path);
    }

    public async Task DecideAllAsync(string path, bool accept)
    {
        if (previews.TryGetValue(path, out var preview))
        {
            await DecideFileAsync(preview, accept);
            await NextIfDecidedAsync(path);
        }
    }

    private Task NextIfDecidedAsync(string path) => previews.ContainsKey(path) ? Task.CompletedTask : NextFileAsync(path);

    /// <summary>Opens the next file with changes to decide, after this one (the open one by default).</summary>
    public async Task NextFileAsync(string? path = null)
    {
        path ??= ide.Active?.Path ?? "";
        var order = previews.TryGetValue(path, out var here) ? here.Order : -1;
        var others = previews.Values.Where(p => p != here).OrderBy(p => p.Order).ToList();
        if ((others.FirstOrDefault(p => p.Order > order) ?? others.FirstOrDefault()) is { } next)
        {
            await RevealAsync(next, true);
            ide.Announce(T("Next file: {0}", next.Pending.Path));
        }
    }

    /// <summary>Ctrl+S in a file with undecided changes: decides first, so a mix of old and new lines is not saved.</summary>
    public async Task SaveReviewedAsync(string path)
    {
        if (!previews.TryGetValue(path, out var preview))
        {
            await ide.SaveAsync(path);
            return;
        }
        var chosen = await ide.ChooseAsync(
            T("{0} still has {1} change(s) to decide.", preview.Pending.Path, preview.Model.Hunks.Count),
            T("Saving now would write a mix of the old and the new lines. Cancel goes back to the review without saving."),
            T("Keep all and save"), T("Discard all and save"));
        if (chosen is { } answer)
        {
            await DecideAndSaveAsync(preview, answer == 0);
        }
    }

    private async Task DecideAndSaveAsync(Preview preview, bool accept)
    {
        if (!previews.TryGetValue(preview.Path, out var now) || now != preview)
        {
            return; // decided meanwhile
        }
        await DecideFileAsync(preview, accept);
        if (accept || !preview.Created)
        {
            await ide.SaveAsync(preview.Path);
        }
        await NextIfDecidedAsync(preview.Path);
    }

    /// <summary>It was saved some other way (Save All, a build): says so and offers to put it right.</summary>
    private async void OnDocumentSaved(string path)
    {
        try
        {
            if (selfEdits == 0 && previews.TryGetValue(path, out var preview) && !preview.Warned)
            {
                preview.Warned = true;
                if (await ide.NoticeAsync(
                    T("{0} was saved with {1} change(s) to decide: on disk it mixes the old and the new lines.", preview.Pending.Path, preview.Model.Hunks.Count),
                    T("Keep all and save"), warning: true))
                {
                    await DecideAndSaveAsync(preview, true);
                }
            }
        }
        catch (Exception ex)
        {
            ide.Announce(ex.Message); // nobody awaits this: it must not end Visual Studio
        }
    }

    private async Task DecideFileAsync(Preview preview, bool accept)
    {
        await DecideEveryAsync(preview, accept);
        await AfterDecisionAsync(preview);
        ide.Announce(accept ? T("Kept every change in the file.") : T("Discarded every change in the file."));
    }

    /// <summary>Decides the block under the caret, or else the next one below it, or else the first.</summary>
    public async Task DecideAtCaretAsync(bool accept)
    {
        if (ide.Active is not { } editor || HunksOf(editor.Path) is not { Count: > 0 } hunks)
        {
            return;
        }
        var line = editor.CaretLine;
        var hunk = hunks.FirstOrDefault(h => h.Contains(line)) ?? hunks.FirstOrDefault(h => h.Start >= line) ?? hunks[0];
        await DecideAsync(editor.Path, hunk.Id, accept);
        if (HunksOf(editor.Path).Count > 0)
        {
            await MoveAsync(0);
        }
    }

    /// <summary>Moves the caret to the next (1) or previous (-1) block, or to the nearest one (0).</summary>
    public async Task MoveAsync(int direction)
    {
        if (ide.Active is not { } editor || HunksOf(editor.Path) is not { Count: > 0 } hunks)
        {
            return;
        }
        var line = editor.CaretLine;
        var target = direction > 0 ? hunks.FirstOrDefault(h => h.Start > line) ?? hunks[0]
            : direction < 0 ? hunks.LastOrDefault(h => h.Start < line) ?? hunks[hunks.Count - 1]
            : hunks.FirstOrDefault(h => h.Start >= line) ?? hunks[hunks.Count - 1];
        await ide.ShowAsync(editor.Path, target.Start, focus: true);
        if (direction != 0)
        {
            ide.Announce($"{T("Change {0} of {1}", hunks.ToList().IndexOf(target) + 1, hunks.Count)}. {Spoken(target)}. {T("Alt+Y keeps it, Alt+N discards it.")}");
        }
    }

    /// <summary>"+2 lines added", "−1 line removed", "~3 lines changed".</summary>
    public static string Describe(Hunk hunk) => hunk.Kind switch
    {
        HunkKind.Add => T("+{0} line(s) added", hunk.NewLines.Count),
        HunkKind.Delete => T("−{0} line(s) removed", hunk.OldLines.Count),
        _ => T("~{0} line(s) changed", hunk.NewLines.Count),
    };

    /// <summary>What a screen reader says about a block: the colors and the "was:" text are not read aloud.</summary>
    public static string Spoken(Hunk hunk)
    {
        static string First(IReadOnlyList<string> lines)
        {
            var line = (lines.FirstOrDefault(l => l.Trim().Length > 0) ?? "").Trim();
            return line.Length > 80 ? line.Substring(0, 80) : line;
        }
        return hunk.Kind == HunkKind.Modify
            ? T("{0}: now {1}; was {2}", Describe(hunk), First(hunk.NewLines), First(hunk.OldLines))
            : T("{0}: {1}", Describe(hunk), First(hunk.Kind == HunkKind.Add ? hunk.NewLines : hunk.OldLines));
    }

    /// <summary>"+1 −2 ~3": how many blocks of each kind.</summary>
    public static string Summary(IReadOnlyList<Hunk> hunks) =>
        string.Join(" ", new[] { ("+", HunkKind.Add), ("−", HunkKind.Delete), ("~", HunkKind.Modify) }
            .Select(k => (k.Item1, Count: hunks.Count(h => h.Kind == k.Item2))).Where(k => k.Count > 0).Select(k => $"{k.Item1}{k.Count}"));

    // --- Internals ---------------------------------------------------------------------------------
    private async Task EditAsync(Func<Task> edit)
    {
        selfEdits++;
        try
        {
            await edit();
        }
        finally
        {
            selfEdits--;
        }
    }

    private Task ApplyAsync(Preview preview, LineEdit? edit) => edit is null ? Task.CompletedTask : EditAsync(() => ide.ReplaceLinesAsync(preview.Path, edit));

    /// <summary>From the bottom up, so the blocks above keep their lines.</summary>
    private async Task DecideEveryAsync(Preview preview, bool accept)
    {
        foreach (var hunk in preview.Model.Hunks.Reverse().ToList())
        {
            await ApplyAsync(preview, accept ? preview.Model.Accept(hunk.Id) : preview.Model.Reject(hunk.Id));
        }
    }

    private async Task AfterDecisionAsync(Preview preview)
    {
        if (preview.Model.Done && previews.TryGetValue(preview.Path, out var current) && current == preview)
        {
            await FinishAsync(preview);
        }
        else
        {
            Changed?.Invoke(preview.Path);
        }
    }

    private async Task FinishAsync(Preview preview)
    {
        previews.Remove(preview.Path);
        Changed?.Invoke(preview.Path);
        var content = await ide.ReadAsync(preview.Path) ?? "";
        var accepted = Workspace.Normalize(content) != Workspace.Normalize(preview.Original);
        if (preview.Created && !accepted)
        {
            await EditAsync(() => ide.DeleteAsync(preview.Path));
            Settled?.Invoke(new Settled(preview.Pending, "", false, null));
            return;
        }
        if (accepted && SaveAfter())
        {
            await ide.SaveAsync(preview.Path);
        }
        Settled?.Invoke(new Settled(preview.Pending, content, accepted, preview.Created ? null : preview.Original));
    }

    private async Task WithdrawAsync(Preview preview)
    {
        await DecideEveryAsync(preview, accept: false);
        previews.Remove(preview.Path);
        if (preview.Created && string.IsNullOrEmpty(await ide.ReadAsync(preview.Path)))
        {
            await EditAsync(() => ide.DeleteAsync(preview.Path));
        }
        Changed?.Invoke(preview.Path);
    }

    private Task RevealAsync(Preview preview, bool focus) => ide.ShowAsync(preview.Path, preview.Model.Hunks.FirstOrDefault()?.Start ?? 0, focus);

    /// <summary>The developer typed (or undid) in a previewed file: blocks follow their lines.</summary>
    private async void OnDocumentChanged(string path, IReadOnlyList<TextEdit> edits)
    {
        if (selfEdits > 0 || !previews.TryGetValue(path, out var preview))
        {
            return;
        }
        foreach (var edit in edits.OrderByDescending(e => e.StartLine).ThenByDescending(e => e.StartChar))
        {
            preview.Model.ExternalChange(edit);
        }
        await Task.Yield(); // out of the editor's own event: settling may save or delete the file
        try
        {
            await AfterDecisionAsync(preview);
        }
        catch (Exception ex)
        {
            ide.Announce(ex.Message); // nobody awaits this: it must not end Visual Studio
        }
    }

    private void OnDocumentClosed(string path)
    {
        if (previews.Remove(path))
        {
            Changed?.Invoke(path); // its change stays pending in the panel
        }
    }

    /// <param name="Created">The file did not exist: rejecting everything removes it again.</param>
    private sealed record Preview(string Path, PendingChange Pending, PreviewModel Model, bool Created, string Original, long Order)
    {
        /// <summary>The developer knows it was saved half decided.</summary>
        public bool Warned { get; set; }
    }
}
