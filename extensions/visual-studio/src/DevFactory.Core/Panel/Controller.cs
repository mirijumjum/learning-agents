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

    /// <summary>The new version that the developer does not want to hear about again.</summary>
    private const string DismissedKey = "dismissedVersion";
    private readonly string dataFolder;
    private readonly GitWriter git;
    private readonly Agent agent;
    private readonly Assistant assistant;
    private readonly ProjectCheck check;
    private readonly FirstSteps firstSteps;

    /// <summary>The messages sent since Visual Studio opened, as they were written, to send them again.</summary>
    private readonly Dictionary<string, (string Mode, string Text, Attachment? Extra, string? Again)> sent = [];

    /// <summary>The chats whose changes are all decided: their check runs as soon as nothing else does there.</summary>
    private readonly HashSet<string> checkSoon = [];

    /// <summary>The mode of each tab.</summary>
    private string chatMode = "ask", agentMode = "agent";

    /// <summary>The model may look at the project by itself.</summary>
    private bool explore;
    private string connectedTo;

    /// <summary>Why the chat cannot be read or kept, if it cannot.</summary>
    private string historyError = "";

    /// <summary>What the panel said of the caret and its file the last time.</summary>
    private string caretView = "";

    public Controller(IIde ide, ClientSettings settings, string? dataFolder = null)
    {
        Ide = ide;
        Settings = settings;
        this.dataFolder = dataFolder ?? Files.DataFolder;
        Memory = new Memory(Path.Combine(this.dataFolder, "memory.json"));
        Tokens = new ApiTokenStore(Path.Combine(this.dataFolder, "api-token.bin"));
        History = LoadHistory();
        firstSteps = new FirstSteps(Memory, experienced: History.All.Any() || History.Chats.Count > 1);
        Tasks = new Tasks(this);
        Queue = new TaskQueue(this, StartTaskAsync);
        Typing = new TypingHelp(this);
        Completions = new Completions(this);
        NextEdits = new NextEdits(this);
        Corrections = new CorrectionWatch(this);
        Context = new ContextFiles(this);
        HalfWay = new HalfWay(this);
        Links = new ChatLinks(this);
        Connection = new Connection(this);
        Proposals = new LiveProposals(this, RoundsFolder);
        Conversations = new Conversations(this);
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

    /// <summary>The version of the extension, to know if there is a newer one.</summary>
    public string Version { get; set; } = "";

    public IIde Ide { get; }

    public ClientSettings Settings { get; }

    public ApiTokenStore Tokens { get; }

    public Memory Memory { get; }

    public ChatHistory History { get; private set; }

    public Tasks Tasks { get; }

    public TaskQueue Queue { get; }

    public TypingHelp Typing { get; }

    public Completions Completions { get; }

    public NextEdits NextEdits { get; }

    public CorrectionWatch Corrections { get; }

    public HalfWay HalfWay { get; }

    public ContextFiles Context { get; }

    public ChatLinks Links { get; }

    public Connection Connection { get; }

    public LiveProposals Proposals { get; }

    public InlinePreviews Previews => Proposals.Previews;

    public Conversations Conversations { get; }

    public GuideReader Guide { get; }

    public Pages Pages { get; }

    public bool IsDemo => Connection.Demo;

    public string Mode => History.Current switch
    {
        { Agent: false } => chatMode,
        { Entries.Count: > 0 } => "agent", // a task goes on with the agent
        _ => agentMode,
    };

    /// <summary>Tells apart what is kept for each solution.</summary>
    private string SolutionKey => Workspace.HexHash((Ide.Solution ?? Ide.WorkspaceFolder ?? "").ToLowerInvariant()).Substring(0, 16);

    private string RoundsFolder => Path.Combine(dataFolder, "rounds", SolutionKey);

    private string RunsFolder => Path.Combine(dataFolder, "runs", SolutionKey);

    public void Dispose()
    {
        Settings.Saved -= OnSettingsSaved;
        Tasks.CancelAll();
        Typing.Dispose();
        Corrections.Dispose();
        HalfWay.Dispose();
        Proposals.Dispose();
    }

    // --- What the parts use ----------------------------------------------------------------------------
    /// <summary>Redraws the panel.</summary>
    public void Notify()
    {
        Typing.Look();
        HalfWay.Look();
        Changed?.Invoke();
    }

    /// <summary>The caret has stopped somewhere else: the panel is drawn again only if it shows something else.</summary>
    public void CaretMoved()
    {
        Typing.Look();
        var view = JsonConvert.SerializeObject(new { Ide.Active?.Path, view = Context.View(), failure = Context.FailureView() });
        if (view != caretView)
        {
            caretView = view;
            Notify();
        }
    }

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
            _ = Connection.ConnectAsync(quiet: true);
        }
        check.Forget();
        _ = Queue.NextAsync();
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
            "auto" => T("The changes are written at once (Ctrl+Z undoes them). Sensitive files wait for you."),
            "review" => T("You decide on every change, in the file."),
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

    /// <summary>The other settings that the panel can change.</summary>
    public void SetSetting(string name, JToken? value)
    {
        switch (name, value)
        {
            case ("agentReview", JValue { Value: bool on }):
                Settings.AgentReview = on;
                break;
            case ("agentTestFirst", JValue { Value: bool on }):
                Settings.AgentTestFirst = on;
                break;
            case ("completions", JValue { Value: bool on }):
                Settings.Completions = on;
                break;
            case ("completionsContext", JValue { Value: bool on }):
                Settings.CompletionsContext = on;
                break;
            case ("nextEdits", JValue { Value: bool on }):
                Settings.NextEdits = on;
                break;
            case ("agentHelpers", JValue { Value: bool on }):
                Settings.AgentHelpers = on;
                break;
            case ("agentModel", JValue { Value: string model }):
                Settings.AgentModel = model;
                break;
            case ("agentMixModels", JValue { Value: bool on }):
                Settings.AgentMixModels = on;
                break;
            case ("agentMaxTokens", JValue { Value: long tokens }):
                Settings.AgentMaxTokens = (int)Math.Min(int.MaxValue, tokens);
                break;
            case ("model", JValue { Value: string model }):
                Settings.Model = model;
                break;
            default:
                return;
        }
        Settings.Save();
    }

    /// <summary>How much the agent puts into its tasks: a value for each of its settings.</summary>
    public void SetAgentLevel(string level)
    {
        if (Effort.Set(Settings, level))
        {
            Settings.Save();
        }
    }

    /// <summary>Says whether an answer was good, or takes it back. Only the kind of work goes to the server.</summary>
    public async Task RateAsync(string id, bool good)
    {
        if (Ratings.KindOf(History.All, id) is not { } kind || History.Find(id) is not { } entry)
        {
            return;
        }
        var before = entry.Rating;
        void Mark(bool? rating)
        {
            entry.Rating = rating;
            if (entry.Kind == "proposal" && History.ThreadOf(id) is { } chat)
            {
                Proposals.Of(chat.Id)?.Conversation.Judge(entry.Summary ?? "", rating != false);
            }
        }
        Mark(before == good ? null : good);
        Notify();
        await GuardAsync(async () =>
        {
            try
            {
                await (await Connection.EnsureAsync()).RateAsync(new Rating(kind, entry.Rating, before), CancellationToken.None);
            }
            catch
            {
                Mark(before);
                throw;
            }
            finally
            {
                History.Persist();
            }
        });
    }

    /// <summary>The version to tell the developer about, if there is a newer one.</summary>
    private NewVersion? NewVersion() => NewVersions.Find(Connection.Who?.Extensions, Version, Memory.Get<string>(DismissedKey), Language);

    public void DownloadUpdate()
    {
        if (NewVersion() is { Url.Length: > 0 } update)
        {
            Ide.OpenBrowser(update.Url);
        }
    }

    public void DismissUpdate()
    {
        Memory.Set(DismissedKey, NewVersion()?.Version);
        Notify();
    }

    /// <summary>Whether to suggest code while typing in the files with an extension.</summary>
    public void SuggestIn(string extension, bool on)
    {
        if (extension.Length > 0)
        {
            var others = Settings.CompletionsOffList().Where(e => e != extension);
            Settings.CompletionsOffFor = string.Join(" ", on ? others : others.Append(extension));
            Settings.Save();
        }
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
        Queue.Pause();
        Tasks.CancelAll();
        await Proposals.DropAsync();
        Context.Reset();
        historyError = "";
        History = LoadHistory();
        Proposals.Snapshots.Use(RoundsFolder);
        agent.Use(RunsFolder);
        Links.Forget();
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
    /// <summary>Chooses the mode of the next message, in its tab.</summary>
    public async Task SetModeAsync(string id)
    {
        if (Core.Mode.All.FirstOrDefault(m => m.Id == id) is not { } wanted)
        {
            return;
        }
        if (wanted.Agent)
        {
            agentMode = id;
        }
        else
        {
            chatMode = id;
        }
        if (wanted.Agent != History.Current.Agent)
        {
            await ShowTabAsync(wanted.Agent ? "agent" : "chat");
        }
        Notify();
    }

    /// <summary>The Agent tab opens at its list of tasks, and the Chat tab at the chat that was open.</summary>
    public async Task ShowTabAsync(string tab)
    {
        if (tab == "agent")
        {
            History.NewThread(agent: true);
        }
        else
        {
            History.SwitchToChat();
        }
        await Pages.ShowAsync("");
        await Conversations.OpenedAsync();
    }

    /// <summary>Whether the open conversation can take a message; if not, it says why.</summary>
    private bool CanSend()
    {
        if (History.Current.Waiting is not null)
        {
            Tasks.Fail(T("This task waits its turn. To change it, use the pencil of the message."));
            Notify();
            return false;
        }
        return Tasks.CanStart();
    }

    /// <summary>Sends a message in the mode of the tab or in another, or the command of the team it names ("/name ...").</summary>
    /// <param name="again">What was wrong with its earlier answer.</param>
    public async Task RunAsync(string text, Attachment? extra = null, string? mode = null, string? again = null)
    {
        var wanted = mode ?? Mode;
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
        var current = Core.Mode.All.First(m => m.Id == (command?.Mode ?? wanted));
        var input = command?.Text ?? typed;
        if (input.Length == 0 && !current.Optional)
        {
            Tasks.Fail(current.Id == "ask" ? T("Write the question.") : T("Describe what you want."));
            Notify();
            return;
        }
        if (current.Agent != History.Current.Agent)
        {
            await ShowTabAsync(current.Agent ? "agent" : "chat");
        }
        if (!CanSend())
        {
            return;
        }
        if (current.Quick)
        {
            chatMode = "edit"; // what is written next refines it
        }
        string[] label = [.. extra is null ? Array.Empty<string>() : [extra.Label], .. again is null ? Array.Empty<string>() : [T("what was wrong with the earlier answer")]];
        var files = current.SendsFiles ? extra?.About?.Files ?? Context.Names() : [];
        var earlier = History.All.ToList();
        var message = History.Add(Entry.User(current.Id, typed.Length > 0 ? typed : current.Texts.Label, current.SendsFiles ? [.. files, .. label] : []));
        var thread = History.Current.Id;
        Links.Forget();
        sent[message.Id] = (wanted, typed, extra, again);
        WaitingTask? waiting = null;
        await Tasks.RunAsync(current.Id == "agent" ? T("Preparing the task…") : current.Texts.Working, async task =>
        {
            var client = await Connection.EnsureAsync();
            if (current.Id == "review")
            {
                await assistant.ReviewChangesAsync(client, task, ContextText.With(input, [again ?? ""]));
                return;
            }
            var asks = current.Id == "ask"; // a question may be about anything: it needs no file, nor a project
            var noneIsFine = asks || ((Explores || current.Id == "agent" || ContextFiles.NamesSomething(input)) && input.Length > 0);
            var context = await Context.ReadAsync(task.Ct, noneIsFine, extra?.About, asks);
            task.Ct.ThrowIfCancellationRequested();
            var names = context.Files.Select(f => f.Path).ToList();
            message.Root = context.Root.Length > 0 ? context.Root : null;
            message.Files = Entry.Names([.. names, .. label]);
            var named = await Context.NamedAsync(input, context.Root, task.Ct);
            var extras = ContextText.Fit(
                [again ?? "", ContextText.OpenFile(context.Active), extra?.Text ?? "", .. named, .. Context.Extras(context.Problems)], ContextText.MaxText - input.Length);
            if (extra is null)
            {
                // One that brings its own (the answer to apply, the output to fix) is about that and nothing else.
                extras.Add(ContextText.Conversation(earlier, ContextText.MaxText - ContextText.With(input, extras).Length, talkOnly: current.Id != "ask"));
            }
            var full = ContextText.With(input, extras);
            if (current.Id == "agent")
            {
                waiting = new WaitingTask(DateTime.UtcNow.Ticks, input, full, context.Root, names, context.Selection, context.Active);
                return;
            }
            var question = new Question(input, full, context, await GuideForAsync(context.Root, input, names));
            await (current.Id == "ask" ? assistant.AnswerAsync(client, task, question) : assistant.ProposeAsync(client, task, current.Kind!, question));
            firstSteps.Mark(s => s with { Asked = true });
        });
        if (waiting is not null)
        {
            var started = Queue.AddAsync(thread, waiting);
            if (History.Get(thread)?.Waiting is not null && History.Current.Id == thread)
            {
                await ShowTabAsync("agent"); // others go before: back to the list, to write another
                Tasks.Say(T("In the queue: it starts when there is room for it."));
                Notify();
            }
            await started;
        }
        await FlushCheckAsync(thread);
    }

    private async Task<string?> GuideForAsync(string root, string text, IReadOnlyList<string> files)
    {
        if (root.Length == 0)
        {
            return null;
        }
        var known = string.Join("\n\n", new[] { ProjectNotes.Read(root), await Guide.TextForAsync(root, text, files) }.Where(t => t.Length > 0));
        return known.Length > 0 ? known : null;
    }

    /// <summary>The turn of a task of the queue: the files, as they are now.</summary>
    private async Task StartTaskAsync(string thread, WaitingTask waiting)
    {
        await Tasks.RunAsync(Core.Mode.All.First(m => m.Id == "agent").Texts.Working, async task =>
        {
            var client = await Connection.EnsureAsync();
            var files = await Context.RereadAsync(waiting.Root, waiting.Files.Select(f => new SourceFile(f, "")).ToList());
            var context = new ReadContext(waiting.Root, waiting.Active, files, waiting.Selection, []);
            await assistant.WorkAsync(client, task, new Question(waiting.Text, waiting.Full, context, await GuideForAsync(waiting.Root, waiting.Text, waiting.Files)));
        }, thread);
        await FlushCheckAsync(thread);
    }

    /// <summary>Takes a task out of the queue. It stays in the list, to send it again.</summary>
    public void Unqueue(string thread)
    {
        Queue.Remove(thread);
        History.Add(Entry.Note(T("Taken out of the queue.")), thread);
        Notify();
    }

    /// <summary>Gives the agent what is written in the box, or what the chat has talked about, with the chat itself.</summary>
    public async Task ToAgentAsync(string text)
    {
        var chat = History.Current;
        var said = ContextText.Conversation(chat.Entries, ContextText.MaxText);
        text = text.Trim();
        if (chat.Agent || (text.Length == 0 && said.Length == 0))
        {
            await SetModeAsync("agent");
            return;
        }
        await RunAsync(
            text.Length > 0 ? text : T("Do what we have talked about in the chat."), said.Length > 0 ? new Attachment(said, T("the chat “{0}”", chat.Title)) : null, "agent");
    }

    /// <summary>Changes a message already sent and sends it again: what came after it is deleted.</summary>
    public async Task ResendAsync(string id, string text)
    {
        if (History.All.FirstOrDefault(e => e.Id == id) is not { IsUser: true, Mode: { } mode } entry || entry.Fixed == true || !Tasks.CanStart() || !await LeaveRoundsAsync(id, mayKeep: true))
        {
            return;
        }
        Queue.Remove(History.Current.Id);
        var extra = sent.TryGetValue(id, out var before) ? before.Extra : null;
        History.RemoveFrom(id);
        await RunAsync(text, extra, mode);
    }

    /// <summary>Says something to the agent while it works in the open chat.</summary>
    public void Tell(string text)
    {
        if (text.Trim() is { Length: > 0 } said)
        {
            agent.Tell(History.Current.Id, said);
        }
    }

    /// <summary>The agent goes back to one of the steps of its task, to do something else from there.</summary>
    public async Task GoBackAsync(string id, int index, string text)
    {
        text = text.Trim();
        if (agent.At(id, index) is not { } saved || text.Length == 0 || History.All.All(e => e.Id != id) || !CanSend() || !await LeaveRoundsAsync(id, mayKeep: false))
        {
            return;
        }
        var thread = History.Current.Id;
        var message = Entry.User("agent", $"{T("Back to: {0}", saved.Back!.Points[index].Label)}\n{text}", saved.Files, saved.Root);
        message.Fixed = true;
        History.Add(message);
        Links.Forget();
        await Tasks.RunAsync(
            Core.Mode.All.First(m => m.Id == "agent").Texts.Working, async task => await assistant.GoBackAsync(await Connection.EnsureAsync(), task, saved, text));
        await FlushCheckAsync(thread);
    }

    /// <summary>
    /// What was proposed after a message is no longer wanted. If some of it is in the files already, the developer
    /// decides: to undo it, or to keep it if <paramref name="mayKeep"/>. False if they change their mind.
    /// Without <paramref name="drop"/>, what is only proposed stays.
    /// </summary>
    private async Task<bool> LeaveRoundsAsync(string id, bool mayKeep, bool drop = true)
    {
        var thread = History.Current.Id;
        var written = History.All.SkipWhile(e => e.Id != id).Where(e => e.Kind == "proposal" && Proposals.Snapshots.Has(e.Id)).Reverse().ToList();
        if (written.Count > 0)
        {
            string[] actions = mayKeep ? [T("Undo them"), T("Keep them")] : [T("Undo them")];
            var choice = await Ide.ChooseAsync(
                T("What came after this point changed your files. What do you want to do with those changes?"),
                T("Undoing them puts the files back as they were. Your own later changes stay, unless they are in the same lines."), actions);
            if (choice is null)
            {
                return false;
            }
            foreach (var round in choice == 0 ? written : [])
            {
                await Proposals.UndoRoundAsync(round.Id);
            }
        }
        if (drop)
        {
            await Proposals.DropAsync(thread);
        }
        return true;
    }

    /// <summary>The latest message of the chat, if this is its answer and it can be asked again.</summary>
    private Entry? AskedFor(string answerId) =>
        History.All.LastOrDefault(e => e.IsUser && e.Mode != "check") is { } question && question.Fixed != true && Core.Mode.All.Any(m => m.Id == question.Mode)
        && History.All.SkipWhile(e => e != question).Any(e => e.Id == answerId) && Ratings.KindOf(History.All, answerId) is not null ? question : null;

    /// <summary>Asks the latest message again because its answer was no good, saying why. The new answer takes its place.</summary>
    public async Task AskAgainAsync(string answerId, string reason, string said)
    {
        if (AskedFor(answerId) is not { Mode: { } mode } question || !Tasks.CanStart())
        {
            return;
        }
        var thread = History.Current.Id;
        if (!await LeaveRoundsAsync(question.Id, mayKeep: true, drop: mode == "agent"))
        {
            return;
        }
        if (mode != "agent" && Proposals.Of(thread) is { } one && History.All.SkipWhile(e => e != question).Any(e => e.Id == one.Entry))
        {
            await Proposals.TakeBackAsync(thread);
        }
        var known = sent.TryGetValue(question.Id, out var before);
        var text = known ? before.Text : question.Text == Core.Mode.All.First(m => m.Id == mode).Texts.Label ? "" : question.Text ?? "";
        Queue.Remove(thread);
        History.RemoveFrom(question.Id);
        await RunAsync(text, known ? before.Extra : null, known ? before.Mode : mode, ContextText.Again(reason, said));
        await Proposals.ShowAgainAsync(thread); // if nothing came, what was waiting from before goes back to the files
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
        var message = Entry.User("agent", T("Go on from where it stopped"), saved.Files, saved.Root);
        message.Fixed = true;
        History.Add(message);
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
        await RunAsync(message.Text, message.Extra, message.Mode, message.Again);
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
        chatMode = "edit";
        await RunAsync(T("Make the change from your answer in the file."), new Attachment(ContextText.FromAnswer(question.Text ?? "", answer), T("your answer")));
    }

    private static string ExplainText => T("Explain what this code does, step by step, and point out possible problems.");

    /// <summary>The buttons of the welcome.</summary>
    public async Task StarterAsync(string action)
    {
        if (action == "explain")
        {
            await RunAsync(ExplainText, mode: "ask");
        }
        else if (action is "tests" or "review" or "document")
        {
            await RunAsync("", mode: action);
        }
    }

    public void SkipFirstSteps()
    {
        firstSteps.Mark(s => s with { Over = true });
        Notify();
    }

    /// <summary>Asks why the last build failed, or for a fix.</summary>
    public async Task HelpWithFailureAsync(bool fix)
    {
        if (Tasks.CanStart() && Context.TakeFailure() is { } failure)
        {
            await RunAsync(
                fix ? T("Fix what makes {0} fail.", failure.Command) : T("Explain why {0} fails and how to fix it.", failure.Command),
                new Attachment(ContextText.BuildFailed(failure), T("output of {0}", failure.Command)), fix ? FixMode : "ask");
        }
    }

    public void DismissFailure()
    {
        Context.TakeFailure();
        Notify();
    }

    /// <summary>Somebody who is not looking at the panel is told, only if they asked for it.</summary>
    internal async Task BuildFailedAsync()
    {
        if (Settings.FailureHelp == "notice" && !Ide.PanelVisible && Context.PendingFailure() is { } failure
            && await Ide.NoticeAsync(T("{0} failed.", failure.Command), T("Explain it")))
        {
            Ide.ShowPanel();
            await HelpWithFailureAsync(fix: false);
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
        await RunAsync(
            findings.Count == 1 ? T("Fix this, in {0}: {1}", $"{findings[0].Path}:{findings[0].Line}", findings[0].Message) : T("Fix the {0} findings of the review.", findings.Count),
            new Attachment(ContextText.Findings(findings), T("the review"), (root, findings.Select(f => f.Path).Distinct().ToList())), FixMode);
    }

    /// <summary>Who fixes what a check or a review found: in a task of the agent, the agent.</summary>
    private string FixMode => History.Current.Agent ? "agent" : "fix";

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
        firstSteps.Mark(s => s with { Kept = true });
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
            await RunAsync(
                T("Fix what makes {0} fail.", entry.Command!),
                new Attachment(ContextText.CheckFailed(entry.Command!, entry.ExitCode ?? 1, entry.Output ?? ""), T("output of {0}", entry.Command!)), FixMode);
        }
    }

    // --- Conversations and Git -----------------------------------------------------------------------------
    public Task NewConversationAsync() => Conversations.NewAsync();

    public Task DeleteConversationAsync(string? id = null) => Conversations.RemoveAsync(id);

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

    // --- From Git (see Conflicts and LineHistory) --------------------------------------------------------------
    /// <summary>Of what is known from Git about a conflict or some lines, the most characters that go with the message.</summary>
    private const int MaxFromGit = 13_000;

    /// <summary>Proposes how to join both sides of the conflicts of these files, or of the open one, or of all of them.</summary>
    public Task ResolveConflictsAsync(IReadOnlyList<string> wanted) => !Tasks.CanStart() ? Task.CompletedTask : GuardAsync(async () =>
    {
        var root = (wanted.Count > 0 ? Context.RootFor(wanted[0]) : Context.AnyRoot) ?? throw new InvalidOperationException(T("Open a folder or a file of the repository first."));
        async Task<List<string>> InConflictAsync(IEnumerable<string> names)
        {
            var found = new List<string>();
            foreach (var name in names)
            {
                if (Conflicts.In(await Ide.ReadAsync(Workspace.ToFull(root, name)) ?? "").Count > 0)
                {
                    found.Add(name);
                }
            }
            return found;
        }
        var asked = wanted.Count > 0 ? wanted.Select(full => Workspace.ToRelative(root, full))
            : Context.ActiveFile() is { } active && Workspace.SamePath(active.Root, root) ? [active.Relative] : [];
        var files = await InConflictAsync(asked);
        if (files.Count == 0 && wanted.Count == 0)
        {
            files = await InConflictAsync(await Conflicts.FilesAsync(root, CancellationToken.None));
        }
        if (files.Count == 0)
        {
            throw new InvalidOperationException(T("There are no conflict marks to resolve. If one side deleted the file and the other changed it, decide in Git Changes whether it stays."));
        }
        var text = files.Count == 1 ? T("Resolve the Git conflicts of {0}.", files[0]) : T("Resolve the Git conflicts of {0} files.", files.Count);
        await RunAsync(text, new Attachment(await Conflicts.TextAsync(root, files, MaxFromGit, CancellationToken.None), T("both sides in Git"), (root, files)), "edit");
    });

    /// <summary>Asks why some lines (0-based) are as they are: their history in Git has the answer. Without a file, those selected or that of the caret.</summary>
    public Task WhyAsync(string? path = null, int first = 0, int last = 0) => !Tasks.CanStart() ? Task.CompletedTask : GuardAsync(async () =>
    {
        if (path is null && Ide.Active is { } editor)
        {
            (path, first) = (editor.Path, editor.StartLine);
            last = editor.EndColumn == 0 && editor.EndLine > first ? editor.EndLine - 1 : editor.EndLine;
        }
        if (path is null || await Ide.ReadAsync(path) is not { } text)
        {
            throw new InvalidOperationException(T("Open a file of a Git repository first."));
        }
        var root = Context.RootFor(path);
        var relative = Workspace.ToRelative(root, path);
        if (Workspace.MayHoldSecrets(relative))
        {
            throw new InvalidOperationException(T("{0} may hold secrets: its history is not sent.", relative));
        }
        var history = await LineHistory.TextAsync(root, relative, text, first + 1, last + 1, MaxFromGit, CancellationToken.None)
            ?? throw new InvalidOperationException(T("No commit has these lines yet, so Git does not know where they come from."));
        var lines = first == last ? $"{first + 1}" : $"{first + 1}–{last + 1}";
        await Ide.SelectLinesAsync(path, first, last);
        Context.IncludeActive = true;
        await RunAsync(T("Why is this like this? ({0}:{1})", relative, lines), new Attachment(history, T("history of the lines {0}", lines)), "ask");
    });

    // --- From the editor -------------------------------------------------------------------------------------
    /// <summary>Sends a message about some lines of a file (0-based): the lightbulb and the chat in the editor use it.</summary>
    public async Task RunOnAsync(string path, int first, int last, string newMode, string text)
    {
        await SetModeAsync(newMode); // in the chat, if the Agent tab was open
        if (!Tasks.CanStart())
        {
            return;
        }
        await Ide.SelectLinesAsync(path, first, last);
        Context.IncludeActive = true;
        await RunAsync(text);
    }

    /// <summary>The buttons above a function.</summary>
    public async Task RunOnFunctionAsync(string path, CodeBlock block, string mode)
    {
        var problems = mode == "fix" ? await Ide.ProblemsAsync([path]) : [];
        await RunOnAsync(path, block.Start, block.End, mode, mode switch
        {
            "ask" => ExplainText,
            "fix" when problems.Any(p => p.IsError && p.Line - 1 >= block.Start && p.Line - 1 <= block.End) => T("Fix the errors marked in {0}.", block.Name),
            "fix" => T("Look for bugs in {0} and fix them.", block.Name),
            _ => "",
        });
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
        modes = Core.Mode.All.Select(m => new { id = m.Id, label = m.Texts.Label, placeholder = m.Texts.Placeholder, optional = m.Optional, quick = m.Quick, agent = m.Agent }),
        tab = History.Current.Agent ? "agent" : "chat",
        listing = History.Current is { Agent: true, Entries.Count: 0 }, // the Agent tab with no task open: its list
        agentTasks = AgentTasksView(),
        mode = Mode,
        proposalMode = Settings.ProposalMode,
        agentPermissions = Settings.AgentPermissions,
        agentPlan = new { available = Connection.Info?.Can("agent_plan") == true, on = Settings.AgentPlan },
        agentReview = Settings.AgentReview,
        agentTestFirst = Settings.AgentTestFirst,
        agentHelpers = Settings.AgentHelpers,
        agentMixModels = Settings.AgentMixModels,
        agentModel = Settings.AgentModel,
        agentLevel = Effort.LevelOf(Settings, plans: Settings.AgentPermissions == "ask" && Connection.Info?.Can("agent_plan") == true, Connection.ChoosesModel),
        agentEstimate = agent.EstimateView(),
        lesson = Corrections.Lesson,
        moment = HalfWay.Moment,
        typing = Typing.View(),
        listens = agent.Listens(History.Current.Id),
        agentMaxTokens = Settings.AgentMaxTokens,
        completions = new { available = Typing.Available, on = Settings.Completions },
        model = new { available = Connection.ChoosesModel, chosen = Settings.Model, names = Connection.Who?.Models ?? new Dictionary<string, string>() },
        rates = Connection.Info?.Can("feedback") == true,
        update = NewVersion(),
        firstSteps = Settings.FirstSteps ? firstSteps.View(Connection.IsReady) : null,
        prompt = PromptView(Tasks.Asking),
        connection = Connection.View(),
        busy = Tasks.Busy,
        turn = Tasks.Turn,
        status = Tasks.Status,
        error = Tasks.Error.Length > 0 ? Tasks.Error : historyError,
        elsewhere = Tasks.Elsewhere(),
        context = Context.View(),
        failure = Context.FailureView(),
        related = Context.IncludeRelated,
        pages = Pages.Available,
        commands = Pages.Commands,
        page = Pages.View(),
        thread = new { title = History.Current.Title, count = History.Chats.Count, tokens = History.Current.Tokens },
        focus = Conversations.TakeFocus(),
        check = CheckCommand() ?? "",
        guide = Guide.View(),
        explore = new { available = CanExplore, on = explore },
        history = HistoryView(),
        resume = StoppedRun() is not null,
        waiting = History.Current.Waiting is null ? null : new { id = History.Current.Id, paused = Queue.IsPaused(History.Current.Id) },
        proposal = Proposals.View(),
    };

    /// <summary>How a task can be, those that need the developer first.</summary>
    private static readonly string[] States = ["asking", "decide", "working", "waiting", "stopped", "failed", "finished"];

    private IEnumerable<object> AgentTasksView()
    {
        var queue = Queue.Waiting.Select(t => t.Id).ToList();
        return History.AgentTasks.Select(thread => (Thread: thread, Now: StateOf(thread))).OrderBy(t => Array.IndexOf(States, t.Now.State)).Select(t => new
        {
            id = t.Thread.Id,
            title = t.Thread.Title,
            updated = t.Thread.Updated,
            tokens = t.Thread.Tokens,
            state = t.Now.State,
            label = t.Now.Label,
            started = Tasks.Doing(t.Thread.Id)?.Started,
            prompt = PromptView(Tasks.Doing(t.Thread.Id)?.Asking),
            steps = t.Now.Work?.Plan?.Count,
            done = t.Now.Work?.Plan?.Count(s => s.Status == "done"),
            doing = t.Now.Work is { } work ? work.Live?.Command ?? work.Looked?.LastOrDefault() : null,
            place = queue.IndexOf(t.Thread.Id) + 1,
            paused = t.Thread.Waiting is not null && Queue.IsPaused(t.Thread.Id),
        });
    }

    /// <summary>With the message of the agent, while it works.</summary>
    private (string State, string? Label, Entry? Work) StateOf(ChatThread thread)
    {
        var worked = thread.Entries.LastOrDefault(e => e.Kind == "agent");
        if (Tasks.Doing(thread.Id) is var (label, _, asking))
        {
            return (asking is null ? "working" : "asking", label, worked is { Streaming: true } ? worked : null);
        }
        if (thread.Waiting is not null)
        {
            return ("waiting", null, null);
        }
        if (Proposals.Of(thread.Id) is { Undecided.Count: > 0 })
        {
            return ("decide", null, null);
        }
        var last = thread.Entries.LastOrDefault(e => !e.IsUser);
        return (worked is not null && agent.CanResume(worked.Id) ? "stopped" : last?.Kind == "error" || (last?.Kind == "note" && worked is null) ? "failed" : "finished", null, null);
    }

    private static JObject? PromptView((string Id, Prompt Prompt)? asking)
    {
        if (asking is not var (id, prompt))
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
        if (entry.Rating == false && !Tasks.IsBusy() && AskedFor(entry.Id) is not null)
        {
            view["again"] = true;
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
        else if (entry.Kind == "agent" && !agent.CanGoBack(entry.Id))
        {
            view.Remove("points");
        }
        return view;
    }
}
