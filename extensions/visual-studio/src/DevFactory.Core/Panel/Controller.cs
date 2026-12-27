using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace DevFactory.Core;

public sealed record PromptOption(string Value, string Label);

/// <summary>Something the developer has to answer in the chat before the work goes on. They can also write something.</summary>
/// <param name="Kind">permission or question</param>
/// <param name="Detail">The command or the change, exactly.</param>
/// <param name="Diff">The detail is a diff.</param>
public sealed record Prompt(
    string Kind, string Title, IReadOnlyList<PromptOption> Options, string? Reason = null, string? Detail = null, bool Diff = false, string? Warning = null, bool Input = true);

public sealed record PromptReply(string Value, string Text);

/// <summary>
/// Everything the panel shows, and every action it offers. The parts live in their own classes. It runs on one
/// thread (Visual Studio's main thread): nothing here uses ConfigureAwait(false).
/// </summary>
public sealed class Controller : IDisposable
{
    private const string UnattendedKey = "unattendedAgreed";
    private readonly string dataFolder;
    private readonly RoundSnapshots snapshots;
    private readonly GitWriter git;
    private readonly Conversations conversations;
    private readonly Jobs jobs;
    private readonly GuideReader guide;
    private readonly Agent agent;

    /// <summary>The messages sent since Visual Studio opened, as they were written, to send them again.</summary>
    private readonly Dictionary<string, (string Mode, string Text, (string Text, string Label)? Extra)> sent = [];

    /// <summary>The files named in each message, found once per message sent (looking for them reads the disk).</summary>
    private readonly Dictionary<string, IReadOnlyList<string>> links = [];

    /// <summary>What the running task needs to know from the developer.</summary>
    private (string Id, Prompt Prompt, TaskCompletionSource<PromptReply> Reply)? asking;

    /// <summary>The model may look at the project by itself.</summary>
    private bool explore;
    private Running? busy;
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
        Memory = new Memory(Path.Combine(this.dataFolder, "memory.json"));
        Tokens = new ApiTokenStore(Path.Combine(this.dataFolder, "api-token.bin"));
        History = LoadHistory();
        Context = new ContextFiles(this);
        Connection = new Connection(this);
        Previews = new InlinePreviews(ide) { SaveAfter = () => Settings.SaveAfterApply, Progress = () => (Changes.Count(c => c.Status != ChangeStatus.Pending), Changes.Count) };
        Previews.Changed += _ => Notify();
        Previews.Settled += OnSettled;
        snapshots = new RoundSnapshots(ide);
        git = new GitWriter(this);
        conversations = new Conversations(this);
        jobs = new Jobs(this);
        guide = new GuideReader(this);
        agent = new Agent(this);
        explore = settings.ExploreProject;
        connectedTo = ConnectionKey();
        settings.Saved += OnSettingsSaved;
    }

    /// <summary>Something the panel draws changed.</summary>
    public event Action? Changed;

    public IIde Ide { get; }

    public ClientSettings Settings { get; }

    public ApiTokenStore Tokens { get; }

    public Memory Memory { get; }

    public ChatHistory History { get; private set; }

    public ContextFiles Context { get; }

    public Connection Connection { get; }

    public InlinePreviews Previews { get; }

    public bool IsDemo => Connection.Demo;

    public bool IsBusy => busy is not null;

    /// <summary>The running task waits for an answer in the chat.</summary>
    public bool IsAsking => asking is not null;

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

    public void TellBusy() => _ = Ide.NoticeAsync(T("Patogramer is already working: wait or press Cancel."));

    public string SessionPath(string issuer) => Path.Combine(dataFolder, Path.GetFileName(SignInSession.DefaultStorePath(issuer)));

    /// <summary>Adds a message to the conversation the running action belongs to, even if another is open now.</summary>
    public Entry Reply(Entry entry) => busy is { } running ? running.History.Add(entry, running.Thread) : History.Add(entry);

    /// <summary>
    /// Runs an action with the panel's "working" state, a Cancel button and errors shown in the chat. What it replies
    /// goes to <paramref name="thread"/> (the open conversation by default), even if another is opened meanwhile.
    /// </summary>
    public async Task WithBusyAsync(string label, Func<CancellationToken, Task> action, string? thread = null)
    {
        if (busy is not null)
        {
            TellBusy();
            return;
        }
        using var stop = new CancellationTokenSource();
        var running = busy = new Running(label, stop, History, thread ?? History.Current.Id);
        error = "";
        status = "";
        Notify();
        try
        {
            await action(stop.Token);
        }
        catch (Exception) when (stop.IsCancellationRequested)
        {
            Reply(Entry.Note(T("Cancelled.")));
        }
        catch (Exception ex)
        {
            TellFailure(ex);
        }
        finally
        {
            busy = null;
            Notify();
            conversations.AnnounceReply(running.History, running.Thread);
        }
    }

    private void TellFailure(Exception ex)
    {
        Reply(Entry.Assistant("error", ex.Message));
        if (ex is ApiException { NeedsSignIn: true })
        {
            Connection.SignInExpired(ex.Message);
        }
    }

    /// <summary>Asks in the chat and waits for the answer; if the panel is not on screen, a notice says so. Cancelling the task cancels it.</summary>
    public async Task<PromptReply> PromptAsync(Prompt prompt, CancellationToken ct)
    {
        ct.ThrowIfCancellationRequested();
        var reply = new TaskCompletionSource<PromptReply>(TaskCreationOptions.RunContinuationsAsynchronously);
        using var cancelling = ct.Register(() => reply.TrySetCanceled());
        asking = (Guid.NewGuid().ToString("N"), prompt, reply);
        Notify();
        if (!Ide.PanelVisible)
        {
            OfferPanel(prompt);
        }
        try
        {
            return await reply.Task;
        }
        finally
        {
            asking = null;
            Notify();
        }
    }

    private async void OfferPanel(Prompt prompt)
    {
        if (await Ide.NoticeAsync(T("Patogramer needs your answer: {0}", prompt.Title), T("Open")))
        {
            Ide.ShowPanel();
        }
    }

    /// <summary>The answer to what is being asked. <paramref name="value"/>: the option chosen, if any.</summary>
    public void Answer(string id, string value, string text)
    {
        if (asking is { } question && question.Id == id)
        {
            text = text.Trim();
            question.Reply.TrySetResult(new PromptReply(value, text.Length > 4000 ? text.Substring(0, 4000) : text));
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
            "auto" => T("Auto: changes are written at once (Ctrl+Z undoes them). Sensitive files wait for you."),
            "review" => T("Human in the loop: you decide every change in the file."),
            _ => T("Changes will only be shown as a diff."),
        };
        Settings.Save();
    }

    /// <summary>Whether the agent asks for permission for each thing, or works without asking.</summary>
    public async Task SetAgentPermissionsAsync(string value)
    {
        value = ClientSettings.CleanAutonomy(value);
        if (value == "auto" && !Memory.Get<bool>(UnattendedKey))
        {
            if (!await Ide.ConfirmAsync(
                T("Let the agent work without asking you?"),
                T("The agent will change files, run commands and use your MCP servers by itself, and write the result into your files if the project's check passes.\n\nIt works in a separate copy, and commands that look risky (publishing, deleting outside the copy, downloading...) are refused. But that is a help, not a wall: a command runs with your user and can do what you can. Use it only with projects and models you trust."),
                T("Work without asking")))
            {
                Notify(); // the panel goes back to what it was
                return;
            }
            Memory.Set(UnattendedKey, true);
        }
        Settings.AgentPermissions = value;
        status = value == "auto"
            ? T("Without asking: the agent works on its own and writes the result if the check passes. Sensitive files wait for you.")
            : T("Asking: the agent needs your yes for each change and command, and you decide on the result.");
        Settings.Save();
    }

    public void ForgetPermissions()
    {
        if (Context.AnyRoot is { } root)
        {
            agent.ForgetPermissions(root);
        }
        _ = Ide.NoticeAsync(T("Patogramer will ask again for everything in this project."));
    }

    /// <summary>Opens what the agent wrote down about the project, to read or change it.</summary>
    public Task OpenNotesAsync() => GuardAsync(() =>
    {
        var root = Context.AnyRoot ?? throw new InvalidOperationException(T("Open a folder or a file of the repository first."));
        return Ide.ShowAsync(ProjectNotes.EnsureFile(root), null, focus: true);
    });

    /// <summary>Reads the whole repository, after saying what it takes, so every later answer knows the project.</summary>
    public async Task LearnProjectAsync()
    {
        try
        {
            await guide.LearnAsync();
        }
        catch (ApiException ex) when (ex.NeedsSignIn && Connection.Info?.SignIn is not null)
        {
            Connection.SignInExpired(ex.Message);
        }
        catch (Exception ex)
        {
            _ = Ide.NoticeAsync($"Patogramer: {ex.Message}", warning: true);
        }
        Notify();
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
        var earlier = History.All.ToList();
        var message = History.Add(Entry.User(current.Id, input.Length > 0 ? input : current.Texts.Label, current.SendsFiles ? [.. Context.Names(), .. label] : []));
        links.Clear(); // files may have come and gone
        sent[message.Id] = (current.Id, input, extra);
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
            var noneIsFine = Explores || current.Id == "agent" ? input.Length > 0 : current.Id == "ask" && guide.Ready;
            var context = await Context.ReadAsync(ct, noneIsFine);
            ct.ThrowIfCancellationRequested();
            var names = context.Files.Select(f => f.Path).ToList();
            message.Root = context.Root;
            message.Files = Entry.Names([.. names, .. label]);
            List<string> extras = [ContextText.OpenFile(context.Active), extra?.Text ?? "", .. Context.Extras(context.Problems)];
            if (extra is null)
            {
                // One that brings its own (the answer to apply, the output to fix) is about that and nothing else.
                extras.Add(ContextText.Conversation(earlier, ContextText.MaxText - ContextText.With(input, extras).Length, talkOnly: current.Id != "ask"));
            }
            var request = ContextText.With(input, extras);
            var known = string.Join("\n\n", new[] { ProjectNotes.Read(context.Root), await guide.TextForAsync(context.Root, input, names) }.Where(t => t.Length > 0));
            var about = known.Length > 0 ? known : null;
            if (current.Id == "ask")
            {
                await AnswerAsync(client, new AskRequest(request, context.Files, context.Selection, about), context, ct);
            }
            else if (current.Id == "agent")
            {
                await WorkAsync(client, input, request, context, about, ct);
            }
            else
            {
                await ProposeAsync(client, current.Kind!, input, request, context, about, ct);
            }
        });
        await FlushCheckAsync();
    }

    /// <summary>The message that failed or was cancelled at the end of the chat, if it can be sent again.</summary>
    private string? FailedMessage()
    {
        var all = History.All;
        if (all.Count < 2 || all[all.Count - 1].Kind is not ("error" or "note"))
        {
            return null;
        }
        // Before it, at most the piece of the answer that had arrived.
        var at = all[all.Count - 2].Kind == "answer" ? all.Count - 3 : all.Count - 2;
        return at >= 0 && all[at].IsUser && sent.ContainsKey(all[at].Id) ? all[at].Id : null;
    }

    /// <summary>Sends again the message that failed or was cancelled, in place of it.</summary>
    public async Task RetryAsync()
    {
        if (busy is not null || FailedMessage() is not { } id)
        {
            return;
        }
        var message = sent[id];
        sent.Remove(id);
        History.RemoveFrom(id);
        SetMode(message.Mode);
        await RunAsync(message.Text, message.Extra);
    }

    /// <summary>The repository and the attached files of the message an entry belongs to, to look up the files it names.</summary>
    private (string Root, IReadOnlyList<string> Known, Func<string, bool> Exists)? FilesOf(Entry entry)
    {
        var question = History.All.TakeWhile(e => e != entry).Append(entry).LastOrDefault(e => e.IsUser);
        if (((entry.Kind == "review" ? entry.Root : null) ?? question?.Root ?? Context.AnyRoot) is not { } root)
        {
            return null;
        }
        return (root, question?.FileNames ?? [], relative =>
        {
            try
            {
                return File.Exists(Workspace.ToFull(root, relative));
            }
            catch (Exception ex) when (ex is InvalidOperationException or ArgumentException or NotSupportedException or IOException or UnauthorizedAccessException)
            {
                return false; // not a file of the repository
            }
        });
    }

    /// <summary>The names in a message that open a file.</summary>
    private IReadOnlyList<string> LinksOf(Entry entry)
    {
        if (links.TryGetValue(entry.Id, out var known))
        {
            return known;
        }
        var text = entry.Kind is "answer" or "agent" ? entry.Text : entry.Kind is "proposal" or "review" ? entry.Summary : null;
        var names = entry.FileNames;
        IReadOnlyList<string> found = [];
        if ((names.Count > 0 || !string.IsNullOrEmpty(text)) && FilesOf(entry) is var (_, sentFiles, exists))
        {
            found = names.Count > 0 ? names.Where(exists).ToList() : Links.Find(text!, sentFiles, exists);
        }
        return links[entry.Id] = found;
    }

    /// <summary>Opens a file named in a message, at its line.</summary>
    public async Task OpenLinkAsync(string entryId, string text)
    {
        if (History.All.FirstOrDefault(e => e.Id == entryId) is { } entry && FilesOf(entry) is var (root, known, exists))
        {
            await GuardAsync(() =>
            {
                var link = Links.Resolve(text, known, exists) ?? throw new InvalidOperationException(T("{0} is no longer there.", text));
                return Ide.ShowAsync(Workspace.ToFull(root, link.Path), link.Line - 1, focus: true);
            });
        }
    }

    /// <summary>The question an answer replies to, if the answer can be turned into a change.</summary>
    private Entry? QuestionOf(string answerId)
    {
        var all = History.All;
        for (var i = 1; i < all.Count; i++)
        {
            if (all[i].Id == answerId)
            {
                return all[i - 1] is { IsUser: true, Mode: "ask" } question ? question : null;
            }
        }
        return null;
    }

    /// <summary>Proposes in the file the change an answer describes.</summary>
    public async Task DoItAsync(string answerId)
    {
        if (busy is not null || QuestionOf(answerId) is not { } question || History.Find(answerId) is not { Kind: "answer", Text: { } answer })
        {
            return;
        }
        // Back to the file the question was about, if another one is open now.
        if (question.FileNames.FirstOrDefault() is { } asked && Context.ActiveFile()?.Relative != asked && FilesOf(question) is var (root, _, exists) && exists(asked))
        {
            await GuardAsync(() => Ide.ShowAsync(Workspace.ToFull(root, asked), null, focus: false));
            Context.IncludeActive = true;
        }
        SetMode("edit");
        await RunAsync(T("Make the change from your answer in the file."), (ContextText.FromAnswer(question.Text ?? "", answer), T("your answer")));
    }

    /// <summary>The buttons of the welcome.</summary>
    private async Task StarterAsync(string action)
    {
        if (action == "explain")
        {
            SetMode("ask");
            await RunAsync(T("Explain what this code does, step by step, and point out possible problems."));
        }
        else if (action is "tests" or "review")
        {
            SetMode(action);
            await RunAsync("");
        }
    }

    /// <summary>The server can pass on what the model wants to look at.</summary>
    private bool CanExplore => Connection.Streams && Connection.Info?.Can("tools") == true;

    /// <summary>...and the developer lets it.</summary>
    private bool Explores => explore && CanExplore;

    private ToolSet? Tools(string root, IReadOnlyList<SourceFile> known, Action<ToolCall> onCall) =>
        Explores ? ProjectTools.Create(Ide, root, Connection.Info?.ToolChars ?? 60_000, known, onCall) : null;

    /// <summary>Answers a question; with a server that streams, the answer appears as it is written.</summary>
    private async Task AnswerAsync(IDevFactoryApi client, AskRequest request, ReadContext context, CancellationToken ct)
    {
        if (!Connection.Streams)
        {
            var whole = await client.AskAsync(request, ct);
            Reply(Entry.Assistant("answer", whole.Answer));
            status = IsDemo ? "" : T("{0} tokens.", whole.Tokens);
            return;
        }
        var history = busy!.History;
        var entry = Entry.Assistant("answer", "");
        entry.Streaming = true;
        Reply(entry);
        Notify();
        var looked = new List<string>();
        try
        {
            var tools = Tools(context.Root, context.Files, call =>
            {
                looked.Add(ProjectTools.Describe(call));
                entry.Looked = looked.ToList();
                Notify();
            });
            var (reply, tokens, _) = await ToolLoop.AskAsync(use =>
            {
                entry.Text = ""; // what it said before looking at something is not the answer
                return client.AskStreamAsync(use.In(request), piece =>
                {
                    entry.Text += piece;
                    Notify();
                }, ct);
            }, tools, ct);
            entry.Text = reply.Answer.Length > 0 ? reply.Answer : entry.Text;
            status = IsDemo ? "" : T("{0} tokens.", tokens);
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

    private async Task ProposeAsync(
        IDevFactoryApi client, string kind, string instruction, string request, ReadContext context, string? about, CancellationToken ct)
    {
        var (root, thread) = (context.Root, busy!.Thread);
        var earlier = conversation;
        var earlierRoot = proposalRoot;
        var shown = Changes.Where(c => Previews.BlocksLeft(c) is not null).ToList();
        await Previews.WithdrawAllAsync(); // a new round replaces what is shown in the files
        ProposalConversation next;
        Proposal proposal;
        var looked = new List<string>();
        try
        {
            var files = await Context.RereadAsync(root, context.Files);
            if (earlier is null || earlierRoot is null || !Workspace.SamePath(root, earlierRoot) || proposalThread != thread)
            {
                next = new ProposalConversation(kind, files, context.Selection, context.Active); // another chat or repository: nothing to refine
            }
            else
            {
                next = earlier;
                next.Kind = kind;
                next.Follow(files, context.Selection, context.Active);
            }
            var asked = next.Request(request, about);
            var tools = Tools(root, asked.Files, call =>
            {
                looked.Add(ProjectTools.Describe(call));
                if (busy is { } running)
                {
                    running.Label = $"{looked[looked.Count - 1]}…";
                    Notify();
                }
            });
            (proposal, var tokens, var opened) = await ToolLoop.AskAsync(use => client.ProposeAsync(use.In(asked), ct), tools, ct);
            ct.ThrowIfCancellationRequested();
            if (await OverwrittenAsync(root, proposal, [.. asked.Files, .. opened]) is { } unread)
            {
                throw new InvalidOperationException(T("The model wanted to replace {0} without having read it whole, so nothing was changed. Add the file to the message and try again.", unread));
            }
            next.Open(opened);
            status = IsDemo ? "" : T("{0} tokens.", tokens);
        }
        catch
        {
            await ShowAgainAsync(earlierRoot, shown);
            throw;
        }
        await PresentAsync(next, instruction, proposal, root, thread, context.Active, looked, Settings.ProposalMode);
    }

    /// <summary>Nothing came: what was waiting for a decision goes back to the files.</summary>
    private async Task ShowAgainAsync(string? root, IReadOnlyList<PendingChange> shown)
    {
        foreach (var pending in shown)
        {
            await ShowQuietlyAsync(root!, pending, reveal: false);
        }
    }

    /// <summary>Lets the agent do a task in a copy of the project, and shows what it changed as a proposal.</summary>
    private async Task WorkAsync(IDevFactoryApi client, string task, string request, ReadContext context, string? about, CancellationToken ct)
    {
        if (Connection.Info?.Can("agent") != true)
        {
            throw new InvalidOperationException(T("This server does not offer the agent mode: it is an old version, or it is switched off there."));
        }
        var (root, thread) = (context.Root, busy!.Thread);
        var goesOn = conversation is not null && proposalRoot is not null && Workspace.SamePath(root, proposalRoot) && proposalThread == thread;
        var undecided = goesOn ? Changes.Where(c => c.Status == ChangeStatus.Pending).ToList() : [];
        var shown = Changes.Where(c => Previews.BlocksLeft(c) is not null).ToList();
        var shownRoot = proposalRoot;
        await Previews.WithdrawAllAsync(); // the files as they are, without what is only proposed
        AgentResult result;
        try
        {
            result = await agent.RunAsync(client, Connection.Info, request, context, about, undecided.Select(c => new WantedFile(c.Path, c.After)).ToList(), ct);
        }
        catch
        {
            await ShowAgainAsync(shownRoot, shown);
            throw;
        }
        if (result.Failure is OperationCanceledException)
        {
            Reply(Entry.Note(T("Cancelled.")));
        }
        else if (result.Failure is { } failure)
        {
            TellFailure(failure);
        }
        if (result.Changes.Count == 0 && undecided.Count == 0)
        {
            await ShowAgainAsync(shownRoot, shown); // of another chat: still to be decided
            return;
        }
        var existing = new HashSet<string>(result.Files.Select(f => f.Path));
        var proposal = new Proposal(
            result.Summary,
            result.Changes.Select(c => new Change(c.Path, c.Content is null ? "delete" : existing.Contains(c.Path) ? "modify" : "create", c.Content ?? "", "")).ToList(),
            result.Tokens);
        var how = Settings.AgentPermissions == "auto" && result.Sound ? "auto" : Settings.ProposalMode == "diff" ? "diff" : "review";
        if (goesOn)
        {
            conversation = null; // the new proposal already has what was left to decide
        }
        await PresentAsync(new ProposalConversation("edit", result.Files, null, context.Active), task, proposal, root, thread, context.Active, [], how);
    }

    /// <summary>Makes a proposal the live one, and shows it: in the files, written at once or only listed.</summary>
    private async Task PresentAsync(
        ProposalConversation next, string instruction, Proposal proposal, string root, string thread, string? active, IReadOnlyList<string> looked, string how)
    {
        if (next != conversation)
        {
            var left = Changes.Where(c => c.Status == ChangeStatus.Pending).Select(c => c.Path).ToList();
            if (left.Count > 0)
            {
                Reply(Entry.Note(T("Withdrawn without deciding: {0} (from another chat or repository).", string.Join(", ", left))));
            }
            conversationNumber++;
            round = 0;
        }
        next.Accept(instruction, proposal);
        conversation = next;
        proposalRoot = root;
        proposalThread = thread;
        round++;
        proposalEntry = Reply(new Entry
        {
            Role = "assistant",
            Kind = "proposal",
            Summary = proposal.Summary,
            Conversation = conversationNumber,
            Round = round,
            Files = Entry.Changes(next.Changes.Select(c => new FileChange(c.Path, c.Action, c.Counts.Added, c.Counts.Removed))),
            Looked = looked.Count > 0 ? looked : null,
        }).Id;
        if (next.Changes.Count == 0)
        {
            status = T("No changes proposed.");
        }
        else if (how == "auto")
        {
            await AcceptEverythingAsync(next, root);
        }
        else
        {
            await ShowInFilesAsync(next, proposal, root, active, how);
        }
    }

    private async Task AcceptEverythingAsync(ProposalConversation next, string root)
    {
        var waiting = false;
        foreach (var pending in next.Changes.Where(c => c.Action != "delete").ToList())
        {
            if (pending.Sensitive)
            {
                // Never written without the developer: it waits in the file, block by block.
                waiting = await ShowQuietlyAsync(root, pending, reveal: !waiting) || waiting;
            }
            else
            {
                await ApplyAsync(pending.Id);
            }
        }
        int applied = next.Changes.Count(c => c.Status == ChangeStatus.Applied), left = next.Changes.Count(c => c.Status == ChangeStatus.Pending);
        status = left > 0
            ? T("Accepted automatically in {0} file(s); {1} left for you to decide (sensitive or deleted files, or ones you said no to).", applied, left)
            : T("Accepted automatically in {0} file(s). Ctrl+Z undoes it in each file.", applied);
        RoundDecided();
    }

    private async Task ShowInFilesAsync(ProposalConversation next, Proposal proposal, string root, string? active, string how)
    {
        var visible = 0;
        if (how == "review")
        {
            // Go to the open file's change, else to one of this round; those still undecided from before come last.
            int Rank(PendingChange c) => c.Path == active ? 0 : proposal.Changes.Any(p => string.Equals(p.Path, c.Path, StringComparison.OrdinalIgnoreCase)) ? 1 : 2;
            foreach (var pending in next.Changes.OrderBy(Rank).ToList())
            {
                if (await ShowQuietlyAsync(root, pending, reveal: visible == 0))
                {
                    visible++;
                }
            }
            if (visible == 0 && next.Changes.FirstOrDefault(c => c.Status == ChangeStatus.Pending) is { } first)
            {
                await ShowDiffAsync(first.Id); // nothing can go in the files (deleted ones): still show something
            }
        }
        status = visible > 0
            ? T("The changes are in the file: green is added, red is removed, yellow is changed. Keep or discard each one there (Alt+Y / Alt+N), or everything here.")
            : T("{0} file(s) with changes. Check the diff and apply what you want; write another instruction to refine it.", next.Changes.Count);
    }

    /// <summary>A file the model takes for new but is there, and it never saw whole: writing it would lose what it has.</summary>
    private async Task<string?> OverwrittenAsync(string root, Proposal proposal, IReadOnlyList<SourceFile> seen)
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

    /// <summary>Shows a change in its file without asking anything; if it cannot, the panel says why and the rest go on.</summary>
    private async Task<bool> ShowQuietlyAsync(string root, PendingChange pending, bool reveal)
    {
        try
        {
            return await Previews.ShowAsync(root, pending, focus: false, reveal);
        }
        catch (Exception ex)
        {
            pending.Note = T("Could not be shown in the file: {0}", ex.Message);
            return false;
        }
    }

    private async Task ReviewChangesAsync(IDevFactoryApi client, string request, CancellationToken ct)
    {
        var root = Context.AnyRoot ?? throw new InvalidOperationException(T("Open a folder or a file of the repository so Patogramer knows what to review."));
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
        Reply(new Entry { Role = "assistant", Kind = "review", Source = source, Summary = review.Summary, Findings = review.Findings, Root = root });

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
            await RunCheckAsync(proposalThread);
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
            "create" => T("{0} (new file proposed by Patogramer)", pending.Path),
            "delete" => T("{0} (deletion proposed by Patogramer)", pending.Path),
            _ => T("{0} (change proposed by Patogramer)", pending.Path),
        };
        await GuardAsync(async () => await Ide.ShowDiffAsync(pending.Path, await Ide.ReadAsync(Workspace.ToFull(root, pending.Path)), pending.After, title));
    }

    /// <summary>Shows a change inside its file (or goes to it if it is already shown).</summary>
    public async Task ShowInFileAsync(string id)
    {
        if (Pending(id) is { } pending && proposalRoot is { } root)
        {
            await GuardAsync(() => Previews.ShowAsync(root, pending, focus: true, reveal: true));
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
            // Shown in its file or not, a sensitive one is never kept in bulk without a yes (WriteAsync asks for the rest).
            if (pending.Sensitive && Previews.BlocksLeft(pending) is not null && !await InlinePreviews.ConfirmSensitiveAsync(Ide, pending))
            {
                break;
            }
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
    /// <param name="thread">The chat that shows it (the open one by default).</param>
    public async Task RunCheckAsync(string? thread = null)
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
                : T("No tests or build found to run: set the command in Tools > Options > Patogramer.");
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
        History.Add(Entry.User("check", T("Run the check: {0}", command), saved, root), thread);
        await WithBusyAsync(T("Running {0}…", command), async ct =>
        {
            var result = await Check.RunAsync(command, root, ct);
            Reply(new Entry { Role = "assistant", Kind = "check", Command = result.Command, ExitCode = result.ExitCode, Output = result.Output });
            status = result.ExitCode == 0 ? T("{0} passes.", command) : T("{0} fails: press Fix it to send the error to the assistant.", command);
        }, thread);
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
            case "agentPermissions": await SetAgentPermissionsAsync(message.Value<string>("value") ?? ""); break;
            case "answer": Answer(id, message.Value<string>("value") ?? "", message.Value<string>("text") ?? ""); break;
            case "retry": await RetryAsync(); break;
            case "doIt": await DoItAsync(id); break;
            case "starter": await StarterAsync(message.Value<string>("action") ?? ""); break;
            case "openLink": await OpenLinkAsync(id, message.Value<string>("text") ?? ""); break;
            case "openFile":
                if (Context.Root is { } root)
                {
                    await GuardAsync(() => Ide.ShowAsync(Workspace.ToFull(root, message.Value<string>("path") ?? ""), 0, focus: true));
                }
                break;
            case "learnProject": await LearnProjectAsync(); break;
            case "explore":
                explore = on;
                Notify();
                break;
            case "includeGuide":
                guide.Include = on;
                Notify();
                break;
            case "addOpenFiles": Context.Add(Ide.OpenFiles()); break;
            case "clearHistory": await ClearHistoryAsync(); break;
            case "commitMessage": await CommitMessageAsync(); break;
            case "prDescription": await PullRequestAsync(); break;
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
                if (History.Find(id) is { Kind: "answer" or "agent", Text: { } text })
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
        agentPermissions = Settings.AgentPermissions,
        prompt = PromptView(),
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
        guide = guide.View(),
        explore = new { available = CanExplore, on = explore },
        history = HistoryView(),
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
                note = c.Note ?? "",
                blocks = Previews.BlocksLeft(c),
                added = c.Counts.Added,
                removed = c.Counts.Removed,
            }),
        },
        job = jobs.Current,
        jobs = jobs.List,
    };

    private JObject? PromptView()
    {
        if (asking is not { } question)
        {
            return null;
        }
        var view = JObject.FromObject(question.Prompt, JsonSerializer.Create(Json.Panel));
        view["id"] = question.Id;
        return view;
    }

    private IEnumerable<JObject> HistoryView()
    {
        var failed = FailedMessage() is null ? null : History.All[History.All.Count - 1].Id;
        return History.All.Select(entry => EntryView(entry, failed));
    }

    private JObject EntryView(Entry entry, string? failed)
    {
        var view = JObject.FromObject(entry, JsonSerializer.Create(Json.Panel));
        if (entry.Streaming != true && LinksOf(entry) is { Count: > 0 } found)
        {
            view["links"] = new JArray(found);
        }
        if (entry.Id == failed)
        {
            view["retry"] = true;
        }
        if (entry.Kind == "answer" && entry.Streaming != true)
        {
            view["doable"] = QuestionOf(entry.Id) is not null;
        }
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

    private sealed class Running(string label, CancellationTokenSource stop, ChatHistory history, string thread)
    {
        public string Label { get; set; } = label;

        public CancellationTokenSource Stop { get; } = stop;

        public ChatHistory History { get; } = history;

        /// <summary>The conversation its replies go to.</summary>
        public string Thread { get; } = thread;
    }
}
