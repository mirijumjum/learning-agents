namespace DevFactory.Core;

/// <summary>Extra context for one message.</summary>
/// <param name="Label">How the chat names it.</param>
/// <param name="About">The message is about these files, instead of the open one and those added.</param>
public sealed record Attachment(string Text, string Label, (string Root, IReadOnlyList<string> Files)? About = null);

/// <summary>Everything that is sent to the model from the chat, and what is done again, taken back or gone on with.</summary>
public sealed class Messenger(Controller host)
{
    /// <summary>The messages sent since Visual Studio opened, as they were written, to send them again.</summary>
    private readonly Dictionary<string, (string Mode, string Text, Attachment? Extra, string? Again)> sent = [];

    /// <summary>Whether the open conversation can take a message; if not, it says why.</summary>
    private bool CanSend()
    {
        if (host.History.Current.Waiting is not null)
        {
            host.Tasks.Fail(T("This task waits its turn. To change it, use the pencil of the message."));
            host.Notify();
            return false;
        }
        return host.Tasks.CanStart();
    }

    /// <summary>Sends a message in the mode of the tab or in another, or the command of the team it names ("/name ...").</summary>
    /// <param name="again">What was wrong with its earlier answer.</param>
    public async Task RunAsync(string text, Attachment? extra = null, string? mode = null, string? again = null)
    {
        var wanted = mode ?? host.Tabs.Mode;
        if (!host.Tasks.CanStart())
        {
            return;
        }
        var typed = text.Trim();
        (string Mode, string Text)? command = null;
        if (extra is null && typed.StartsWith("/", StringComparison.Ordinal))
        {
            command = await host.Pages.CommandAsync(typed);
            if (!host.Tasks.CanStart())
            {
                return; // something else started meanwhile
            }
        }
        var current = Mode.Of((command?.Mode ?? wanted));
        var input = command?.Text ?? typed;
        if (input.Length == 0 && !current.Optional)
        {
            host.Tasks.Fail(current.Id == "ask" ? T("Write the question.") : T("Describe what you want."));
            host.Notify();
            return;
        }
        if (current.Agent != host.History.Current.Agent)
        {
            await host.Tabs.ShowTabAsync(current.Agent ? "agent" : "chat");
        }
        if (!CanSend())
        {
            return;
        }
        if (current.Quick)
        {
            host.Tabs.ChatMode = "edit"; // what is written next refines it
        }
        string[] label = [.. extra is null ? Array.Empty<string>() : [extra.Label], .. again is null ? Array.Empty<string>() : [T("what was wrong with the earlier answer")]];
        var files = current.SendsFiles ? extra?.About?.Files ?? host.Context.Names() : [];
        var earlier = host.History.All.ToList();
        var message = host.History.Add(Entry.User(current.Id, typed.Length > 0 ? typed : current.Texts.Label, current.SendsFiles ? [.. files, .. label] : []));
        var thread = host.History.Current.Id;
        host.Links.Forget();
        sent[message.Id] = (wanted, typed, extra, again);
        WaitingTask? waiting = null;
        await host.Tasks.RunAsync(current.Id == "agent" ? T("Preparing the task…") : current.Texts.Working, async task =>
        {
            var client = await host.Connection.EnsureAsync();
            if (current.Id == "review")
            {
                await host.Assistant.ReviewChangesAsync(client, task, ContextText.With(input, [again ?? ""]));
                return;
            }
            var asks = current.Id == "ask"; // a question may be about anything: it needs no file, nor a project
            var noneIsFine = asks || ((host.Explores || current.Id == "agent" || ContextFiles.NamesSomething(input)) && input.Length > 0);
            var context = await host.Context.ReadAsync(task.Ct, noneIsFine, extra?.About, asks);
            task.Ct.ThrowIfCancellationRequested();
            var names = context.Files.Select(f => f.Path).ToList();
            message.Root = context.Root.Length > 0 ? context.Root : null;
            message.Files = Entry.Names([.. names, .. label]);
            var named = await host.Context.NamedAsync(input, context.Root, task.Ct);
            var extras = ContextText.Fit(
                [again ?? "", ContextText.OpenFile(context.Active), extra?.Text ?? "", .. named, .. host.Context.Extras(context.Problems)], ContextText.MaxText - input.Length);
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
            await (current.Id == "ask" ? host.Assistant.AnswerAsync(client, task, question) : host.Assistant.ProposeAsync(client, task, current.Kind!, question));
            host.FirstSteps.Mark(s => s with { Asked = true });
        });
        if (waiting is not null)
        {
            var started = host.Queue.AddAsync(thread, waiting);
            if (host.History.Get(thread)?.Waiting is not null && host.History.Current.Id == thread)
            {
                await host.Tabs.ShowTabAsync("agent"); // others go before: back to the list, to write another
                host.Tasks.Say(T("In the queue: it starts when there is room for it."));
                host.Notify();
            }
            await started;
        }
        await host.FlushCheckAsync(thread);
    }

    private async Task<string?> GuideForAsync(string root, string text, IReadOnlyList<string> files)
    {
        if (root.Length == 0)
        {
            return null;
        }
        var known = string.Join("\n\n", new[] { ProjectNotes.Read(root), await host.Guide.TextForAsync(root, text, files) }.Where(t => t.Length > 0));
        return known.Length > 0 ? known : null;
    }

    /// <summary>The turn of a task of the queue: the files, as they are now.</summary>
    internal async Task StartTaskAsync(string thread, WaitingTask waiting)
    {
        await host.Tasks.RunAsync(Mode.Of("agent").Texts.Working, async task =>
        {
            var client = await host.Connection.EnsureAsync();
            var files = await host.Context.RereadAsync(waiting.Root, waiting.Files.Select(f => new SourceFile(f, "")).ToList());
            var context = new ReadContext(waiting.Root, waiting.Active, files, waiting.Selection, []);
            await host.Assistant.WorkAsync(client, task, new Question(waiting.Text, waiting.Full, context, await GuideForAsync(waiting.Root, waiting.Text, waiting.Files)));
        }, thread);
        await host.FlushCheckAsync(thread);
    }

    /// <summary>Takes a task out of the queue. It stays in the list, to send it again.</summary>
    public void Unqueue(string thread)
    {
        host.Queue.Remove(thread);
        host.History.Add(Entry.Note(T("Taken out of the queue.")), thread);
        host.Notify();
    }

    /// <summary>Gives the agent what is written in the box, or what the chat has talked about, with the chat itself.</summary>
    public async Task ToAgentAsync(string text)
    {
        var chat = host.History.Current;
        var said = ContextText.Conversation(chat.Entries, ContextText.MaxText);
        text = text.Trim();
        if (chat.Agent || (text.Length == 0 && said.Length == 0))
        {
            await host.Tabs.SetModeAsync("agent");
            return;
        }
        await RunAsync(
            text.Length > 0 ? text : T("Do what we have talked about in the chat."), said.Length > 0 ? new Attachment(said, T("the chat “{0}”", chat.Title)) : null, "agent");
    }

    /// <summary>Changes a message already sent and sends it again: what came after it is deleted.</summary>
    public async Task ResendAsync(string id, string text)
    {
        if (host.History.All.FirstOrDefault(e => e.Id == id) is not { IsUser: true, Mode: { } mode } entry || entry.Fixed == true || !host.Tasks.CanStart() || !await LeaveRoundsAsync(id, mayKeep: true))
        {
            return;
        }
        host.Queue.Remove(host.History.Current.Id);
        var extra = sent.TryGetValue(id, out var before) ? before.Extra : null;
        host.History.RemoveFrom(id);
        await RunAsync(text, extra, mode);
    }

    /// <summary>Says something to the agent while it works in the open chat.</summary>
    public void Tell(string text)
    {
        if (text.Trim() is { Length: > 0 } said)
        {
            host.Agent.Tell(host.History.Current.Id, said);
        }
    }

    /// <summary>The agent goes back to one of the steps of its task, to do something else from there.</summary>
    public async Task GoBackAsync(string id, int index, string text)
    {
        text = text.Trim();
        if (host.Agent.At(id, index) is not { } saved || text.Length == 0 || host.History.All.All(e => e.Id != id) || !CanSend() || !await LeaveRoundsAsync(id, mayKeep: false))
        {
            return;
        }
        var thread = host.History.Current.Id;
        var message = Entry.User("agent", $"{T("Back to: {0}", saved.Back!.Points[index].Label)}\n{text}", saved.Files, saved.Root);
        message.Fixed = true;
        host.History.Add(message);
        host.Links.Forget();
        await host.Tasks.RunAsync(
            Mode.Of("agent").Texts.Working, async task => await host.Assistant.GoBackAsync(await host.Connection.EnsureAsync(), task, saved, text));
        await host.FlushCheckAsync(thread);
    }

    /// <summary>
    /// What was proposed after a message is no longer wanted. If some of it is in the files already, the developer
    /// decides: to undo it, or to keep it if <paramref name="mayKeep"/>. False if they change their mind.
    /// Without <paramref name="drop"/>, what is only proposed stays.
    /// </summary>
    private async Task<bool> LeaveRoundsAsync(string id, bool mayKeep, bool drop = true)
    {
        var thread = host.History.Current.Id;
        var written = host.History.All.SkipWhile(e => e.Id != id).Where(e => e.Kind == "proposal" && host.Proposals.Snapshots.Has(e.Id)).Reverse().ToList();
        if (written.Count > 0)
        {
            string[] actions = mayKeep ? [T("Undo them"), T("Keep them")] : [T("Undo them")];
            var choice = await host.Ide.ChooseAsync(
                T("What came after this point changed your files. What do you want to do with those changes?"),
                T("Undoing them puts the files back as they were. Your own later changes stay, unless they are in the same lines."), actions);
            if (choice is null)
            {
                return false;
            }
            foreach (var round in choice == 0 ? written : [])
            {
                await host.Proposals.UndoRoundAsync(round.Id);
            }
        }
        if (drop)
        {
            await host.Proposals.DropAsync(thread);
        }
        return true;
    }

    /// <summary>The latest message of the chat, if this is its answer and it can be asked again.</summary>
    internal Entry? AskedFor(string answerId) =>
        host.History.All.LastOrDefault(e => e.IsUser && e.Mode != "check") is { } question && question.Fixed != true && Mode.All.Any(m => m.Id == question.Mode)
        && host.History.All.SkipWhile(e => e != question).Any(e => e.Id == answerId) && Ratings.KindOf(host.History.All, answerId) is not null ? question : null;

    /// <summary>Asks the latest message again because its answer was no good, saying why. The new answer takes its place.</summary>
    public async Task AskAgainAsync(string answerId, string reason, string said)
    {
        if (AskedFor(answerId) is not { Mode: { } mode } question || !host.Tasks.CanStart())
        {
            return;
        }
        var thread = host.History.Current.Id;
        if (!await LeaveRoundsAsync(question.Id, mayKeep: true, drop: mode == "agent"))
        {
            return;
        }
        if (mode != "agent" && host.Proposals.Of(thread) is { } one && host.History.All.SkipWhile(e => e != question).Any(e => e.Id == one.Entry))
        {
            await host.Proposals.TakeBackAsync(thread);
        }
        var known = sent.TryGetValue(question.Id, out var before);
        var text = known ? before.Text : question.Text == Mode.Of(mode).Texts.Label ? "" : question.Text ?? "";
        host.Queue.Remove(thread);
        host.History.RemoveFrom(question.Id);
        await RunAsync(text, known ? before.Extra : null, known ? before.Mode : mode, ContextText.Again(reason, said));
        await host.Proposals.ShowAgainAsync(thread); // if nothing came, what was waiting from before goes back to the files
    }

    /// <summary>The agent's message of the open chat that stopped half way, if it can go on: nothing was asked after it.</summary>
    internal string? StoppedRun() =>
        !host.Tasks.IsBusy() && host.History.All.LastOrDefault(e => e.IsUser ? e.Mode != "check" : e.Kind == "agent") is { IsUser: false } last && host.Agent.CanResume(last.Id) ? last.Id : null;

    /// <summary>Goes on with what the agent was doing when it stopped, with all it knew.</summary>
    public async Task ResumeAsync()
    {
        if (StoppedRun() is not { } from || host.Agent.Stopped(from) is not { } saved || !host.Tasks.CanStart())
        {
            return;
        }
        var thread = host.History.Current.Id;
        var message = Entry.User("agent", T("Go on from where it stopped"), saved.Files, saved.Root);
        message.Fixed = true;
        host.History.Add(message);
        host.Links.Forget();
        await host.Tasks.RunAsync(
            Mode.Of("agent").Texts.Working,
            async task => await host.Assistant.ResumeAsync(await host.Connection.EnsureAsync(), task, saved, from));
        await host.FlushCheckAsync(thread);
    }

    /// <summary>The message that failed or was cancelled at the end of the chat, if it can be sent again.</summary>
    internal string? FailedMessage()
    {
        var all = host.History.All;
        if (all.Count < 2 || all[all.Count - 1].Kind is not ("error" or "note"))
        {
            return null;
        }
        // Before it, at most the piece of the answer that had arrived.
        var before = all[all.Count - 2];
        var at = before.Kind == "answer" || (before.Kind == "agent" && !host.Agent.CanResume(before.Id)) ? all.Count - 3 : all.Count - 2;
        return at >= 0 && all[at].IsUser && sent.ContainsKey(all[at].Id) ? all[at].Id : null;
    }

    /// <summary>Sends again the message that failed or was cancelled, in place of it.</summary>
    public async Task RetryAsync()
    {
        if (host.Tasks.IsBusy() || FailedMessage() is not { } id)
        {
            return;
        }
        var message = sent[id];
        sent.Remove(id);
        host.History.RemoveFrom(id);
        await RunAsync(message.Text, message.Extra, message.Mode, message.Again);
    }

    /// <summary>The question an answer replies to, if the answer can be turned into a change.</summary>
    internal Entry? QuestionOf(string answerId)
    {
        var all = host.History.All;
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
        if (host.Tasks.IsBusy() || QuestionOf(answerId) is not { } question || host.History.Find(answerId) is not { Kind: "answer", Text: { } answer })
        {
            return;
        }
        await host.GuardAsync(() => host.Links.OpenAskedAsync(question));
        host.Tabs.ChatMode = "edit";
        await RunAsync(T("Make the change from your answer in the file."), new Attachment(ContextText.FromAnswer(question.Text ?? "", answer), T("your answer")));
    }
}
