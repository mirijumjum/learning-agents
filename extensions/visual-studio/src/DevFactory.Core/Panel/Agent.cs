namespace DevFactory.Core;

/// <summary>
/// The agent mode inside Visual Studio: it gives the model a copy of the project and the tools to work in it, asks the
/// developer for permission, and returns what changed. The controller shows it as any other proposal.
/// </summary>
public sealed class Agent(Controller host, string folder)
{
    private const int KeepRuns = 20;
    private static readonly TimeSpan RunLife = TimeSpan.FromDays(14);

    /// <summary>The tasks that are being done, by their chat.</summary>
    private readonly Dictionary<string, AgentRun> working = [];

    /// <summary>What each run was doing, to go on if it stops.</summary>
    private FileStore<SavedRun> runs = new(folder, KeepRuns, RunLife);

    /// <summary>Those that finished, to go back to one of their steps.</summary>
    private FileStore<SavedRun> finished = new(FinishedIn(folder), KeepRuns, RunLife);

    private static string FinishedIn(string folder) => Path.Combine(folder, "finished");

    /// <summary>A task has its copy of the project: the developer's files are free again.</summary>
    public event Action<string>? Copied;

    /// <summary>Whether the task of a chat can be told something while it is done.</summary>
    public bool Listens(string thread) => working.ContainsKey(thread);

    /// <summary>The developer says something to the agent while it works: it reads it before its next step.</summary>
    public void Tell(string thread, string text)
    {
        if (working.TryGetValue(thread, out var run))
        {
            run.Tell(text);
        }
    }

    /// <summary>Another solution: its own runs.</summary>
    public void Use(string otherFolder)
    {
        runs = new(otherFolder, KeepRuns, RunLife);
        finished = new(FinishedIn(otherFolder), KeepRuns, RunLife);
    }

    /// <summary>What a message of the agent was doing when it stopped, if it can go on.</summary>
    public SavedRun? Stopped(string entryId) => runs.Load(entryId);

    public bool CanResume(string entryId) => runs.Has(entryId);

    /// <summary>Whether a message of the agent can go back to one of its steps.</summary>
    public bool CanGoBack(string entryId) => runs.Has(entryId) || finished.Has(entryId);

    /// <summary>The task of a message as it was at one of its steps.</summary>
    public SavedRun? At(string entryId, int index) =>
        (runs.Has(entryId) ? runs : finished).Load(entryId) is { } run ? Checkpoints.RunAt(run, index) : null;

    public void ForgetRuns()
    {
        runs.Clear();
        finished.Clear();
    }

    private static string AllowedKey(string root) => $"agentAllowed|{Workspace.HexHash(root.ToLowerInvariant()).Substring(0, 16)}";

    private static string DoneKey(string root) => $"agentDone|{Workspace.HexHash(root.ToLowerInvariant()).Substring(0, 16)}";

    private List<DoneTask> Done(string root) => host.Memory.Get<List<DoneTask>>(DoneKey(root)) ?? [];

    /// <summary>What a task usually takes in this project, with how much the agent puts into it now.</summary>
    public object? EstimateView()
    {
        if (host.Context.AnyRoot is not { } root || Estimate.From(Done(root), Effort.LevelOf(host.Settings)) is not { } usual)
        {
            return null;
        }
        string from = ProjectGuide.Duration(usual.Seconds.From), to = ProjectGuide.Duration(usual.Seconds.To);
        return new { tasks = usual.Tasks, tokens = new[] { usual.Tokens.From, usual.Tokens.To }, time = from == to ? from : $"{from} – {to}" };
    }

    /// <summary>Forgets what was allowed for good in a project.</summary>
    public void ForgetPermissions(string root) => host.Memory.Set(AllowedKey(root), null);

    /// <param name="proposed">Changes of this chat still to be decided: the agent goes on from them.</param>
    public Task<AgentResult> StartAsync(IDevFactoryApi client, ServerInfo info, ChatTask task, Question question, IReadOnlyList<WantedFile> proposed) =>
        RunAsync(client, info, task, AgentStart.From(question, proposed));

    /// <summary>Goes on with a task that stopped, or from one of its steps if <paramref name="instead"/> says what to do now (see <see cref="AgentStart"/>).</summary>
    /// <param name="from">The message where it stopped, if it goes on from there.</param>
    public async Task<AgentResult> ResumeAsync(
        IDevFactoryApi client, ServerInfo info, ChatTask task, SavedRun saved, string? from, IReadOnlyList<WantedFile>? undecided, string? instead = null)
    {
        var start = await AgentStart.AgainAsync(host.Previews, saved, undecided, instead);
        var store = runs;
        var result = await RunAsync(client, info, task, start);
        if (from is not null)
        {
            store.Remove(from);
        }
        return result;
    }

    private async Task<AgentResult> RunAsync(IDevFactoryApi client, ServerInfo info, ChatTask task, AgentStart start)
    {
        var root = start.Run.Root;
        var level = Effort.LevelOf(host.Settings);
        var run = new AgentRun(host, new AgentRunHost(
            runs, finished, autonomy => MakePermissions(root, autonomy, task), () => Copied?.Invoke(task.Thread),
            (tokens, seconds) => host.Memory.Set(DoneKey(root), Estimate.Add(Done(root), new DoneTask(level, tokens, seconds)))), client, info, task, start);
        working[task.Thread] = run;
        try
        {
            return await run.RunAsync();
        }
        finally
        {
            working.Remove(task.Thread);
        }
    }

    private Permissions MakePermissions(string root, string autonomy, ChatTask task)
    {
        List<string> Allowed() => host.Memory.Get<List<string>>(AllowedKey(root)) ?? [];
        return new Permissions(autonomy, async (request, always, risk) =>
        {
            var reply = await task.PromptAsync(AgentPrompts.Permission(request, always, risk is not null));
            return new PermissionReply(reply.Value is "once" or "always" ? reply.Value : "no", reply.Text);
        }, key => Allowed().Contains(key), key => host.Memory.Set(AllowedKey(root), Allowed().Append(key).Distinct().ToList()));
    }
}
