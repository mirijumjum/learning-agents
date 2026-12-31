using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace DevFactory.Core;

/// <summary>
/// Everything the panel shows, and every action it offers. The parts live in their own classes. It runs on one
/// thread (Visual Studio's main thread): nothing here uses ConfigureAwait(false).
/// </summary>
public sealed class Controller : IDisposable
{
    /// <summary>The new version that the developer does not want to hear about again.</summary>
    private const string DismissedKey = "dismissedVersion";
    private readonly string dataFolder;

    /// <summary>The chats whose changes are all decided: their check runs as soon as nothing else does there.</summary>
    private readonly HashSet<string> checkSoon = [];

    private string connectedTo;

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
        FirstSteps = new FirstSteps(Memory, experienced: History.All.Any() || History.Chats.Count > 1);
        Tasks = new Tasks(this);
        Tabs = new Tabs(this);
        Messenger = new Messenger(this);
        Shortcuts = new Shortcuts(this);
        Preferences = new Preferences(this);
        Panel = new PanelState(this);
        Queue = new TaskQueue(this, Messenger.StartTaskAsync);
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
        Git = new GitWriter(this);
        Check = new ProjectCheck(this);
        Agent = new Agent(this, RunsFolder);
        Assistant = new Assistant(this, Agent);
        Explore = settings.ExploreProject;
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

    public GitWriter Git { get; }

    public ProjectCheck Check { get; }

    public Agent Agent { get; }

    public Assistant Assistant { get; }

    public FirstSteps FirstSteps { get; }

    public Tabs Tabs { get; }

    public Messenger Messenger { get; }

    public Shortcuts Shortcuts { get; }

    public Preferences Preferences { get; }

    public PanelState Panel { get; }

    /// <summary>The model may look at the project by itself.</summary>
    public bool Explore { get; private set; }

    /// <summary>Why the chat cannot be read or kept, if it cannot.</summary>
    public string HistoryError { get; private set; } = "";

    public bool IsDemo => Connection.Demo;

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
        Check.Forget();
        _ = Queue.NextAsync();
        Notify();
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
    internal NewVersion? NewVersion() => NewVersions.Find(Connection.Who?.Extensions, Version, Memory.Get<string>(DismissedKey), Language);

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

    public void ForgetPermissions()
    {
        if (Context.AnyRoot is { } root)
        {
            Agent.ForgetPermissions(root);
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

    public void SetExplore(bool on)
    {
        Explore = on;
        Notify();
    }

    /// <summary>Another solution was opened: its own conversations and context.</summary>
    public async Task SolutionChangedAsync()
    {
        Queue.Pause();
        Tasks.CancelAll();
        await Proposals.DropAsync();
        Context.Reset();
        HistoryError = "";
        History = LoadHistory();
        Proposals.Snapshots.Use(RoundsFolder);
        Agent.Use(RunsFolder);
        Links.Forget();
        checkSoon.Clear();
        Check.Forget();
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
            HistoryError = ex.Message;
        }
        return new ChatHistory(saved, text =>
        {
            try
            {
                Files.WriteAtomic(path, System.Text.Encoding.UTF8.GetBytes(text));
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                HistoryError = ex.Message; // the chat goes on, it is just not kept
            }
        });
    }

    public void SkipFirstSteps()
    {
        FirstSteps.Mark(s => s with { Over = true });
        Notify();
    }

    /// <summary>The server can pass on what the model wants to look at.</summary>
    public bool CanExplore => Connection.Streams && Connection.Info?.Can("tools") == true;

    /// <summary>...and the developer lets it.</summary>
    public bool Explores => Explore && CanExplore;

    // --- The project check ----------------------------------------------------------------------------------
    /// <summary>Every change of the round of a chat is decided: maybe run the Check.</summary>
    internal void Decided(string thread)
    {
        FirstSteps.Mark(s => s with { Kept = true });
        if (Settings.CheckAfterApply)
        {
            checkSoon.Add(thread);
            _ = FlushCheckAsync(thread);
        }
    }

    internal async Task FlushCheckAsync(string thread)
    {
        if (!Tasks.IsBusy(thread) && checkSoon.Remove(thread))
        {
            await Check.RunAsync(thread);
        }
    }

    /// <summary>Deletes every conversation, with what was kept to undo their changes and to go on with them.</summary>
    public async Task ClearHistoryAsync()
    {
        if (await Conversations.ClearAsync())
        {
            Proposals.Snapshots.Clear();
            Agent.ForgetRuns();
        }
    }

    // --- The panel --------------------------------------------------------------------------------------------
    /// <summary>A message from the panel (media/panel). The result, if any, is a message for it.</summary>
    public Task<object?> HandleAsync(JObject message) => PanelMessages.HandleAsync(this, message);
}
