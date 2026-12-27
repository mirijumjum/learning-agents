using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace DevFactory.Core;

/// <summary>
/// Everything the panel shows, and every action it offers. The parts live in their own classes. It runs on one
/// thread (Visual Studio's main thread): nothing here uses ConfigureAwait(false).
/// </summary>
public sealed class Controller : IDisposable
{
    private readonly string dataFolder;
    private readonly RoundSnapshots snapshots;
    private readonly GitWriter git;
    private readonly Conversations conversations;
    private readonly Jobs jobs;
    private (string Label, CancellationTokenSource Stop)? busy;
    private string mode = "ask";
    private string status = "";
    private string error = "";
    private string connectedTo;

    private ProposalConversation? conversation;

    /// <summary>The repository of the live proposal, and the chat it belongs to.</summary>
    private string? proposalRoot;
    private string? proposalThread;

    /// <summary>The proposal message in the chat that the current round belongs to.</summary>
    private string? proposalEntry;

    /// <summary>Numbers the conversations and their rounds, to know which proposal in the chat is the live one.</summary>
    private long conversationNumber = DateTime.UtcNow.Ticks / 10_000;
    private int round;

    /// <summary>Run the project check as soon as nothing else is running.</summary>
    private bool checkSoon;
    private (string Key, DateTime Time, string? Command) detected;

    public Controller(IIde ide, ClientSettings settings, string? dataFolder = null)
    {
        Ide = ide;
        Settings = settings;
        this.dataFolder = dataFolder ?? Files.DataFolder;
        Tokens = new ApiTokenStore(Path.Combine(this.dataFolder, "api-token.bin"));
        History = LoadHistory();
        Context = new ContextFiles(this);
        Connection = new Connection(this);
        Previews = new InlinePreviews(ide) { SaveAfter = () => Settings.SaveAfterApply };
        Previews.Changed += _ => Notify();
        Previews.Settled += OnSettled;
        snapshots = new RoundSnapshots(ide);
        git = new GitWriter(this);
        conversations = new Conversations(this);
        jobs = new Jobs(this);
        connectedTo = ConnectionKey();
        settings.Saved += OnSettingsSaved;
    }

    /// <summary>Something the panel draws changed.</summary>
    public event Action? Changed;

    public IIde Ide { get; }

    public ClientSettings Settings { get; }

    public ApiTokenStore Tokens { get; }

    public ChatHistory History { get; private set; }

    public ContextFiles Context { get; }

    public Connection Connection { get; }

    public InlinePreviews Previews { get; }

    public bool IsDemo => Connection.Demo;

    public bool IsBusy => busy is not null;

    public string Mode => mode;

    public string Status => status;

    public string Error => error;

    public IReadOnlyList<PendingChange> Changes => conversation?.Changes ?? [];

    public void Dispose()
    {
        Settings.Saved -= OnSettingsSaved;
        busy?.Stop.Cancel();
        jobs.Stop();
        Previews.Dispose();
    }

    // --- What the parts use ----------------------------------------------------------------------------
    /// <summary>Redraws the panel.</summary>
    public void Notify() => Changed?.Invoke();

    /// <summary>The line under the message box.</summary>
    public void Say(string text) => status = text;

    public void TellBusy() => _ = Ide.NoticeAsync(T("DevFactory is already working: wait or press Cancel."));

    public string SessionPath(string foundryUrl) => Path.Combine(dataFolder, Path.GetFileName(FoundrySession.DefaultStorePath(foundryUrl)));

    /// <summary>Runs an action with the panel's "working" state, a Cancel button and errors shown in the chat.</summary>
    public async Task WithBusyAsync(string label, Func<CancellationToken, Task> action)
    {
        if (busy is not null)
        {
            TellBusy();
            return;
        }
        using var stop = new CancellationTokenSource();
        busy = (label, stop);
        error = "";
        status = "";
        var history = History; // the solution may be closed meanwhile
        Notify();
        try
        {
            await action(stop.Token);
        }
        catch (Exception) when (stop.IsCancellationRequested)
        {
            history.Add(Entry.Note(T("Cancelled.")));
        }
        catch (Exception ex)
        {
            history.Add(Entry.Assistant("error", ex.Message));
            if (ex is ApiException { NeedsSignIn: true })
            {
                Connection.SignInExpired(ex.Message);
            }
        }
        finally
        {
            busy = null;
            Notify();
        }
    }

    /// <summary>Runs an action whose errors are shown under the message box.</summary>
    public async Task GuardAsync(Func<Task> action)
    {
        error = "";
        try
        {
            await action();
        }
        catch (Exception ex)
        {
            error = ex.Message;
        }
        Notify();
    }

    public void Cancel() => busy?.Stop.Cancel();

    // --- Settings and solution ----------------------------------------------------------------------------
    private string ConnectionKey() => $"{Settings.ServerUrl}|{Settings.DemoMode}|{Settings.RememberSignIn}";

    private void OnSettingsSaved()
    {
        if (connectedTo != ConnectionKey())
        {
            connectedTo = ConnectionKey();
            jobs.Stop();
            _ = Connection.ConnectAsync(quiet: true);
        }
        detected = default;
        Notify();
    }

    public void SetDemo(bool on)
    {
        Settings.DemoMode = on;
        Settings.Save(); // it reconnects
    }

    public void ToggleDemo() => SetDemo(!Settings.DemoMode);

    /// <summary>Review every block in the file, accept everything at once, or only the diff.</summary>
    public void SetProposalMode(string value)
    {
        Settings.ProposalMode = ClientSettings.CleanMode(value);
        status = Settings.ProposalMode switch
        {
            "auto" => T("Changes will be accepted automatically (Ctrl+Z undoes them)."),
            "review" => T("You will review every change in the file."),
            _ => T("Changes will only be shown as a diff."),
        };
        Settings.Save();
    }

    public void ToggleAutoAccept() => SetProposalMode(Settings.ProposalMode == "auto" ? "review" : "auto");

    /// <summary>Another solution was opened: its own conversations and context.</summary>
    public async Task SolutionChangedAsync()
    {
        Cancel();
        await DropLiveAsync();
        snapshots.Clear();
        Context.Reset();
        History = LoadHistory();
        detected = default;
        Notify();
    }

    private ChatHistory LoadHistory()
    {
        var key = Workspace.HexHash((Ide.Solution ?? Ide.WorkspaceFolder ?? "").ToLowerInvariant()).Substring(0, 16);
        var path = Path.Combine(dataFolder, "history", $"{key}.json");
        string? saved = null;
        try
        {
            saved = File.Exists(path) ? File.ReadAllText(path) : null;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            error = ex.Message;
        }
        return new ChatHistory(saved, text =>
        {
            try
            {
                Files.WriteAtomic(path, System.Text.Encoding.UTF8.GetBytes(text));
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                error = ex.Message; // the chat goes on, it is just not kept
            }
        });
    }

    // --- Running ------------------------------------------------------------------------------------------
    public void SetMode(string id)
    {
        if (Core.Mode.All.Any(m => m.Id == id) && id != mode)
        {
            mode = id;
            Notify();
        }
    }

    /// <summary>Sends the text with the current mode. <paramref name="extra"/> goes to the model too (a check's output).</summary>
    public async Task RunAsync(string text, (string Text, string Label)? extra = null)
    {
        var current = Core.Mode.All.First(m => m.Id == mode);
        var input = text.Trim();
        if (busy is not null)
        {
            TellBusy();
            return;
        }
        if (input.Length == 0 && !current.Optional)
        {
            error = current.Id == "ask" ? T("Write the question.") : T("Describe what you want.");
            Notify();
            return;
        }
        string[] label = extra is { } attached ? [attached.Label] : [];
        var message = History.Add(Entry.User(current.Id, input.Length > 0 ? input : current.Texts.Label, current.SendsFiles ? [.. Context.Names(), .. label] : []));
        await WithBusyAsync(current.Texts.Working, async ct =>
        {
            var client = await Connection.EnsureAsync();
            if (current.Id == "review")
            {
                await ReviewChangesAsync(client, input, ct);
                return;
            }
            if (current.Id == "job")
            {
                await jobs.StartAsync(client, input, ct);
                return;
            }
            var context = await Context.ReadAsync(ct);
            ct.ThrowIfCancellationRequested();
            message.Files = Entry.Names([.. context.Files.Select(f => f.Path), .. label]);
            var request = ContextText.With(input, [ContextText.OpenFile(context.Active), extra?.Text ?? "", .. Context.Extras(context.Problems)]);
            if (current.Kind is null)
            {
                await AnswerAsync(client, new AskRequest(request, context.Files, context.Selection), ct);
            }
            else
            {
                await ProposeAsync(client, current.Kind, input, request, context, ct);
            }
        });
        await FlushCheckAsync();
    }

    /// <summary>Answers a question; with a server that streams, the answer appears as it is written.</summary>
    private async Task AnswerAsync(IDevFactoryApi client, AskRequest request, CancellationToken ct)
    {
        if (!Connection.Streams)
        {
            var whole = await client.AskAsync(request, ct);
            History.Add(Entry.Assistant("answer", whole.Answer));
            status = T("{0} tokens.", whole.Tokens);
            return;
        }
        var history = History;
        var entry = Entry.Assistant("answer", "");
        entry.Streaming = true;
        history.Add(entry);
        Notify();
        try
        {
            var response = await client.AskStreamAsync(request, piece =>
            {
                entry.Text += piece;
                Notify();
            }, ct);
            entry.Text = response.Answer;
            status = IsDemo ? "" : T("{0} tokens.", response.Tokens);
        }
        finally
        {
            entry.Streaming = null;
            if (string.IsNullOrEmpty(entry.Text))
            {
                history.RemoveEntry(entry.Id);
            }
            else
            {
                history.Persist();
            }
        }
    }

    private async Task ProposeAsync(IDevFactoryApi client, string kind, string instruction, string request, ReadContext context, CancellationToken ct)
    {
        var earlier = conversation;
        var earlierRoot = proposalRoot;
        var shown = Changes.Where(c => Previews.BlocksLeft(c) is not null).ToList();
        await Previews.WithdrawAllAsync(); // a new round replaces what is shown in the files
        ProposalConversation next;
        Proposal proposal;
        try
        {
            var files = await Context.RereadAsync(context.Root, context.Files);
            if (earlier is null || earlierRoot is null || !Workspace.SamePath(context.Root, earlierRoot) || proposalThread != History.Current.Id)
            {
                next = new ProposalConversation(kind, files, context.Selection, context.Active); // another chat or repository: nothing to refine
            }
            else
            {
                next = earlier;
                next.Kind = kind;
                next.Follow(files, context.Selection, context.Active);
            }
            proposal = await client.ProposeAsync(next.Request(request), ct);
            ct.ThrowIfCancellationRequested();
        }
        catch
        {
            // Nothing came: what was waiting for a decision goes back to the files.
            foreach (var pending in shown)
            {
                await Previews.ShowAsync(earlierRoot!, pending, ask: false, focus: false, reveal: false);
            }
            throw;
        }
        if (next != earlier)
        {
            var left = Changes.Where(c => c.Status == ChangeStatus.Pending).Select(c => c.Path).ToList();
            if (left.Count > 0)
            {
                History.Add(Entry.Note(T("Withdrawn without deciding: {0} (from another chat or repository).", string.Join(", ", left))));
            }
            conversationNumber++;
            round = 0;
        }
        next.Accept(instruction, proposal);
        conversation = next;
        proposalRoot = context.Root;
        proposalThread = History.Current.Id;
        round++;
        proposalEntry = History.Add(new Entry
        {
            Role = "assistant",
            Kind = "proposal",
            Summary = proposal.Summary,
            Conversation = conversationNumber,
            Round = round,
            Files = Entry.Changes(next.Changes.Select(c => new FileChange(c.Path, c.Action, c.Counts.Added, c.Counts.Removed))),
        }).Id;
        if (next.Changes.Count == 0)
        {
            status = T("No changes proposed.");
        }
        else if (Settings.ProposalMode == "auto")
        {
            await AcceptEverythingAsync(next);
        }
        else
        {
            await ShowInFilesAsync(next, proposal, context);
        }
    }

    private async Task AcceptEverythingAsync(ProposalConversation next)
    {
        foreach (var pending in next.Changes.Where(c => c.Action != "delete").ToList())
        {
            await ApplyAsync(pending.Id);
        }
        int applied = next.Changes.Count(c => c.Status == ChangeStatus.Applied), left = next.Changes.Count(c => c.Status == ChangeStatus.Pending);
        status = left > 0
            ? T("Accepted automatically in {0} file(s); {1} left for you (deleted files, or ones you said no to).", applied, left)
            : T("Accepted automatically in {0} file(s). Ctrl+Z undoes it in each file.", applied);
        RoundDecided();
    }

    private async Task ShowInFilesAsync(ProposalConversation next, Proposal proposal, ReadContext context)
    {
        var visible = 0;
        if (Settings.ProposalMode == "review")
        {
            // Go to the open file's change, else to one of this round; those still undecided from before come last.
            int Rank(PendingChange c) => c.Path == context.Active ? 0 : proposal.Changes.Any(p => string.Equals(p.Path, c.Path, StringComparison.OrdinalIgnoreCase)) ? 1 : 2;
            foreach (var pending in next.Changes.OrderBy(Rank).ToList())
            {
                if (await Previews.ShowAsync(context.Root, pending, ask: false, focus: false, reveal: visible == 0))
                {
                    visible++;
                }
            }
        }
        status = visible > 0
            ? T("The changes are in the file: green is added, red is removed, yellow is changed. Keep or discard each one there (Alt+Y / Alt+N), or everything here.")
            : T("{0} file(s) with changes. Check the diff and apply what you want; write another instruction to refine it.", next.Changes.Count);
    }

    private async Task ReviewChangesAsync(IDevFactoryApi client, string request, CancellationToken ct)
    {
        var root = Context.AnyRoot ?? throw new InvalidOperationException(T("Open a folder or a file of the repository so DevFactory knows what to review."));
        if (!Workspace.IsRepository(root))
        {
            throw new InvalidOperationException(T("{0} is not a Git repository.", root));
        }
        var diff = await Git.DiffAsync(root, ct);
        if (diff.Trim().Length == 0)
        {
            throw new InvalidOperationException(T("There are no uncommitted changes in the repository."));
        }
        AddReview(await client.ReviewAsync(new ReviewRequest(diff, request, []), ct), T("Your uncommitted changes"), root);
    }

    private void AddReview(Review review, string source, string root) =>
        History.Add(new Entry { Role = "assistant", Kind = "review", Source = source, Summary = review.Summary, Findings = review.Findings, Root = root });

    public async Task ReviewProposalAsync()
    {
        var diff = string.Concat(Changes.Where(c => c.Status == ChangeStatus.Pending).Select(c => c.UnifiedDiff()));
        if (diff.Length == 0 || proposalRoot is not { } root)
        {
            error = T("There are no pending changes to review.");
            Notify();
            return;
        }
        if (busy is not null)
        {
            TellBusy();
            return;
        }
        History.Add(Entry.User("review", T("Review the proposal")));
        await WithBusyAsync(T("Reviewing the proposal…"), async ct =>
        {
            var client = await Connection.EnsureAsync();
            var review = await client.ReviewAsync(new ReviewRequest(diff, "Review this proposed change before it is applied.", []), ct);
            AddReview(review, T("The proposal, before applying it"), root);
        });
    }

    // --- Proposal actions ---------------------------------------------------------------------------------
    private PendingChange? Pending(string id) => Changes.FirstOrDefault(c => c.Id == id && c.Status == ChangeStatus.Pending);

    /// <summary>Every block of a file was decided in the editor.</summary>
    private void OnSettled(Settled settled)
    {
        var pending = settled.Pending;
        if (conversation is null || !Changes.Contains(pending))
        {
            return;
        }
        if (settled.Accepted)
        {
            snapshots.Remember(proposalEntry, proposalRoot!, pending.Path, settled.Original);
        }
        if (pending.Action == "create" && !settled.Accepted)
        {
            conversation.Discard(pending);
        }
        else
        {
            conversation.Settle(pending, settled.Content, settled.Accepted);
        }
        status = settled.Accepted
            ? T("{0}: what you accepted stays in the file (Ctrl+Z undoes it).", pending.Path)
            : T("{0} is as it was.", pending.Path);
        RoundDecided();
        Notify();
        _ = FlushCheckAsync();
    }

    /// <summary>Every change of the round is decided: maybe run the check.</summary>
    private void RoundDecided()
    {
        if (Settings.CheckAfterApply && Changes.All(c => c.Status != ChangeStatus.Pending) && Changes.Any(c => c.Status == ChangeStatus.Applied))
        {
            checkSoon = true;
        }
    }

    private async Task FlushCheckAsync()
    {
        if (checkSoon && busy is null)
        {
            checkSoon = false;
            await RunCheckAsync();
        }
    }

    public async Task ShowDiffAsync(string id)
    {
        if (Changes.FirstOrDefault(c => c.Id == id) is not { } pending || proposalRoot is not { } root)
        {
            return;
        }
        var title = pending.Action switch
        {
            "create" => T("{0} (new file proposed by DevFactory)", pending.Path),
            "delete" => T("{0} (deletion proposed by DevFactory)", pending.Path),
            _ => T("{0} (change proposed by DevFactory)", pending.Path),
        };
        await GuardAsync(async () => await Ide.ShowDiffAsync(pending.Path, await Ide.ReadAsync(Workspace.ToFull(root, pending.Path)), pending.After, title));
    }

    /// <summary>Shows a change inside its file (or goes to it if it is already shown).</summary>
    public async Task ShowInFileAsync(string id)
    {
        if (Pending(id) is { } pending && proposalRoot is { } root)
        {
            await GuardAsync(() => Previews.ShowAsync(root, pending, ask: true, focus: true, reveal: true));
        }
    }

    public async Task ApplyAsync(string id)
    {
        if (Pending(id) is not { } pending || proposalRoot is not { } root || conversation is not { } current)
        {
            return;
        }
        if (Previews.BlocksLeft(pending) is not null)
        {
            await GuardAsync(() => Previews.DecideChangeAsync(pending, true));
            return;
        }
        try
        {
            var path = Workspace.ToFull(root, pending.Path);
            var before = await Ide.ReadAsync(path);
            if (await WriteAsync(path, pending, before))
            {
                snapshots.Remember(proposalEntry, root, pending.Path, before);
                current.MarkApplied(pending);
                status = Settings.SaveAfterApply || pending.Action == "delete"
                    ? T("Applied and saved: {0}.", pending.Path)
                    : T("Applied: {0}. Save with Ctrl+S (Ctrl+Z undoes it).", pending.Path);
            }
        }
        catch (Exception ex)
        {
            pending.Status = ChangeStatus.Failed;
            pending.Error = error = ex.Message;
        }
        RoundDecided();
        Notify();
        await FlushCheckAsync();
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
        if (Settings.SaveAfterApply)
        {
            await Ide.SaveAsync(path);
        }
        return true;
    }

    public async Task ApplyAllAsync()
    {
        foreach (var pending in Changes.Where(c => c.Status == ChangeStatus.Pending).ToList())
        {
            await ApplyAsync(pending.Id);
            if (pending.Status == ChangeStatus.Pending)
            {
                break; // the developer said no: stop asking
            }
        }
    }

    public async Task DiscardAsync(string id)
    {
        if (Pending(id) is not { } pending)
        {
            return;
        }
        if (Previews.BlocksLeft(pending) is not null)
        {
            await GuardAsync(() => Previews.DecideChangeAsync(pending, false));
            return;
        }
        conversation!.Discard(pending);
        RoundDecided();
        Notify();
        await FlushCheckAsync();
    }

    public async Task DiscardAllAsync()
    {
        foreach (var pending in Changes.Where(c => c.Status == ChangeStatus.Pending).ToList())
        {
            await DiscardAsync(pending.Id);
        }
    }

    /// <summary>Puts back every file a round changed, as it was before the round.</summary>
    public async Task UndoRoundAsync(string entryId)
    {
        if (!snapshots.Has(entryId) || !await snapshots.ConfirmAsync(entryId))
        {
            return;
        }
        await GuardAsync(async () =>
        {
            var live = proposalEntry == entryId;
            if (live)
            {
                await Previews.WithdrawAllAsync();
            }
            var count = await snapshots.UndoAsync(entryId);
            if (live)
            {
                conversation = null;
                proposalEntry = null;
                round = 0;
            }
            History.Add(Entry.Note(T("Round undone: {0} file(s) as they were (Ctrl+Z redoes it in each file).", count)));
        });
    }

    /// <summary>Takes the live proposal out of the files; with <paramref name="thread"/>, only if it belongs to that chat.</summary>
    public async Task DropLiveAsync(string? thread = null)
    {
        if (thread is not null && conversation is not null && proposalThread != thread)
        {
            return;
        }
        await Previews.WithdrawAllAsync();
        conversation = null;
        proposalRoot = proposalThread = proposalEntry = null;
        round = 0;
        jobs.List = null;
        error = status = "";
    }

    // --- The project check ----------------------------------------------------------------------------------
    /// <summary>The command that checks the project (setting, or found in the repository).</summary>
    public string? CheckCommand()
    {
        if (Settings.CheckCommand.Length > 0)
        {
            return Settings.CheckCommand;
        }
        if ((proposalRoot ?? Context.AnyRoot) is not { } root)
        {
            return null;
        }
        // Asked every time the panel is drawn: do not read the disk each time.
        var key = $"{root}|{Ide.Solution}";
        if (detected.Key != key || DateTime.UtcNow - detected.Time > TimeSpan.FromSeconds(15))
        {
            detected = (key, DateTime.UtcNow, Check.Detect(root, Ide.Solution));
        }
        return detected.Command;
    }

    /// <summary>Saves the files the conversation changed, then runs the check and shows the result in the chat.</summary>
    public async Task RunCheckAsync()
    {
        if (busy is not null)
        {
            TellBusy();
            return;
        }
        var root = proposalRoot ?? Context.AnyRoot;
        var command = CheckCommand();
        if (root is null || command is null)
        {
            error = root is null
                ? T("Open a folder or a file of the repository first.")
                : T("No tests or build found to run: set the command in Tools > Options > DevFactory.");
            Notify();
            return;
        }
        var saved = new List<string>();
        foreach (var change in Changes.Where(c => c.Status == ChangeStatus.Applied && c.Action != "delete").ToList())
        {
            if (await Ide.SaveAsync(Workspace.ToFull(root, change.Path)))
            {
                saved.Add(change.Path);
            }
        }
        History.Add(Entry.User("check", T("Run the check: {0}", command), saved));
        await WithBusyAsync(T("Running {0}…", command), async ct =>
        {
            var result = await Check.RunAsync(command, root, ct);
            History.Add(new Entry { Role = "assistant", Kind = "check", Command = result.Command, ExitCode = result.ExitCode, Output = result.Output });
            status = result.ExitCode == 0 ? T("{0} passes.", command) : T("{0} fails: press Fix it to send the error to the assistant.", command);
        });
    }

    /// <summary>Asks for a fix of what makes the check fail, with its output.</summary>
    public async Task FixCheckAsync(string entryId)
    {
        if (History.Find(entryId) is { Kind: "check" } entry)
        {
            SetMode("fix");
            await RunAsync(
                T("Fix what makes {0} fail.", entry.Command!),
                (ContextText.CheckFailed(entry.Command!, entry.ExitCode ?? 1, entry.Output ?? ""), T("output of {0}", entry.Command!)));
        }
    }

    // --- Conversations and Git -----------------------------------------------------------------------------
    public Task NewConversationAsync() => conversations.NewAsync();

    public Task DeleteConversationAsync() => conversations.RemoveAsync();

    public Task PickConversationAsync() => conversations.PickAsync();

    public Task SearchHistoryAsync() => conversations.SearchAsync();

    public Task ExportConversationAsync() => GuardAsync(conversations.ExportAsync);

    public async Task ClearHistoryAsync()
    {
        if (await conversations.ClearAsync())
        {
            snapshots.Clear();
        }
    }

    public Task CommitMessageAsync() => IfFreeAsync(git.CommitMessageAsync);

    public Task PullRequestAsync() => IfFreeAsync(git.PullRequestAsync);

    private async Task IfFreeAsync(Func<Task> action)
    {
        if (busy is not null)
        {
            TellBusy();
            return;
        }
        await action();
    }

    // --- From the editor -------------------------------------------------------------------------------------
    /// <summary>Sends a message about some lines of a file (0-based): the lightbulb and the chat in the editor use it.</summary>
    public async Task RunOnAsync(string path, int first, int last, string newMode, string text)
    {
        if (busy is not null)
        {
            TellBusy();
            return;
        }
        await Ide.SelectLinesAsync(path, first, last);
        Context.IncludeActive = true;
        SetMode(newMode);
        await RunAsync(text);
    }

    /// <summary>The lightbulb: selects the error's line and asks for a fix (or an explanation).</summary>
    public Task FixProblemAsync(Problem problem, bool explain)
    {
        var where = string.Join(" ", new[] { problem.Source, problem.Code }.Where(x => !string.IsNullOrEmpty(x)));
        var text = problem.Message.Trim() + (where.Length > 0 ? $" ({where})" : "");
        return RunOnAsync(problem.Path, problem.Line - 1, problem.Line - 1, explain ? "ask" : "fix", explain
            ? T("Explain this error and how to fix it, line {0}: {1}", problem.Line, text)
            : T("Fix this error, line {0}: {1}", problem.Line, text));
    }

    /// <summary>How many blocks of the live proposal are still shown in files.</summary>
    public int BlocksLeft() => Changes.Sum(c => Previews.BlocksLeft(c) ?? 0);

    private Task OpenFindingAsync(string entryId, int index) => GuardAsync(async () =>
    {
        if (History.Find(entryId) is { Findings: { } findings, Root: { } root } && index >= 0 && index < findings.Count)
        {
            await Ide.ShowAsync(Workspace.ToFull(root, findings[index].Path), findings[index].Line - 1, focus: true);
        }
    });

    // --- The panel --------------------------------------------------------------------------------------------
    /// <summary>A message from the panel (media/panel.js). The result, if any, is a message for it.</summary>
    public async Task<object?> HandleAsync(JObject message)
    {
        var id = message.Value<string>("id") ?? "";
        var on = message["value"]?.Type == JTokenType.Boolean && message.Value<bool>("value");
        switch (message.Value<string>("type"))
        {
            case "ready":
                Notify();
                if (Connection.Client is null && Connection.Error.Length == 0)
                {
                    await Connection.ConnectAsync(quiet: true);
                }
                break;
            case "connect": await Connection.ConnectAsync(); break;
            case "settings": Ide.OpenSettings(); break;
            case "demo": SetDemo(on); break;
            case "proposalMode": SetProposalMode(message.Value<string>("value") ?? ""); break;
            case "setApiToken": await GuardAsync(Connection.SetApiTokenAsync); break;
            case "signIn": await GuardAsync(Connection.SignInAsync); break;
            case "signOut": Connection.SignOut(); break;
            case "mode": SetMode(message.Value<string>("mode") ?? ""); break;
            case "send": await RunAsync(message.Value<string>("text") ?? ""); break;
            case "cancel": Cancel(); break;
            case "pickFiles": await Context.PickAsync(); break;
            case "removeFile": Context.Remove(message.Value<string>("path") ?? ""); break;
            case "includeActive":
                Context.IncludeActive = on;
                Notify();
                break;
            case "includeRelated":
                Context.IncludeRelated = on;
                Notify();
                break;
            case "includeTerminal": // the panel's name for it; here it is the build
                Context.IncludeFailure = on;
                Notify();
                break;
            case "mention":
                return new { type = "mentions", seq = message["seq"], items = await Context.SuggestAsync(message.Value<string>("query") ?? "") };
            case "addMention": Context.Add([message.Value<string>("full") ?? ""]); break;
            case "dropFiles": Context.Add(DroppedPaths(message["uris"] as JArray)); break;
            case "diff": await ShowDiffAsync(id); break;
            case "showInFile": await ShowInFileAsync(id); break;
            case "apply": await ApplyAsync(id); break;
            case "discard": await DiscardAsync(id); break;
            case "applyAll": await ApplyAllAsync(); break;
            case "discardAll": await DiscardAllAsync(); break;
            case "reviewProposal": await ReviewProposalAsync(); break;
            case "newConversation": await NewConversationAsync(); break;
            case "deleteConversation": await DeleteConversationAsync(); break;
            case "conversations": await PickConversationAsync(); break;
            case "searchHistory": await SearchHistoryAsync(); break;
            case "exportConversation": await ExportConversationAsync(); break;
            case "finding": await OpenFindingAsync(id, message.Value<int?>("index") ?? -1); break;
            case "cancelJob": await GuardAsync(jobs.CancelAsync); break;
            case "downloadJob": await jobs.DownloadAsync(); break;
            case "listJobs": await jobs.ListAsync(); break;
            case "followJob":
                jobs.List = null;
                if (!History.All.Any(e => e.Kind == "job" && e.Job == id))
                {
                    History.Add(new Entry { Role = "assistant", Kind = "job", Job = id, Prompt = message.Value<string>("prompt") ?? "" });
                }
                await jobs.WatchAsync(id);
                break;
            case "runCheck": await RunCheckAsync(); break;
            case "fixCheck": await FixCheckAsync(id); break;
            case "undoRound": await UndoRoundAsync(id); break;
            case "copy":
                if (History.Find(id) is { Kind: "answer", Text: { } text })
                {
                    Ide.Copy(text);
                    status = T("Answer copied.");
                    Notify();
                }
                break;
        }
        return null;
    }

    private static IEnumerable<string> DroppedPaths(JArray? uris) =>
        (uris ?? []).Select(u => ((string?)u ?? "").Trim())
            .Select(u => Uri.TryCreate(u, UriKind.Absolute, out var uri) && uri.IsFile ? uri.LocalPath : "")
            .Where(p => p.Length > 0 && !p.StartsWith(@"\\", StringComparison.Ordinal));

    /// <summary>What the panel draws. Only data: no tokens.</summary>
    public object State() => new
    {
        language = Language,
        modes = Core.Mode.All.Select(m => new { id = m.Id, label = m.Texts.Label, placeholder = m.Texts.Placeholder, optional = m.Optional }),
        mode,
        proposalMode = Settings.ProposalMode,
        connection = Connection.View(),
        busy = busy?.Label ?? "",
        status,
        error,
        context = Context.View(),
        failure = Context.FailureView(),
        related = Context.IncludeRelated,
        thread = new { title = History.Current.Title, count = History.List.Count },
        focus = conversations.TakeFocus(),
        check = CheckCommand() ?? "",
        history = History.All.Select(EntryView),
        proposal = conversation is null ? null : new
        {
            changes = conversation.Changes.Select(c => new
            {
                id = c.Id,
                path = c.Path,
                action = c.Action,
                status = c.Status.ToString().ToLowerInvariant(),
                sensitive = c.Sensitive,
                error = c.Error ?? "",
                blocks = Previews.BlocksLeft(c),
                added = c.Counts.Added,
                removed = c.Counts.Removed,
            }),
        },
        job = jobs.Current,
        jobs = jobs.List,
    };

    private JObject EntryView(Entry entry)
    {
        var view = JObject.FromObject(entry, JsonSerializer.Create(Json.Panel));
        if (entry.Kind == "proposal")
        {
            view["live"] = conversation is not null && entry.Conversation == conversationNumber && entry.Round == round;
            view["undo"] = snapshots.Has(entry.Id);
        }
        else if (entry.Kind == "job")
        {
            view["live"] = jobs.Current?.Id == entry.Job;
        }
        return view;
    }
}
