using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace DevFactory.Core;

/// <summary>Extra context for one message.</summary>
/// <param name="Label">How the chat names it.</param>
/// <param name="About">The message is about these files, instead of the open one and those added.</param>
public sealed record Attachment(string Text, string Label, (string Root, IReadOnlyList<string> Files)? About = null);

/// <summary>
/// Everything the panel shows, and every action it offers. The parts live in their own classes. It runs on one
/// thread (Visual Studio's main thread): nothing here uses ConfigureAwait(false).
/// </summary>
public sealed class Controller : IDisposable
{
    private const string UnattendedKey = "unattendedAgreed";
    private readonly string dataFolder;
    private readonly GitWriter git;
    private readonly Agent agent;
    private readonly Assistant assistant;
    private readonly ProjectCheck check;

    /// <summary>The messages sent since Visual Studio opened, as they were written, to send them again.</summary>
    private readonly Dictionary<string, (string Mode, string Text, Attachment? Extra)> sent = [];

    /// <summary>The chats whose changes are all decided: their check runs as soon as nothing else does there.</summary>
    private readonly HashSet<string> checkSoon = [];

    /// <summary>The model may look at the project by itself.</summary>
    private bool explore;
    private string connectedTo;

    /// <summary>Why the chat cannot be read or kept, if it cannot.</summary>
    private string historyError = "";

    public Controller(IIde ide, ClientSettings settings, string? dataFolder = null)
    {
        Ide = ide;
        Settings = settings;
        this.dataFolder = dataFolder ?? Files.DataFolder;
        Memory = new Memory(Path.Combine(this.dataFolder, "memory.json"));
        Tokens = new ApiTokenStore(Path.Combine(this.dataFolder, "api-token.bin"));
        History = LoadHistory();
        Tasks = new Tasks(this);
        Context = new ContextFiles(this);
        Links = new ChatLinks(this);
        Connection = new Connection(this);
        Proposals = new LiveProposals(this, RoundsFolder);
        Conversations = new Conversations(this);
        Jobs = new Jobs(this);
        Guide = new GuideReader(this);
        Pages = new Pages(this);
        git = new GitWriter(this);
        check = new ProjectCheck(this);
        agent = new Agent(this, RunsFolder);
        assistant = new Assistant(this, agent);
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

    public Tasks Tasks { get; }

    public ContextFiles Context { get; }

    public ChatLinks Links { get; }

    public Connection Connection { get; }

    public LiveProposals Proposals { get; }

    public InlinePreviews Previews => Proposals.Previews;

    public Conversations Conversations { get; }

    public Jobs Jobs { get; }

    public GuideReader Guide { get; }

    public Pages Pages { get; }

    public bool IsDemo => Connection.Demo;

    public string Mode { get; private set; } = "ask";

    /// <summary>Tells apart what is kept for each solution.</summary>
    private string SolutionKey => Workspace.HexHash((Ide.Solution ?? Ide.WorkspaceFolder ?? "").ToLowerInvariant()).Substring(0, 16);

    private string RoundsFolder => Path.Combine(dataFolder, "rounds", SolutionKey);

    private string RunsFolder => Path.Combine(dataFolder, "runs", SolutionKey);

    public void Dispose()
    {
        Settings.Saved -= OnSettingsSaved;
        Tasks.CancelAll();
        Jobs.Stop();
        Proposals.Dispose();
    }

    // --- What the parts use ----------------------------------------------------------------------------
    /// <summary>Redraws the panel.</summary>
    public void Notify() => Changed?.Invoke();

    public string SessionPath(string issuer) => Path.Combine(dataFolder, Path.GetFileName(SignInSession.DefaultStorePath(issuer)));

    /// <summary>Runs an action whose errors are shown under the message box.</summary>
    public async Task GuardAsync(Func<Task> action)
    {
        Tasks.Fail("");
        try
        {
            await action();
        }
        catch (Exception ex)
        {
            Tasks.Fail(ex.Message);
        }
        Notify();
    }

    // --- Settings and solution ----------------------------------------------------------------------------
    private string ConnectionKey() => $"{Settings.ServerUrl}|{Settings.DemoMode}|{Settings.RememberSignIn}";

    private void OnSettingsSaved()
    {
        if (connectedTo != ConnectionKey())
        {
            connectedTo = ConnectionKey();
            Jobs.Stop();
            _ = Connection.ConnectAsync(quiet: true);
        }
        check.Forget();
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
        Tasks.Say(Settings.ProposalMode switch
        {
            "auto" => T("Auto: changes are written at once (Ctrl+Z undoes them). Sensitive files wait for you."),
            "review" => T("Human in the loop: you decide every change in the file."),
            _ => T("Changes will only be shown as a diff."),
        });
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
        Tasks.Say(value == "auto"
            ? T("Without asking: the agent works on its own and writes the result if the check passes. Sensitive files wait for you.")
            : T("Asking: the agent needs your yes for each change and command, and you decide on the result."));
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

    /// <summary>Whether the agent shows its plan and waits before changing anything.</summary>
    public void SetAgentPlan(bool on)
    {
        Settings.AgentPlan = on;
        Tasks.Say(on ? T("The agent shows you its plan before it changes anything.") : T("The agent starts without showing you its plan."));
        Settings.Save();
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
            await Guide.LearnAsync();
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

    public void SetExplore(bool on)
    {
        explore = on;
        Notify();
    }

    /// <summary>Another solution was opened: its own conversations and context.</summary>
    public async Task SolutionChangedAsync()
    {
        Tasks.CancelAll();
        await Proposals.DropAsync();
        Context.Reset();
        historyError = "";
        History = LoadHistory();
        Proposals.Snapshots.Use(RoundsFolder);
        agent.Use(RunsFolder);
        Links.Forget();
        Jobs.List = null;
        checkSoon.Clear();
        check.Forget();
        Notify();
    }

    private ChatHistory LoadHistory()
    {
        var path = Path.Combine(dataFolder, "history", $"{SolutionKey}.json");
        string? saved = null;
        try
        {
            saved = File.Exists(path) ? File.ReadAllText(path) : null;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            historyError = ex.Message;
        }
        return new ChatHistory(saved, text =>
        {
            try
            {
                Files.WriteAtomic(path, System.Text.Encoding.UTF8.GetBytes(text));
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                historyError = ex.Message; // the chat goes on, it is just not kept
            }
        });
    }

    // --- Running ------------------------------------------------------------------------------------------
    public void SetMode(string id)
    {
        if (Core.Mode.All.Any(m => m.Id == id) && id != Mode)
        {
            Mode = id;
            Notify();
        }
    }

    /// <summary>Sends the text with the current mode, or the command of the team it names ("/name ...").</summary>
    public async Task RunAsync(string text, Attachment? extra = null)
    {
        if (!Tasks.CanStart())
        {
            return;
        }
        var typed = text.Trim();
        (string Mode, string Text)? command = null;
        if (extra is null && typed.StartsWith("/", StringComparison.Ordinal))
        {
            command = await Pages.CommandAsync(typed);
            if (!Tasks.CanStart())
            {
                return; // something else started meanwhile
            }
        }
        var current = Core.Mode.All.First(m => m.Id == (command?.Mode ?? Mode));
        var input = command?.Text ?? typed;
        if (input.Length == 0 && !current.Optional)
        {
            Tasks.Fail(current.Id == "ask" ? T("Write the question.") : T("Describe what you want."));
            Notify();
            return;
        }
        string[] label = extra is null ? [] : [extra.Label];
        var files = current.SendsFiles ? extra?.About?.Files ?? Context.Names() : [];
        var earlier = History.All.ToList();
        var message = History.Add(Entry.User(current.Id, typed.Length > 0 ? typed : current.Texts.Label, current.SendsFiles ? [.. files, .. label] : []));
        var thread = History.Current.Id;
        Links.Forget();
        sent[message.Id] = (Mode, typed, extra);
        await Tasks.RunAsync(current.Texts.Working, async task =>
        {
            var client = await Connection.EnsureAsync();
            if (current.Id == "review")
            {
                await assistant.ReviewChangesAsync(client, task, input);
                return;
            }
            if (current.Id == "job")
            {
                await Jobs.StartAsync(client, input, task);
                return;
            }
            var noneIsFine = Explores || current.Id == "agent" ? input.Length > 0 : current.Id == "ask" && Guide.Ready;
            var context = await Context.ReadAsync(task.Ct, noneIsFine, extra?.About);
            task.Ct.ThrowIfCancellationRequested();
            var names = context.Files.Select(f => f.Path).ToList();
            message.Root = context.Root;
            message.Files = Entry.Names([.. names, .. label]);
            List<string> extras = [ContextText.OpenFile(context.Active), extra?.Text ?? "", .. Context.Extras(context.Problems)];
            if (extra is null)
            {
                // One that brings its own (the answer to apply, the output to fix) is about that and nothing else.
                extras.Add(ContextText.Conversation(earlier, ContextText.MaxText - ContextText.With(input, extras).Length, talkOnly: current.Id != "ask"));
            }
            var known = string.Join("\n\n", new[] { ProjectNotes.Read(context.Root), await Guide.TextForAsync(context.Root, input, names) }.Where(t => t.Length > 0));
            var question = new Question(input, ContextText.With(input, extras), context, known.Length > 0 ? known : null);
            await (current.Id switch
            {
                "ask" => assistant.AnswerAsync(client, task, question),
                "agent" => assistant.WorkAsync(client, task, question),
                _ => assistant.ProposeAsync(client, task, current.Kind!, question),
            });
        });
        await FlushCheckAsync(thread);
    }

    /// <summary>The agent's message of the open chat that stopped half way, if it can go on: nothing was asked after it.</summary>
    private string? StoppedRun() =>
        !Tasks.IsBusy() && History.All.LastOrDefault(e => e.IsUser ? e.Mode != "check" : e.Kind == "agent") is { IsUser: false } last && agent.CanResume(last.Id) ? last.Id : null;

    /// <summary>Goes on with what the agent was doing when it stopped, with all it knew.</summary>
    public async Task ResumeAsync()
    {
        if (StoppedRun() is not { } from || agent.Stopped(from) is not { } saved || !Tasks.CanStart())
        {
            return;
        }
        var thread = History.Current.Id;
        History.Add(Entry.User("agent", T("Go on from where it stopped"), saved.Files, saved.Root));
        Links.Forget();
        await Tasks.RunAsync(
            Core.Mode.All.First(m => m.Id == "agent").Texts.Working,
            async task => await assistant.ResumeAsync(await Connection.EnsureAsync(), task, saved, from));
        await FlushCheckAsync(thread);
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
        var before = all[all.Count - 2];
        var at = before.Kind == "answer" || (before.Kind == "agent" && !agent.CanResume(before.Id)) ? all.Count - 3 : all.Count - 2;
        return at >= 0 && all[at].IsUser && sent.ContainsKey(all[at].Id) ? all[at].Id : null;
    }

    /// <summary>Sends again the message that failed or was cancelled, in place of it.</summary>
    public async Task RetryAsync()
    {
        if (Tasks.IsBusy() || FailedMessage() is not { } id)
        {
            return;
        }
        var message = sent[id];
        sent.Remove(id);
        History.RemoveFrom(id);
        SetMode(message.Mode);
        await RunAsync(message.Text, message.Extra);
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
        if (Tasks.IsBusy() || QuestionOf(answerId) is not { } question || History.Find(answerId) is not { Kind: "answer", Text: { } answer })
        {
            return;
        }
        await GuardAsync(() => Links.OpenAskedAsync(question));
        SetMode("edit");
        await RunAsync(T("Make the change from your answer in the file."), new Attachment(ContextText.FromAnswer(question.Text ?? "", answer), T("your answer")));
    }

    /// <summary>The buttons of the welcome.</summary>
    public async Task StarterAsync(string action)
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
    public bool Explores => explore && CanExplore;

    // --- Reviews --------------------------------------------------------------------------------------------
    /// <summary>Reviews what is proposed, before it is applied.</summary>
    public async Task ReviewProposalAsync()
    {
        var live = Proposals.Current;
        var diff = string.Concat((live?.Undecided ?? []).Select(c => c.UnifiedDiff()));
        if (live is null || diff.Length == 0)
        {
            Tasks.Fail(T("There are no pending changes to review."));
            Notify();
            return;
        }
        if (!Tasks.CanStart())
        {
            return;
        }
        History.Add(Entry.User("review", T("Review the proposal")));
        await Tasks.RunAsync(T("Reviewing the proposal…"), async task => await assistant.ReviewAsync(
            await Connection.EnsureAsync(), task, diff, "Review this proposed change before it is applied.", T("The proposal, before applying it"), live.Root));
    }

    /// <summary>Asks for a fix of a finding of a review, or of all those left.</summary>
    public async Task FixFindingsAsync(string entryId, int? index = null)
    {
        if (History.Find(entryId) is not { Findings: { } all, Root: { } root } entry || !Tasks.CanStart())
        {
            return;
        }
        var asked = entry.Asked ?? [];
        var chosen = Enumerable.Range(0, all.Count).Where(i => index is null ? !asked.Contains(i) : i == index).ToList();
        if (chosen.Count == 0)
        {
            return;
        }
        entry.Asked = asked.Union(chosen).ToList();
        History.Persist();
        var findings = chosen.Select(i => all[i]).ToList();
        SetMode("fix");
        await RunAsync(
            findings.Count == 1 ? T("Fix this, in {0}: {1}", $"{findings[0].Path}:{findings[0].Line}", findings[0].Message) : T("Fix the {0} findings of the review.", findings.Count),
            new Attachment(ContextText.Findings(findings), T("the review"), (root, findings.Select(f => f.Path).Distinct().ToList())));
    }

    public Task OpenFindingAsync(string entryId, int index) => GuardAsync(async () =>
    {
        if (History.Find(entryId) is { Findings: { } findings, Root: { } root } && index >= 0 && index < findings.Count)
        {
            await Ide.ShowAsync(Workspace.ToFull(root, findings[index].Path), findings[index].Line - 1, focus: true);
        }
    });

    // --- The project check ----------------------------------------------------------------------------------
    /// <summary>Every change of the round of a chat is decided: maybe run the check.</summary>
    internal void Decided(string thread)
    {
        if (Settings.CheckAfterApply)
        {
            checkSoon.Add(thread);
            _ = FlushCheckAsync(thread);
        }
    }

    private async Task FlushCheckAsync(string thread)
    {
        if (!Tasks.IsBusy(thread) && checkSoon.Remove(thread))
        {
            await check.RunAsync(thread);
        }
    }

    public string? CheckCommand() => check.Command();

    public Task RunCheckAsync() => check.RunAsync();

    /// <summary>Asks for a fix of what makes the check fail, with its output.</summary>
    public async Task FixCheckAsync(string entryId)
    {
        if (History.Find(entryId) is { Kind: "check" } entry)
        {
            SetMode("fix");
            await RunAsync(
                T("Fix what makes {0} fail.", entry.Command!),
                new Attachment(ContextText.CheckFailed(entry.Command!, entry.ExitCode ?? 1, entry.Output ?? ""), T("output of {0}", entry.Command!)));
        }
    }

    // --- Conversations and Git -----------------------------------------------------------------------------
    public Task NewConversationAsync() => Conversations.NewAsync();

    public Task DeleteConversationAsync() => Conversations.RemoveAsync();

    public Task PickConversationAsync() => Conversations.PickAsync();

    public Task SearchHistoryAsync() => Conversations.SearchAsync();

    public Task ExportConversationAsync() => GuardAsync(Conversations.ExportAsync);

    public async Task ClearHistoryAsync()
    {
        if (await Conversations.ClearAsync())
        {
            Proposals.Snapshots.Clear();
            agent.ForgetRuns();
        }
    }

    public Task CommitMessageAsync() => Tasks.CanStart() ? git.CommitMessageAsync() : Task.CompletedTask;

    public Task PullRequestAsync() => Tasks.CanStart() ? git.PullRequestAsync() : Task.CompletedTask;

    // --- From the editor -------------------------------------------------------------------------------------
    /// <summary>Sends a message about some lines of a file (0-based): the lightbulb and the chat in the editor use it.</summary>
    public async Task RunOnAsync(string path, int first, int last, string newMode, string text)
    {
        if (!Tasks.CanStart())
        {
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

    // --- The panel --------------------------------------------------------------------------------------------
    /// <summary>A message from the panel (media/panel.js). The result, if any, is a message for it.</summary>
    public Task<object?> HandleAsync(JObject message) => PanelMessages.HandleAsync(this, message);

    /// <summary>What the panel draws. Only data: no tokens.</summary>
    public object State() => new
    {
        language = Language,
        modes = Core.Mode.All.Select(m => new { id = m.Id, label = m.Texts.Label, placeholder = m.Texts.Placeholder, optional = m.Optional }),
        mode = Mode,
        proposalMode = Settings.ProposalMode,
        agentPermissions = Settings.AgentPermissions,
        agentPlan = new { available = Connection.Info?.Can("agent_plan") == true, on = Settings.AgentPlan },
        prompt = PromptView(),
        connection = Connection.View(),
        busy = Tasks.Busy,
        status = Tasks.Status,
        error = Tasks.Error.Length > 0 ? Tasks.Error : historyError,
        elsewhere = Tasks.Elsewhere(),
        context = Context.View(),
        failure = Context.FailureView(),
        related = Context.IncludeRelated,
        pages = Pages.Available,
        commands = Pages.Commands,
        page = Pages.View(),
        thread = new { title = History.Current.Title, count = History.List.Count, tokens = History.Current.Tokens },
        focus = Conversations.TakeFocus(),
        check = CheckCommand() ?? "",
        guide = Guide.View(),
        explore = new { available = CanExplore, on = explore },
        history = HistoryView(),
        resume = StoppedRun() is not null,
        proposal = Proposals.View(),
        job = Jobs.Current,
        jobs = Jobs.List,
    };

    private JObject? PromptView()
    {
        if (Tasks.Asking is not var (id, prompt))
        {
            return null;
        }
        var view = JObject.FromObject(prompt, JsonSerializer.Create(Json.Panel));
        view["id"] = id;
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
        if (entry.Streaming != true && Links.Of(entry) is { Count: > 0 } found)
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
            view["live"] = Proposals.IsLive(entry);
            view["undo"] = Proposals.Snapshots.Has(entry.Id);
        }
        else if (entry.Kind == "job")
        {
            view["live"] = Jobs.Current?.Id == entry.Job;
        }
        return view;
    }
}
