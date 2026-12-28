namespace DevFactory.Core;

/// <summary>The tasks for the agent that wait their turn: each one starts when there is room, in the order they were written.</summary>
/// <param name="work">Does one, in its conversation.</param>
public sealed class TaskQueue(Controller host, Func<string, WaitingTask, Task> work)
{
    /// <summary>Those of an earlier time (Visual Studio was closed) wait until the developer starts them.</summary>
    private readonly HashSet<string> ready = [];

    /// <summary>In the order they will start.</summary>
    public IReadOnlyList<ChatThread> Waiting => host.History.AgentTasks.Where(t => t.Waiting is not null).OrderBy(t => t.Waiting!.Since).ToList();

    public bool IsPaused(string thread) => !ready.Contains(thread);

    private bool HasRoom =>
        host.Tasks.HasRoom && host.Tasks.BusyThreads.Count(id => host.History.Get(id)?.Agent == true) < host.Settings.AgentsAtOnce;

    /// <summary>Leaves a task in the queue. If its turn has come, it ends when the task does.</summary>
    public Task AddAsync(string thread, WaitingTask waiting)
    {
        host.History.SetWaiting(thread, waiting);
        ready.Add(thread);
        return NextAsync(thread);
    }

    public void Remove(string thread)
    {
        host.History.SetWaiting(thread, null);
        ready.Remove(thread);
    }

    /// <summary>Another solution is open: what waits in this one stays as it is.</summary>
    public void Pause() => ready.Clear();

    /// <summary>Starts those left from an earlier time too.</summary>
    public Task StartAllAsync()
    {
        ready.UnionWith(Waiting.Select(t => t.Id));
        return NextAsync();
    }

    /// <summary>Starts the tasks whose turn has come. Ends when <paramref name="mine"/> does, if it is one of them.</summary>
    public async Task NextAsync(string? mine = null)
    {
        Task? own = null;
        while (HasRoom && Waiting.FirstOrDefault(t => ready.Contains(t.Id) && !host.Tasks.IsBusy(t.Id)) is { Waiting: { } waiting } thread)
        {
            Remove(thread.Id);
            var done = work(thread.Id, waiting); // it is busy from now on
            if (thread.Id == mine)
            {
                own = done;
            }
        }
        if (own is not null)
        {
            await own;
        }
    }
}
