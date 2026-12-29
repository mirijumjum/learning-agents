namespace DevFactory.Core;

public sealed record PromptOption(string Value, string Label);

/// <summary>Something the developer has to answer in the chat before the work goes on. They can also write something.</summary>
/// <param name="Kind">permission, question or plan</param>
/// <param name="Detail">The command or the change, exactly.</param>
/// <param name="Diff">The detail is a diff.</param>
/// <param name="Steps">Of a plan: its steps, that the developer can change.</param>
public sealed record Prompt(
    string Kind, string Title, IReadOnlyList<PromptOption> Options, string? Reason = null, string? Detail = null, bool Diff = false, string? Warning = null, bool Input = true,
    IReadOnlyList<string>? Steps = null);

public sealed record PromptReply(string Value, string Text);

/// <summary>Something running for a chat, whatever chat is open meanwhile.</summary>
public sealed class ChatTask(Controller host, Tasks tasks, string thread, string label, CancellationToken ct)
{
    public string Thread { get; } = thread;

    /// <summary>Another solution may be opened, with its own conversations, before it ends.</summary>
    public ChatHistory History { get; } = host.History;

    public CancellationToken Ct { get; } = ct;

    public string Label { get; private set; } = label;

    public DateTime Started { get; } = DateTime.UtcNow;

    /// <summary>What it needs to know from the developer.</summary>
    internal (string Id, Prompt Prompt, TaskCompletionSource<PromptReply> Reply)? Asking { get; private set; }

    /// <summary>Adds a message to its chat.</summary>
    public Entry Reply(Entry entry) => History.Add(entry, Thread);

    /// <summary>The line under the message box, in its chat.</summary>
    public void Say(string status) => tasks.Say(status, Thread);

    /// <summary>How many of its requests wait for their turn in the server.</summary>
    internal int Waiting { get; set; }

    /// <summary>What the panel says it is doing.</summary>
    public string Doing => Waiting > 0 ? T("The server is busy: waiting for your turn…") : Label;

    /// <summary>What it is doing now.</summary>
    public void Working(string what)
    {
        Label = $"{what}…";
        host.Notify();
    }

    /// <summary>Tokens it has used, for the total of the chat.</summary>
    public void Spent(int tokens)
    {
        History.Spend(Thread, tokens);
        host.Connection.Spent(tokens);
    }

    /// <summary>Says in the chat what went wrong.</summary>
    public void Failed(Exception ex)
    {
        Reply(ex is OperationCanceledException ? Entry.Note(T("Cancelled.")) : Entry.Assistant("error", ex.Message));
        if (ex is ApiException { NeedsSignIn: true })
        {
            host.Connection.SignInExpired(ex.Message);
        }
    }

    /// <summary>Asks in the chat and waits for the answer; if it is not on screen, a notice says so. Cancelling the task cancels it.</summary>
    public async Task<PromptReply> PromptAsync(Prompt prompt)
    {
        Ct.ThrowIfCancellationRequested();
        var reply = new TaskCompletionSource<PromptReply>(TaskCreationOptions.RunContinuationsAsynchronously);
        using var cancelling = Ct.Register(() => reply.TrySetCanceled());
        Asking = (Guid.NewGuid().ToString("N"), prompt, reply);
        host.Notify();
        tasks.TellAway(T("Patogramer needs your answer: {0}", prompt.Title), Thread);
        if (!tasks.IsOnScreen(Thread))
        {
            tasks.OfferToOpen(T("Patogramer needs your answer: {0}", prompt.Title), Thread);
        }
        try
        {
            return await reply.Task;
        }
        finally
        {
            Asking = null;
            host.Notify();
        }
    }
}

/// <summary>
/// What is running: one task per chat, so the agent can work in one while you ask in another. Each one has its own
/// state line, its Cancel button and what it asks the developer.
/// </summary>
public sealed class Tasks(Controller host)
{
    private const int MaxAtOnce = 4;
    private const int MaxAnswer = 8000;

    /// <summary>A task that took this long tells it has finished, if the panel is not on screen.</summary>
    private static readonly TimeSpan Long = TimeSpan.FromSeconds(15);

    private readonly Dictionary<string, (ChatTask Task, CancellationTokenSource Stop)> running = [];

    /// <summary>The lines under the message box, of each chat.</summary>
    private readonly Dictionary<string, (string Status, string Error)> lines = [];

    private string OpenThread => host.History.Current.Id;

    public string Status => LineOf(OpenThread).Status;

    public string Error => LineOf(OpenThread).Error;

    public bool AnyBusy => running.Count > 0;

    private (string Status, string Error) LineOf(string thread) => lines.TryGetValue(thread, out var line) ? line : ("", "");

    public void Say(string status, string? thread = null) => lines[thread ?? OpenThread] = (status, LineOf(thread ?? OpenThread).Error);

    public void Fail(string error, string? thread = null) => lines[thread ?? OpenThread] = (LineOf(thread ?? OpenThread).Status, error);

    /// <summary>Whether something runs in a chat (the open one by default).</summary>
    public bool IsBusy(string? thread = null) => running.ContainsKey(thread ?? OpenThread);

    public bool IsOnScreen(string thread) => thread == OpenThread && host.Ide.PanelVisible;

    public IEnumerable<string> BusyThreads => running.Keys;

    public bool HasRoom => running.Count < MaxAtOnce;

    /// <summary>What a chat is doing, since when, and what it asks the developer.</summary>
    public (string Label, DateTime Started, (string Id, Prompt Prompt)? Asking)? Doing(string thread) =>
        running.TryGetValue(thread, out var found) ? (found.Task.Doing, found.Task.Started, found.Task.Asking is { } question ? (question.Id, question.Prompt) : null) : null;

    public void Cancel(string? thread = null)
    {
        if (running.TryGetValue(thread ?? OpenThread, out var own))
        {
            own.Stop.Cancel();
        }
    }

    public void CancelAll() => running.Values.ToList().ForEach(r => r.Stop.Cancel());

    public void TellBusy() => _ = host.Ide.NoticeAsync(T("Patogramer is already working in this chat: wait, press Cancel or open a new one."));

    /// <summary>Whether something can start in a chat (the open one by default); if not, it says why.</summary>
    public bool CanStart(string? thread = null)
    {
        if (IsBusy(thread))
        {
            TellBusy();
            return false;
        }
        if (!HasRoom)
        {
            _ = host.Ide.NoticeAsync(T("Patogramer is already working in {0} chats: wait until one finishes.", MaxAtOnce));
            return false;
        }
        return true;
    }

    /// <summary>Runs an action with a "working" state, a Cancel button and its errors in the chat it belongs to.</summary>
    public async Task RunAsync(string label, Func<ChatTask, Task> action, string? thread = null)
    {
        thread ??= OpenThread;
        if (!CanStart(thread))
        {
            return;
        }
        using var stop = new CancellationTokenSource();
        var task = new ChatTask(host, this, thread, label, stop.Token);
        running[thread] = (task, stop);
        lines.Remove(thread);
        host.Notify();
        try
        {
            await action(task);
        }
        catch (Exception ex)
        {
            task.Failed(stop.IsCancellationRequested ? new OperationCanceledException() : ex);
        }
        finally
        {
            running.Remove(thread);
            host.Notify();
            Announce(task);
            _ = host.Queue.NextAsync();
        }
    }

    /// <summary>The answer to what a task asks.</summary>
    /// <param name="value">The option chosen, if any.</param>
    public void Answer(string id, string value, string text)
    {
        text = text.Trim();
        foreach (var (task, _) in running.Values.ToList())
        {
            if (task.Asking is { } question && question.Id == id)
            {
                question.Reply.TrySetResult(new PromptReply(value, text.Length > MaxAnswer ? text.Substring(0, MaxAnswer) : text));
            }
        }
    }

    /// <summary>Something ended in a chat that is not on screen: says so, with a way to go there.</summary>
    private void Announce(ChatTask task)
    {
        if (task.Ct.IsCancellationRequested || task.History != host.History || task.History.Get(task.Thread) is not { } chat || chat.Entries.LastOrDefault() is { IsUser: true })
        {
            return; // the last one: a task that was only left in the queue
        }
        var title = Conversations.TitleOf(chat);
        if (chat.Agent || DateTime.UtcNow - task.Started > Long)
        {
            TellAway(chat.Agent ? T("The agent has finished “{0}”.", title) : T("Patogramer has finished: {0}", title), task.Thread);
        }
        if (task.Thread != OpenThread)
        {
            OfferToOpen(chat.Agent ? T("The agent has finished “{0}”.", title) : T("The answer is in the chat “{0}”.", title), task.Thread);
        }
        else if (!host.Ide.PanelVisible && DateTime.UtcNow - task.Started > Long)
        {
            OfferToOpen(T("Patogramer has finished: {0}", title), task.Thread);
        }
    }

    public async void OfferToOpen(string message, string thread)
    {
        if (await host.Ide.NoticeAsync(message, T("Open the chat")))
        {
            await OpenAsync(thread);
        }
    }

    private async Task OpenAsync(string thread)
    {
        await host.GuardAsync(() => host.Conversations.OpenAsync(thread));
        host.Ide.ShowPanel();
    }

    /// <summary>Tells the developer, outside Visual Studio, if they are in another window.</summary>
    public void TellAway(string message, string thread)
    {
        if (host.Settings.SystemNotices && !host.Ide.InFront)
        {
            host.Ide.SystemNotice(message, () => _ = OpenAsync(thread));
        }
    }

    /// <summary>What the open chat is doing.</summary>
    public string Busy => running.TryGetValue(OpenThread, out var own) ? own.Task.Doing : "";

    /// <summary>The open chat waits for its turn in the server.</summary>
    public bool Turn => running.TryGetValue(OpenThread, out var own) && own.Task.Waiting > 0;

    /// <summary>A request waits for its turn in the server, or no longer.</summary>
    public void Waiting(CancellationToken ct, bool waiting)
    {
        foreach (var (task, _) in running.Values.Where(r => r.Task.Ct == ct).ToList())
        {
            task.Waiting += waiting ? 1 : -1;
            host.Notify();
        }
    }

    /// <summary>What the open chat asks, to be drawn.</summary>
    public (string Id, Prompt Prompt)? Asking =>
        running.TryGetValue(OpenThread, out var own) && own.Task.Asking is { } question ? (question.Id, question.Prompt) : null;

    /// <summary>What goes on in the other chats. The tasks of the agent have their own tab.</summary>
    public IEnumerable<object> Elsewhere() => running.Values.Where(r => r.Task.Thread != OpenThread && host.History.Get(r.Task.Thread) is { Agent: false }).Select(r => new
    {
        id = r.Task.Thread,
        title = Conversations.TitleOf(host.History.Get(r.Task.Thread)!),
        label = r.Task.Doing,
        asking = r.Task.Asking is not null,
    });
}
