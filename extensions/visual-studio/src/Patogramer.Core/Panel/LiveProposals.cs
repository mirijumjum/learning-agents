namespace Patogramer.Core;

/// <summary>The live proposal of a chat: the one that can still be decided and refined.</summary>
public sealed class LiveProposal(ProposalConversation conversation, string root, string thread, long number, int round)
{
    public ProposalConversation Conversation { get; } = conversation;

    public string Root { get; } = root;

    public string Thread { get; } = thread;

    /// <summary>Numbers the conversations and their rounds, to know which proposal of the chat is the live one.</summary>
    public long Number { get; } = number;

    public int Round { get; set; } = round;

    /// <summary>The message of the chat that shows the current round.</summary>
    public string Entry { get; set; } = "";

    /// <summary>What goes back to the files when its chat is opened again.</summary>
    public IReadOnlyList<PendingChange> Hidden { get; set; } = [];

    /// <summary>It arrived while another chat was open.</summary>
    public bool Unseen { get; set; }

    public IReadOnlyList<PendingChange> Changes => Conversation.Changes;

    public IReadOnlyList<PendingChange> Undecided => Changes.Where(c => c.Status == ChangeStatus.Pending).ToList();
}

/// <param name="Active">The file the developer had open.</param>
/// <param name="How">review, auto or diff (see ClientSettings.ProposalMode).</param>
/// <param name="Tokens">Shown in the message; the agent has them in its own.</param>
public sealed record NewProposal(
    ProposalConversation Conversation, string Instruction, Proposal Proposal, string Root, string? Active, IReadOnlyList<string> Looked, string How, int? Tokens = null);

/// <summary>
/// The changes proposed in each chat: shown in the files block by block, written at once or only listed, and kept or
/// discarded. Each chat has its own; only those of the open one are in the files.
/// </summary>
public sealed class LiveProposals : IDisposable
{
    private readonly Controller host;
    private readonly Dictionary<string, LiveProposal> live = [];

    /// <summary>Moving proposals in and out of the files, one at a time.</summary>
    private readonly SemaphoreSlim moving = new(1, 1);
    private long lastNumber = DateTime.UtcNow.Ticks / 10_000;

    public LiveProposals(Controller host, string folder)
    {
        this.host = host;
        Snapshots = new RoundSnapshots(host.Ide, folder);
        Previews = new InlinePreviews(host.Ide)
        {
            SaveAfter = () => host.Settings.SaveAfterApply,
            Progress = () => (Changes.Count(c => c.Status != ChangeStatus.Pending), Changes.Count),
        };
        Previews.Changed += _ => host.Notify();
        Previews.Settled += OnSettled;
    }

    public InlinePreviews Previews { get; }

    public RoundSnapshots Snapshots { get; }

    /// <summary>That of the open chat.</summary>
    public LiveProposal? Current => Of(host.History.Current.Id);

    public IReadOnlyList<PendingChange> Changes => Current?.Changes ?? [];

    /// <summary>How many blocks of the open chat's proposal are still shown in files.</summary>
    public int BlocksLeft => Changes.Sum(c => Previews.BlocksLeft(c) ?? 0);

    private IIde Ide => host.Ide;

    public void Dispose() => Previews.Dispose();

    public LiveProposal? Of(string thread) => live.TryGetValue(thread, out var found) ? found : null;

    private (LiveProposal Live, PendingChange Change)? Find(string id) =>
        live.Values.SelectMany(l => l.Changes.Where(c => c.Id == id).Select(c => ((LiveProposal, PendingChange)?)(l, c))).FirstOrDefault();

    private (LiveProposal Live, PendingChange Change)? FindPending(string id) => Find(id) is { Change.Status: ChangeStatus.Pending } found ? found : null;

    private bool IsOpen(string thread) => thread == host.History.Current.Id;

    private async Task InOrderAsync(Func<Task> action)
    {
        await moving.WaitAsync();
        try
        {
            await action();
        }
        finally
        {
            moving.Release();
        }
    }

    // --- In and out of the files ------------------------------------------------------------------------
    /// <summary>Takes out of the files what is proposed there, remembering it for <see cref="ShowAgainAsync"/>.</summary>
    public Task WithdrawAsync() => InOrderAsync(TakeOutAsync);

    private async Task TakeOutAsync()
    {
        foreach (var one in live.Values)
        {
            var shown = one.Changes.Where(c => Previews.BlocksLeft(c) is not null).ToList();
            one.Hidden = shown.Count > 0 ? shown : one.Hidden;
        }
        await Previews.WithdrawAllAsync();
    }

    /// <summary>Puts back in the files what was withdrawn from a chat, if it is the open one.</summary>
    public Task ShowAgainAsync(string thread) => InOrderAsync(() => Of(thread) is { } one && IsOpen(thread) ? PutBackAsync(one) : Task.CompletedTask);

    private async Task PutBackAsync(LiveProposal one)
    {
        var hidden = one.Hidden.Where(c => c.Status == ChangeStatus.Pending).ToList();
        one.Hidden = [];
        for (var i = 0; i < hidden.Count; i++)
        {
            await ShowQuietlyAsync(one, hidden[i], reveal: one.Unseen && i == 0);
        }
        one.Unseen = false;
    }

    /// <summary>Another chat was opened: its changes go to the files, instead of those of the one before.</summary>
    public Task ChatOpenedAsync() => InOrderAsync(async () =>
    {
        await TakeOutAsync();
        if (Current is { } one)
        {
            await PutBackAsync(one);
        }
        host.Notify();
    });

    /// <summary>Forgets the proposal of a chat, or of all of them.</summary>
    public async Task DropAsync(string? thread = null)
    {
        await WithdrawAsync();
        if (thread is null)
        {
            live.Clear();
        }
        else
        {
            live.Remove(thread);
        }
        await ChatOpenedAsync();
    }

    /// <summary>Takes back the latest round of a chat, which is going to be asked again. What was undecided before it stays.</summary>
    public async Task TakeBackAsync(string thread)
    {
        await WithdrawAsync();
        if (Of(thread) is not { } one
            || host.History.Get(thread)?.Entries.FirstOrDefault(e => e.Kind == "proposal" && e.Conversation == one.Number && e.Round == one.Round - 1) is not { } earlier)
        {
            live.Remove(thread);
            return;
        }
        one.Conversation.TakeBack();
        one.Round--;
        one.Entry = earlier.Id;
        one.Hidden = one.Hidden.Count > 0 ? one.Undecided : [];
    }

    /// <summary>Shows a change in its file without asking anything; if it cannot, the panel says why and the rest go on.</summary>
    private async Task<bool> ShowQuietlyAsync(LiveProposal one, PendingChange pending, bool reveal)
    {
        if (pending.Document is not null)
        {
            return false; // it is decided in the panel
        }
        try
        {
            return await Previews.ShowAsync(one.Root, pending, focus: false, reveal);
        }
        catch (Exception ex)
        {
            pending.Note = T("Could not be shown in the file: {0}", ex.Message);
            return false;
        }
    }

    // --- A new proposal -----------------------------------------------------------------------------------
    /// <summary>A file the model takes for new but is there, and it never saw whole: writing it would lose what it has.</summary>
    public async Task<string?> OverwrittenAsync(string root, Proposal proposal, IReadOnlyList<SourceFile> seen)
    {
        foreach (var change in proposal.Changes.Where(c => c.Action == "create" && !seen.Any(f => Workspace.SamePath(f.Path, c.Path))))
        {
            string full;
            try
            {
                full = Workspace.ToFull(root, change.Path);
            }
            catch (InvalidOperationException)
            {
                continue; // outside the repository: it says so when it is applied
            }
            if (await Ide.ReadAsync(full) is not null)
            {
                return change.Path;
            }
        }
        return null;
    }

    /// <summary>Makes a proposal the live one of its chat, and shows it: in the files, written at once or only listed.</summary>
    public async Task PresentAsync(ChatTask task, NewProposal what)
    {
        if (task.History != host.History)
        {
            return; // another solution was opened meanwhile
        }
        var before = Of(task.Thread);
        var refines = before?.Conversation == what.Conversation;
        if (before is { Undecided: { Count: > 0 } left } && !refines && !Workspace.SamePath(before.Root, what.Root))
        {
            task.Reply(Entry.Note(T("Withdrawn without deciding: {0} (from another repository).", string.Join(", ", left.Select(c => c.Path)))));
        }
        what.Conversation.Accept(what.Instruction, what.Proposal);
        if (host.Settings.RiskFirst)
        {
            what.Conversation.SortByRisk();
        }
        var one = new LiveProposal(what.Conversation, what.Root, task.Thread, refines ? before!.Number : ++lastNumber, refines ? before!.Round + 1 : 1) { Unseen = !IsOpen(task.Thread) };
        one.Entry = task.Reply(new Entry
        {
            Role = "assistant",
            Kind = "proposal",
            Summary = what.Proposal.Summary,
            Conversation = one.Number,
            Round = one.Round,
            Files = Entry.Changes(one.Changes.Select(c => new FileChange(c.Path, c.Action, c.Counts.Added, c.Counts.Removed, c.Size))),
            Looked = what.Looked.Count > 0 ? what.Looked : null,
            Tokens = what.Tokens is > 0 ? what.Tokens : null,
        }).Id;
        live[task.Thread] = one;
        var conflicted = one.Changes.Where(c => c.Baseline is not null && Conflicts.In(c.Baseline).Count > 0).ToList();
        var unresolved = conflicted.Where(c => Conflicts.HasMarks(c.After ?? "")).Select(c => c.Path).ToList();
        if (unresolved.Count > 0)
        {
            task.Reply(Entry.Note(T("Careful: there are still conflict marks in {0}. Write another message to finish it, or do it by hand.", string.Join(", ", unresolved))));
        }
        else if (conflicted.Count > 0 && one.Round == 1)
        {
            task.Reply(Entry.Note(T("When you have decided, save {0} and stage it (git add): that is how Git knows the conflict is resolved.", string.Join(", ", conflicted.Select(c => c.Path)))));
        }
        if (one.Changes.Count == 0)
        {
            task.Say(T("No changes proposed."));
        }
        else if (what.How == "auto" && unresolved.Count == 0)
        {
            await WriteAtOnceAsync(task, one);
        }
        else
        {
            await InOrderAsync(() => ShowNewAsync(task, one, what.How == "auto" ? what with { How = "review" } : what));
        }
    }

    private async Task WriteAtOnceAsync(ChatTask task, LiveProposal one)
    {
        foreach (var pending in one.Changes.Where(c => c is { Action: not "delete", Sensitive: false }).ToList())
        {
            await ApplyAsync(pending.Id);
        }
        // Never written without the developer: it waits in the file, block by block.
        one.Hidden = one.Changes.Where(c => c is { Action: not "delete", Sensitive: true }).ToList();
        one.Unseen = true;
        await ShowAgainAsync(one.Thread);
        int applied = one.Changes.Count(c => c.Status == ChangeStatus.Applied), left = one.Undecided.Count;
        task.Say(left > 0
            ? T("Accepted automatically in {0} file(s); {1} left for you to decide (sensitive or deleted files, or ones you said no to).", applied, left)
            : T("Accepted automatically in {0} file(s). Ctrl+Z undoes it in each file.", applied));
        RoundDecided(one);
    }

    private async Task ShowNewAsync(ChatTask task, LiveProposal one, NewProposal what)
    {
        var visible = 0;
        if (what.How == "review")
        {
            // Go to the open file's change, else to one of this round; those still undecided from before come last.
            int Rank(PendingChange c) => c.Path == what.Active ? 0 : what.Proposal.Changes.Any(p => Workspace.SamePath(p.Path, c.Path)) ? 1 : 2;
            var sorted = one.Changes.OrderBy(Rank).ToList();
            if (!IsOpen(one.Thread))
            {
                one.Hidden = sorted; // in the files when its chat is opened
                task.Say(T("{0} file(s) with changes to decide.", one.Changes.Count));
                return;
            }
            foreach (var pending in sorted)
            {
                if (await ShowQuietlyAsync(one, pending, reveal: visible == 0))
                {
                    visible++;
                }
            }
            if (visible == 0 && one.Undecided.FirstOrDefault(c => c.Document is null) is { } first)
            {
                await ShowDiffAsync(first.Id); // nothing can go in the files (deleted ones): still show something
            }
        }
        if (one.Changes.All(c => c.Document is not null))
        {
            task.Say(T("{0} file(s) to decide: open them from here, and keep or discard each one.", one.Changes.Count));
            return;
        }
        task.Say(visible > 0
            ? T("The changes are in the file: green is added, red is removed, yellow is changed. Keep or discard each one there (Alt+Y / Alt+N), or everything here.")
            : T("{0} file(s) with changes. Check the diff and apply what you want; write another instruction to refine it.", one.Changes.Count));
    }

    // --- Deciding ---------------------------------------------------------------------------------------------
    /// <summary>Every block of a file was decided in the editor.</summary>
    private void OnSettled(Settled settled)
    {
        var pending = settled.Pending;
        if (Find(pending.Id) is not var (one, _))
        {
            return;
        }
        if (settled.Accepted)
        {
            Keep(one, pending.Path, settled.Original, settled.Content);
        }
        if (pending.Action == "create" && !settled.Accepted)
        {
            one.Conversation.Discard(pending);
        }
        else
        {
            one.Conversation.Settle(pending, settled.Content, settled.Accepted);
        }
        host.Tasks.Say(settled.Accepted
            ? T("{0}: what you accepted stays in the file (Ctrl+Z undoes it).", pending.Path)
            : T("{0} is as it was.", pending.Path), one.Thread);
        RoundDecided(one);
        host.Notify();
    }

    /// <summary>Remembers what a file was, to undo it, and what it is now.</summary>
    private void Keep(LiveProposal one, string relative, string? before, string? after)
    {
        Snapshots.Remember(one.Entry, one.Root, relative, before, after);
        host.Corrections.Kept(one.Entry, one.Root, relative, before, after);
    }

    private void RoundDecided(LiveProposal one)
    {
        if (one.Undecided.Count == 0 && one.Changes.Any(c => c.Status == ChangeStatus.Applied))
        {
            host.Decided(one.Thread);
        }
    }

    public async Task ShowDiffAsync(string id)
    {
        if (Find(id) is not var (one, pending))
        {
            return;
        }
        if (pending.Document is not null)
        {
            await host.GuardAsync(() =>
            {
                OpenDocument(one.Root, pending);
                return Task.CompletedTask;
            });
            return;
        }
        var title = pending.Action switch
        {
            "create" => T("{0} (new file proposed by Patogramer)", pending.Path),
            "delete" => T("{0} (deletion proposed by Patogramer)", pending.Path),
            _ => T("{0} (change proposed by Patogramer)", pending.Path),
        };
        await host.GuardAsync(async () => await Ide.ShowDiffAsync(pending.Path, await Ide.ReadAsync(Workspace.ToFull(one.Root, pending.Path)), pending.After, title));
    }

    /// <summary>Opens a file that is not text. Until it is kept, a copy to look at: what is saved in it is not in the project.</summary>
    private void OpenDocument(string root, PendingChange pending)
    {
        var path = Workspace.ToFull(root, pending.Path);
        if (pending.Status != ChangeStatus.Applied && (pending.Document!.After ?? pending.Document.Before) is { } bytes)
        {
            // The old ones are deleted with the copies of the agent.
            path = Path.Combine(Path.GetTempPath(), $"patogramer-view-{Guid.NewGuid():N}", Path.GetFileName(path));
            Documents.Write(path, pending.Path, bytes);
        }
        Ide.OpenWithItsProgram(path);
    }

    /// <summary>Shows a change inside its file (or goes to it if it is already shown).</summary>
    public async Task ShowInFileAsync(string id)
    {
        if (Find(id) is { Change.Document: not null })
        {
            await ShowDiffAsync(id);
        }
        else if (FindPending(id) is var (one, pending))
        {
            await host.GuardAsync(() => Previews.ShowAsync(one.Root, pending, focus: true, reveal: true));
        }
    }

    public async Task ApplyAsync(string id)
    {
        if (FindPending(id) is not var (one, pending))
        {
            return;
        }
        if (Previews.BlocksLeft(pending) is not null)
        {
            await host.GuardAsync(() => Previews.DecideChangeAsync(pending, true));
            return;
        }
        pending.Error = null;
        try
        {
            var path = Workspace.ToFull(one.Root, pending.Path);
            if (pending.Document is not null)
            {
                await KeepDocumentAsync(one, pending, path);
                return;
            }
            var before = await Ide.ReadAsync(path);
            if (await WriteAsync(path, pending, before))
            {
                Keep(one, pending.Path, before, await Ide.ReadAsync(path));
                one.Conversation.MarkApplied(pending);
                host.Tasks.Say(host.Settings.SaveAfterApply || pending.Action == "delete"
                    ? T("Applied and saved: {0}.", pending.Path)
                    : T("Applied: {0}. Save with Ctrl+S (Ctrl+Z undoes it).", pending.Path), one.Thread);
            }
        }
        catch (Exception ex)
        {
            if (pending.Document is null) // one that another program has open can be tried again
            {
                pending.Status = ChangeStatus.Failed;
            }
            pending.Error = ex.Message;
            host.Tasks.Fail(ex.Message, one.Thread);
        }
        RoundDecided(one);
        host.Notify();
    }

    /// <summary>Writes a file that is not text, whole. Asks in the same cases as <see cref="WriteAsync"/>.</summary>
    private async Task KeepDocumentAsync(LiveProposal one, PendingChange pending, string path)
    {
        var document = pending.Document!;
        var now = Documents.Read(path);
        if (!Documents.Same(now, document.Before) && !await Ide.ConfirmAsync(
            T("{0} has changed since the proposal was made.", pending.Path),
            now is null ? T("The file no longer exists.") : T("You edited it, or another proposal was applied. If you continue, those changes are replaced by the proposal."),
            T("Apply anyway")))
        {
            return;
        }
        if (!await InlinePreviews.ConfirmSensitiveAsync(Ide, pending))
        {
            return;
        }
        Documents.Write(path, pending.Path, document.After);
        Snapshots.Remember(one.Entry, one.Root, document with { Before = now });
        one.Conversation.MarkApplied(pending);
        host.Tasks.Say(T("Applied and saved: {0}.", pending.Path), one.Thread);
        RoundDecided(one);
        host.Notify();
    }

    /// <summary>Writes one whole change. Asks first when the file changed since the proposal or is sensitive.</summary>
    private async Task<bool> WriteAsync(string path, PendingChange pending, string? now)
    {
        if (pending.Conflicts(now) && !await Ide.ConfirmAsync(
            T("{0} has changed since the proposal was made.", pending.Path),
            now is null ? T("The file no longer exists.") : T("You edited it, or another proposal was applied. If you continue, those changes are replaced by the proposal."),
            T("Apply anyway")))
        {
            return false;
        }
        if (!await InlinePreviews.ConfirmSensitiveAsync(Ide, pending))
        {
            return false;
        }
        if (pending.After is not { } after)
        {
            if (now is not null)
            {
                await Ide.DeleteAsync(path);
            }
            return true;
        }
        if (now is null)
        {
            await Ide.CreateAsync(path);
        }
        await Ide.SetTextAsync(path, Workspace.MatchLineEndings(after, now));
        if (host.Settings.SaveAfterApply)
        {
            await Ide.SaveAsync(path);
        }
        return true;
    }

    public async Task ApplyAllAsync()
    {
        foreach (var pending in Current?.Undecided ?? [])
        {
            // Shown in its file or not, a sensitive one is never kept in bulk without a yes (WriteAsync asks for the rest).
            if (pending.Sensitive && Previews.BlocksLeft(pending) is not null && !await InlinePreviews.ConfirmSensitiveAsync(Ide, pending))
            {
                break;
            }
            await ApplyAsync(pending.Id);
            if (pending is { Status: ChangeStatus.Pending, Error: null })
            {
                break; // the developer said no: stop asking
            }
        }
    }

    public async Task DiscardAsync(string id)
    {
        if (FindPending(id) is not var (one, pending))
        {
            return;
        }
        if (Previews.BlocksLeft(pending) is not null)
        {
            await host.GuardAsync(() => Previews.DecideChangeAsync(pending, false));
            return;
        }
        one.Conversation.Discard(pending);
        RoundDecided(one);
        host.Notify();
    }

    public async Task DiscardAllAsync()
    {
        foreach (var pending in Current?.Undecided ?? [])
        {
            await DiscardAsync(pending.Id);
        }
    }

    /// <summary>Puts back every file a round changed, as it was before the round.</summary>
    public async Task UndoRoundAsync(string entryId)
    {
        if (host.History.ThreadOf(entryId)?.Id is not { } thread || !Snapshots.Has(entryId))
        {
            return;
        }
        await host.GuardAsync(async () =>
        {
            var isLive = Of(thread)?.Entry == entryId;
            if (isLive)
            {
                await WithdrawAsync();
            }
            if (await Snapshots.UndoAsync(entryId) is not { } count)
            {
                await ShowAgainAsync(thread);
                return;
            }
            if (isLive)
            {
                live.Remove(thread);
            }
            host.History.Add(Entry.Note(T("Round undone: {0} file(s) as they were (Ctrl+Z redoes it in each file).", count)), thread);
        });
    }

    // --- For the panel ----------------------------------------------------------------------------------------
    public bool IsLive(Entry entry) => Current is { } one && entry.Conversation == one.Number && entry.Round == one.Round;

    public object? View() => Current is null ? null : new
    {
        changes = Changes.Select(c => new
        {
            id = c.Id,
            path = c.Path,
            action = c.Action,
            status = c.Status.ToString().ToLowerInvariant(),
            sensitive = c.Sensitive,
            risk = host.Settings.RiskFirst ? c.Risk : null,
            size = c.Size,
            error = c.Error ?? "",
            note = c.Note ?? "",
            blocks = Previews.BlocksLeft(c),
            added = c.Counts.Added,
            removed = c.Counts.Removed,
        }),
    };
}
