namespace Patogramer.Core;

/// <param name="Text">What the developer wrote; <paramref name="Full"/>, what the model gets with it.</param>
/// <param name="Guide">Notes about the whole project.</param>
public sealed record Question(string Text, string Full, ReadContext Context, string? Guide);

/// <summary>
/// What is asked of the models: a question, a change, a task for the agent or a review. Each one runs as a task of a
/// chat and leaves there an answer, a proposal or a list of findings.
/// </summary>
public sealed class Assistant
{
    private const int DefaultToolChars = 60_000;
    private readonly Controller host;
    private readonly Agent agent;

    public Assistant(Controller host, Agent agent)
    {
        this.host = host;
        this.agent = agent;
        agent.Copied += thread => _ = GiveBackAsync(thread);
    }

    /// <summary>The files go back to showing what is proposed in the open chat, when a task of another one took it out.</summary>
    private Task GiveBackAsync(string thread) =>
        host.History.Current.Id is var open && open != thread ? Proposals.ShowAgainAsync(open) : Task.CompletedTask;

    private LiveProposals Proposals => host.Proposals;

    private ToolSet? Tools(string root, IReadOnlyList<SourceFile> known, Action<ToolCall> onCall) =>
        root.Length > 0 && host.Explores ? ProjectTools.Create(host.Ide, host.Previews, root, host.Connection.Info?.ToolChars ?? DefaultToolChars, known, onCall, host.Settings.DatabaseSchemaCommand) : null;

    private void Used(ChatTask task, int tokens)
    {
        task.Spent(tokens);
        task.Say(host.IsDemo ? "" : T("{0} tokens.", tokens));
    }

    private static int? Shown(int tokens) => tokens > 0 ? tokens : null;

    /// <summary>Answers a question; with a server that streams, the answer appears as it is written.</summary>
    public async Task AnswerAsync(IPatolinkApi client, ChatTask task, Question question)
    {
        var context = question.Context;
        var request = new AskRequest(question.Full, context.Files, context.Selection, question.Guide)
        {
            Project = context.Root.Length > 0 ? await Git.ProjectNameAsync(context.Root) : null,
        };
        if (!host.Connection.Streams)
        {
            var whole = await client.AskAsync(request, task.Ct);
            var answer = Entry.Assistant("answer", whole.Answer);
            answer.Tokens = Shown(whole.Tokens);
            task.Reply(answer);
            Used(task, whole.Tokens);
            return;
        }
        var entry = Entry.Assistant("answer", "");
        entry.Streaming = true;
        task.Reply(entry);
        host.Notify();
        var looked = new List<string>();
        try
        {
            var tools = Tools(context.Root, context.Files, call =>
            {
                looked.Add(ProjectTools.Describe(call));
                entry.Looked = looked.ToList();
                host.Notify();
            });
            var (reply, tokens, _) = await ToolLoop.AskAsync(use =>
            {
                entry.Text = ""; // what it said before looking at something is not the answer
                return client.AskStreamAsync(use.In(request), piece =>
                {
                    entry.Text += piece;
                    host.Notify();
                }, task.Ct);
            }, tools, task.Ct);
            entry.Text = reply.Answer.Length > 0 ? reply.Answer : entry.Text;
            entry.Tokens = Shown(tokens);
            Used(task, tokens);
        }
        finally
        {
            entry.Streaming = null;
            if (string.IsNullOrEmpty(entry.Text))
            {
                task.History.RemoveEntry(entry.Id);
            }
            else
            {
                task.History.Persist();
            }
        }
    }

    /// <summary>Proposes a change, or refines the one this chat already has.</summary>
    public async Task ProposeAsync(IPatolinkApi client, ChatTask task, string kind, Question question)
    {
        var (context, root) = (question.Context, question.Context.Root);
        var earlier = Proposals.Of(task.Thread);
        await Proposals.WithdrawAsync(); // a new round replaces what is shown in the files
        ProposalConversation conversation;
        Proposal proposal;
        int tokens;
        var looked = new List<string>();
        Entry? entry = null;
        void Show(string written)
        {
            if (ProposalText.SoFar(written) is { Length: > 0 } soFar)
            {
                if (entry is null)
                {
                    entry = Entry.Assistant("answer", "");
                    entry.Streaming = true;
                    task.Reply(entry);
                }
                entry.Text = soFar;
                host.Notify();
            }
        }
        try
        {
            var files = await host.Context.RereadAsync(root, context.Files);
            if (earlier is not null && Workspace.SamePath(root, earlier.Root))
            {
                conversation = earlier.Conversation;
                conversation.Kind = kind;
                conversation.Follow(files, context.Selection, context.Active);
            }
            else
            {
                conversation = new ProposalConversation(kind, files, context.Selection, context.Active); // nothing to refine there
            }
            var asked = conversation.Request(question.Full, question.Guide) with { Project = await Git.ProjectNameAsync(root) };
            var tools = Tools(root, asked.Files, call =>
            {
                looked.Add(ProjectTools.Describe(call));
                task.Working(looked[looked.Count - 1]);
            });
            (proposal, tokens, var opened) = await ToolLoop.AskAsync(use => client.ProposeAsync(use.In(asked), task.Ct, Show), tools, task.Ct);
            task.Ct.ThrowIfCancellationRequested();
            Used(task, tokens);
            if (await Proposals.OverwrittenAsync(root, proposal, [.. asked.Files, .. opened]) is { } unread)
            {
                throw new InvalidOperationException(T("The model wanted to replace {0} without having read it whole, so nothing was changed. Add the file to the message and try again.", unread));
            }
            conversation.Open(opened);
        }
        catch
        {
            await Proposals.ShowAgainAsync(task.Thread); // nothing came: what was waiting for a decision goes back
            throw;
        }
        finally
        {
            if (entry is not null)
            {
                task.History.RemoveEntry(entry.Id); // the proposal goes in its place
            }
        }
        await Proposals.PresentAsync(task, new NewProposal(conversation, question.Text, proposal, root, context.Active, looked, host.Settings.ProposalMode, tokens));
    }

    /// <summary>Lets the agent do a task in a copy of the project, and shows what it changed as a proposal.</summary>
    public Task WorkAsync(IPatolinkApi client, ChatTask task, Question question) => WorkAsync(
        task, question.Context.Root, question.Context.Active, question.Text, false, (info, proposed) => agent.StartAsync(client, info, task, question, proposed ?? []));

    /// <summary>Goes on with a task that stopped half way; <paramref name="from"/> is its message in the chat.</summary>
    public Task ResumeAsync(IPatolinkApi client, ChatTask task, SavedRun saved, string from) => WorkAsync(
        task, saved.Root, saved.Active, saved.Task, true, (info, proposed) => agent.ResumeAsync(client, info, task, saved, from, proposed));

    /// <summary>Goes back to one of the steps of a task (<paramref name="saved"/> is how it was then), to do something else.</summary>
    public Task GoBackAsync(IPatolinkApi client, ChatTask task, SavedRun saved, string instead) => WorkAsync(
        task, saved.Root, saved.Active, saved.Task, true, (info, _) => agent.ResumeAsync(client, info, task, saved, null, null, instead));

    /// <param name="run">Is given the changes of this chat still to be decided, or null if the chat has no proposal.</param>
    private async Task WorkAsync(
        ChatTask task, string root, string? active, string text, bool resumes, Func<ServerInfo, IReadOnlyList<WantedFile>?, Task<AgentResult>> run)
    {
        if (host.Connection.Info is not { } info || !info.Can("agent"))
        {
            throw new InvalidOperationException(T("This server does not offer the agent mode: it is an old version, or it is switched off there."));
        }
        var earlier = Proposals.Of(task.Thread) is { } live && Workspace.SamePath(root, live.Root) ? live : null;
        var undecided = earlier?.Undecided.Select(c => new WantedFile(c.Path, c.After) { Bytes = c.Document?.After }).ToList();
        await Proposals.WithdrawAsync(); // the files as they are, without what is only proposed
        AgentResult result;
        try
        {
            result = await run(info, undecided);
        }
        catch
        {
            await Proposals.ShowAgainAsync(task.Thread);
            await GiveBackAsync(task.Thread);
            throw;
        }
        if (result.Failure is { } failure)
        {
            task.Failed(failure);
        }
        if (result.Changes.Count == 0 && result.Documents.Count == 0 && undecided is not { Count: > 0 } && !resumes)
        {
            await Proposals.ShowAgainAsync(task.Thread);
            return;
        }
        var existing = new HashSet<string>(result.Files.Select(f => f.Path));
        var proposal = new Proposal(
            result.Summary,
            result.Changes.Select(c => new Change(c.Path, c.Content is null ? "delete" : existing.Contains(c.Path) ? "modify" : "create", c.Content ?? "", "")).ToList(),
            result.Tokens) { Documents = result.Documents };
        var how = host.Settings.AgentPermissions == "auto" && result.Sound ? "auto" : host.Settings.ProposalMode == "diff" ? "diff" : "review";
        await Proposals.PresentAsync(task, new NewProposal(new ProposalConversation("edit", result.Files, null, active), text, proposal, root, active, [], how));
    }

    /// <summary>Reviews what is not committed yet.</summary>
    public async Task ReviewChangesAsync(IPatolinkApi client, ChatTask task, string request)
    {
        var root = host.Context.AnyRoot ?? throw new InvalidOperationException(T("Open a folder or a file of the repository so Patogramer knows what to review."));
        if (!Workspace.IsRepository(root))
        {
            throw new InvalidOperationException(T("{0} is not a Git repository.", root));
        }
        var diff = await Git.DiffAsync(root, task.Ct);
        if (diff.Trim().Length == 0)
        {
            throw new InvalidOperationException(T("There are no uncommitted changes in the repository."));
        }
        await ReviewAsync(client, task, diff, request, T("Your uncommitted changes"), root);
    }

    public async Task ReviewAsync(IPatolinkApi client, ChatTask task, string diff, string request, string source, string root)
    {
        var review = await client.ReviewAsync(new ReviewRequest(diff, request, []) { Project = await Git.ProjectNameAsync(root) }, task.Ct);
        task.Ct.ThrowIfCancellationRequested();
        task.Reply(new Entry
        {
            Role = "assistant", Kind = "review", Source = source, Summary = review.Summary, Findings = review.Findings, Root = root, Tokens = Shown(review.Tokens),
        });
        Used(task, review.Tokens);
    }
}
