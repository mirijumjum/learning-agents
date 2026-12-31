namespace Patogramer.Core;

/// <summary>Messages that the developer sends with one click: from a button, an error, a review or some lines of the editor.</summary>
public sealed class Shortcuts(Controller host)
{
    /// <summary>Of what is known from Git about a conflict or some lines, the most characters that go with the message.</summary>
    private const int MaxFromGit = 13_000;

    private static string ExplainText => T("Explain what this code does, step by step, and point out possible problems.");

    /// <summary>The buttons of the welcome.</summary>
    public async Task StarterAsync(string action)
    {
        if (action == "explain")
        {
            await host.Messenger.RunAsync(ExplainText, mode: "ask");
        }
        else if (action is "tests" or "review" or "document")
        {
            await host.Messenger.RunAsync("", mode: action);
        }
    }

    /// <summary>Asks why the last build failed, or for a fix.</summary>
    public async Task HelpWithFailureAsync(bool fix)
    {
        if (host.Tasks.CanStart() && host.Context.TakeFailure() is { } failure)
        {
            await host.Messenger.RunAsync(
                fix ? T("Fix what makes {0} fail.", failure.Command) : T("Explain why {0} fails and how to fix it.", failure.Command),
                new Attachment(ContextText.BuildFailed(failure), T("output of {0}", failure.Command)), fix ? FixMode : "ask");
        }
    }

    public void DismissFailure()
    {
        host.Context.TakeFailure();
        host.Notify();
    }

    /// <summary>Somebody who is not looking at the panel is told, only if they asked for it.</summary>
    internal async Task BuildFailedAsync()
    {
        if (host.Settings.FailureHelp == "notice" && !host.Ide.PanelVisible && host.Context.PendingFailure() is { } failure
            && await host.Ide.NoticeAsync(T("{0} failed.", failure.Command), T("Explain it")))
        {
            host.Ide.ShowPanel();
            await HelpWithFailureAsync(fix: false);
        }
    }

    /// <summary>Reviews what is proposed, before it is applied.</summary>
    public async Task ReviewProposalAsync()
    {
        var live = host.Proposals.Current;
        var diff = string.Concat((live?.Undecided ?? []).Select(c => c.UnifiedDiff()));
        if (live is null || diff.Length == 0)
        {
            host.Tasks.Fail(T("There are no pending changes to review."));
            host.Notify();
            return;
        }
        if (!host.Tasks.CanStart())
        {
            return;
        }
        host.History.Add(Entry.User("review", T("Review the proposal")));
        await host.Tasks.RunAsync(T("Reviewing the proposal…"), async task => await host.Assistant.ReviewAsync(
            await host.Connection.EnsureAsync(), task, diff, "Review this proposed change before it is applied.", T("The proposal, before applying it"), live.Root));
    }

    /// <summary>Asks for a fix of a finding of a review, or of all those left.</summary>
    public async Task FixFindingsAsync(string entryId, int? index = null)
    {
        if (host.History.Find(entryId) is not { Findings: { } all, Root: { } root } entry || !host.Tasks.CanStart())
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
        host.History.Persist();
        var findings = chosen.Select(i => all[i]).ToList();
        await host.Messenger.RunAsync(
            findings.Count == 1 ? T("Fix this, in {0}: {1}", $"{findings[0].Path}:{findings[0].Line}", findings[0].Message) : T("Fix the {0} findings of the review.", findings.Count),
            new Attachment(ContextText.Findings(findings), T("the review"), (root, findings.Select(f => f.Path).Distinct().ToList())), FixMode);
    }

    /// <summary>Who fixes what a check or a review found: in a task of the agent, the agent.</summary>
    private string FixMode => host.History.Current.Agent ? "agent" : "fix";

    public Task OpenFindingAsync(string entryId, int index) => host.GuardAsync(async () =>
    {
        if (host.History.Find(entryId) is { Findings: { } findings, Root: { } root } && index >= 0 && index < findings.Count)
        {
            await host.Ide.ShowAsync(Workspace.ToFull(root, findings[index].Path), findings[index].Line - 1, focus: true);
        }
    });

    /// <summary>Asks for a fix of what makes the check fail, with its output.</summary>
    public async Task FixCheckAsync(string entryId)
    {
        if (host.History.Find(entryId) is { Kind: "check" } entry)
        {
            await host.Messenger.RunAsync(
                T("Fix what makes {0} fail.", entry.Command!),
                new Attachment(ContextText.CheckFailed(entry.Command!, entry.ExitCode ?? 1, entry.Output ?? ""), T("output of {0}", entry.Command!)), FixMode);
        }
    }

    /// <summary>Proposes how to join both sides of the conflicts of these files, or of the open one, or of all of them.</summary>
    public Task ResolveConflictsAsync(IReadOnlyList<string> wanted) => !host.Tasks.CanStart() ? Task.CompletedTask : host.GuardAsync(async () =>
    {
        var root = (wanted.Count > 0 ? host.Context.RootFor(wanted[0]) : host.Context.AnyRoot) ?? throw new InvalidOperationException(T("Open a folder or a file of the repository first."));
        async Task<List<string>> InConflictAsync(IEnumerable<string> names)
        {
            var found = new List<string>();
            foreach (var name in names)
            {
                if (Conflicts.In(await host.Ide.ReadAsync(Workspace.ToFull(root, name)) ?? "").Count > 0)
                {
                    found.Add(name);
                }
            }
            return found;
        }
        var asked = wanted.Count > 0 ? wanted.Select(full => Workspace.ToRelative(root, full))
            : host.Context.ActiveFile() is { } active && Workspace.SamePath(active.Root, root) ? [active.Relative] : [];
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
        await host.Messenger.RunAsync(text, new Attachment(await Conflicts.TextAsync(root, files, MaxFromGit, CancellationToken.None), T("both sides in Git"), (root, files)), "edit");
    });

    /// <summary>Asks why some lines (0-based) are as they are: their history in Git has the answer. Without a file, those selected or that of the caret.</summary>
    public Task WhyAsync(string? path = null, int first = 0, int last = 0) => !host.Tasks.CanStart() ? Task.CompletedTask : host.GuardAsync(async () =>
    {
        if (path is null && host.Ide.Active is { } editor)
        {
            (path, first) = (editor.Path, editor.StartLine);
            last = editor.EndColumn == 0 && editor.EndLine > first ? editor.EndLine - 1 : editor.EndLine;
        }
        if (path is null || await host.Ide.ReadAsync(path) is not { } text)
        {
            throw new InvalidOperationException(T("Open a file of a Git repository first."));
        }
        var root = host.Context.RootFor(path);
        var relative = Workspace.ToRelative(root, path);
        if (Workspace.MayHoldSecrets(relative))
        {
            throw new InvalidOperationException(T("{0} may hold secrets: its history is not sent.", relative));
        }
        var history = await LineHistory.TextAsync(root, relative, text, first + 1, last + 1, MaxFromGit, CancellationToken.None)
            ?? throw new InvalidOperationException(T("No commit has these lines yet, so Git does not know where they come from."));
        var lines = first == last ? $"{first + 1}" : $"{first + 1}–{last + 1}";
        await host.Ide.SelectLinesAsync(path, first, last);
        host.Context.IncludeActive = true;
        await host.Messenger.RunAsync(T("Why is this like this? ({0}:{1})", relative, lines), new Attachment(history, T("history of the lines {0}", lines)), "ask");
    });

    // --- From the editor -------------------------------------------------------------------------------------
    /// <summary>Sends a message about some lines of a file (0-based): the lightbulb and the chat in the editor use it.</summary>
    public async Task RunOnAsync(string path, int first, int last, string newMode, string text)
    {
        await host.Tabs.SetModeAsync(newMode); // in the chat, if the Agent tab was open
        if (!host.Tasks.CanStart())
        {
            return;
        }
        await host.Ide.SelectLinesAsync(path, first, last);
        host.Context.IncludeActive = true;
        await host.Messenger.RunAsync(text);
    }

    /// <summary>The buttons above a function.</summary>
    public async Task RunOnFunctionAsync(string path, CodeBlock block, string mode)
    {
        var problems = mode == "fix" ? await host.Ide.ProblemsAsync([path]) : [];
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
}
