using System.Text.RegularExpressions;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace DevFactory.Core;

/// <summary>What the agent leaves: the changes for the developer to decide, and how sure they can be of them.</summary>
/// <param name="Files">The files as the developer has them now; <paramref name="Changes"/>, as the agent leaves them.</param>
/// <param name="Sound">The check passes, or the project has none.</param>
/// <param name="Failure">It stopped half way: there may be changes all the same.</param>
public sealed record AgentResult(string Summary, IReadOnlyList<SourceFile> Files, IReadOnlyList<WantedFile> Changes, bool Sound, int Tokens, Exception? Failure);

/// <summary>What the agent starts from: a new message, or a run that stopped.</summary>
/// <param name="Proposed">Changes it goes on from: of this chat, still to be decided, or its own of an earlier time.</param>
internal sealed record AgentStart(SavedRun Run, IReadOnlyList<SourceFile> Files, IReadOnlyList<WantedFile> Proposed);

/// <summary>
/// The agent mode inside Visual Studio: it gives the model a copy of the project and the tools to work in it, asks the
/// developer for permission, and returns what changed. The controller shows it as any other proposal.
/// </summary>
public sealed class Agent(Controller host, string folder)
{
    private const int KeepRuns = 20;
    private static readonly TimeSpan RunLife = TimeSpan.FromDays(14);

    /// <summary>Tells the model that the steps it sees are of an earlier time.</summary>
    private const string GoesOn =
        "(This task stopped half way and the developer now wants you to go on with it. The steps below are what you had done. They may have changed files " +
        "since, or kept only part of your changes: read a file again before changing it.)";

    /// <summary>Tells the model that some of what it did is gone.</summary>
    private const string GoesBack =
        "(The developer has gone back to this moment of your work: what you did after the steps below no longer exists. From here they want something else: {0})";

    /// <summary>A longer diff is not reviewed.</summary>
    private const int MaxReviewChars = 300_000;

    private const int MaxHelpers = 4;
    private const int HelpersAtOnce = 2;
    private const int MaxActivity = 200;
    private const int DefaultToolChars = 60_000;

    private static readonly Regex Bullet = new(@"^\s*(\d+[.)]|[-*])\s+");

    /// <summary>What each run was doing, to go on if it stops.</summary>
    private FileStore<SavedRun> runs = new(folder, KeepRuns, RunLife);

    /// <summary>Those that finished, to go back to one of their steps.</summary>
    private FileStore<SavedRun> finished = new(FinishedIn(folder), KeepRuns, RunLife);

    private static string FinishedIn(string folder) => Path.Combine(folder, "finished");

    /// <summary>A task has its copy of the project: the developer's files are free again.</summary>
    public event Action<string>? Copied;

    private IIde Ide => host.Ide;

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

    /// <summary>Forgets what was allowed for good in a project.</summary>
    public void ForgetPermissions(string root) => host.Memory.Set(AllowedKey(root), null);

    /// <param name="proposed">Changes of this chat still to be decided: the agent goes on from them.</param>
    public Task<AgentResult> StartAsync(IDevFactoryApi client, ServerInfo info, ChatTask task, Question question, IReadOnlyList<WantedFile> proposed)
    {
        var context = question.Context;
        var run = new SavedRun(
            context.Root, question.Text, question.Full, context.Files.Select(f => f.Path).ToList(), context.Selection, question.Guide, context.Active, [], [], [], false);
        return RunAsync(client, info, task, new AgentStart(run, context.Files, proposed));
    }

    /// <summary>
    /// Goes on with a task that stopped, or from one of its steps if <paramref name="instead"/> says what to do now.
    /// <paramref name="undecided"/> are its changes still to be decided in the chat; null if the chat no longer has them
    /// (Visual Studio was closed), and then those it had saved are used.
    /// </summary>
    /// <param name="from">The message where it stopped, if it goes on from there.</param>
    public async Task<AgentResult> ResumeAsync(
        IDevFactoryApi client, ServerInfo info, ChatTask task, SavedRun saved, string? from, IReadOnlyList<WantedFile>? undecided, string? instead = null)
    {
        var files = new List<SourceFile>();
        foreach (var name in saved.Files)
        {
            if (await host.Previews.ReadProjectAsync(Workspace.ToFull(saved.Root, name)) is { } content)
            {
                files.Add(new SourceFile(name, content));
            }
        }
        var proposed = undecided?.ToList() ?? [];
        if (undecided is null)
        {
            foreach (var change in saved.Changes)
            {
                var current = await host.Previews.ReadProjectAsync(Workspace.ToFull(saved.Root, change.Path));
                proposed.Add(new WantedFile(change.Path, (await MergeWithAsync(current, change)).Content));
            }
        }
        var note = instead is null ? GoesOn : string.Format(GoesBack, instead);
        var run = saved with { Question = $"{saved.Question.Replace(GoesOn, "").TrimEnd()}\n\n{note}" };
        var store = runs;
        var result = await RunAsync(client, info, task, new AgentStart(run, files, proposed));
        if (from is not null)
        {
            store.Remove(from);
        }
        return result;
    }

    private async Task<AgentResult> RunAsync(IDevFactoryApi client, ServerInfo info, ChatTask task, AgentStart start)
    {
        var back = start.Run.Back ?? new Checkpoints();
        var state = start.Run with { Back = back };
        var root = state.Root;
        var ct = task.Ct;
        var store = runs;
        var ended = finished;
        var settings = host.Settings;
        var autonomy = settings.AgentPermissions;
        var configured = settings.McpServerList();
        var entry = task.Reply(new Entry { Role = "assistant", Kind = "agent", Text = "", Streaming = true, Looked = [T("Copying the project…")], Plan = state.Plan });
        var activity = new List<string>();
        void Did(string what)
        {
            activity.Add(what);
            entry.Looked = activity.Skip(activity.Count - MaxActivity).ToList();
            host.Notify();
        }
        void End(string text)
        {
            entry.Text = text;
            entry.Streaming = null;
            entry.Live = null;
            entry.Points = back.Points.Select(p => p.Label).ToList();
            task.History.Persist();
        }
        var tokens = 0;
        void Spent(int more)
        {
            tokens += more;
            task.Spent(more);
            entry.Tokens = tokens > 0 ? tokens : null;
            host.Notify();
        }
        void SetPlan(IReadOnlyList<PlanStep> plan)
        {
            state = state with { Plan = plan };
            entry.Plan = plan;
            host.Notify();
        }
        if (state.Steps.Count > 0)
        {
            store.Save(entry.Id, state); // it can go on again even if it stops at once
        }
        WorkCopy? copy = null;
        IReadOnlyList<McpServer> servers = [];
        var reviewed = "";
        try
        {
            copy = await WorkCopy.CreateAsync(root, ProjectTools.Unsaved(host.Previews, root), start.Proposed, ct);
            Copied?.Invoke(task.Thread);
            var check = settings.CheckCommand.Length > 0 ? settings.CheckCommand : Check.Detect(copy.Folder, InCopy(copy, root));
            servers = await ConnectAsync(configured, info.McpAllowed ?? ["*"], Did, ct);
            var external = McpServer.NameAll(servers);
            var box = MakeToolbox(root, copy);
            var tools = await AgentTools.CreateAsync(copy, box, MakePermissions(root, autonomy, task), new AgentToolsOptions(
                check, start.Proposed.Count > 0, SetPlan,
                (command, output) =>
                {
                    entry.Live = output is null ? null : new LiveOutput(command, output);
                    host.Notify();
                },
                !settings.AgentPlan || autonomy != "ask" || state.Approved || !info.Can("agent_plan") ? null : async (steps, notes) =>
                {
                    var reply = await ApprovePlanAsync(task, steps, notes);
                    state = state with { Approved = reply.Approved };
                    return reply;
                }));
            AddIdeTools(box, tools, copy, root);
            var project = await Git.ProjectNameAsync(root);
            AddTalkingTools(box, tools, client, info, task, root, project, autonomy, Did, Spent);
            var own = box.Tools.Keys.ToList();
            foreach (var pair in external)
            {
                var (server, tool, _) = pair.Value;
                box.Tools[pair.Key] = async (args, _, stop) =>
                {
                    await tools.AllowAsync(new PermissionRequest("external", T("Use {0} of {1}", tool, server.Name), args.ToString(Formatting.Indented), $"{server.Name}/{tool}"));
                    return await server.CallAsync(tool, args, stop);
                };
            }
            Task<ToolResult> Run(ToolCall call, int limit)
            {
                if (call.Name is not ("update_plan" or "propose_plan"))
                {
                    Did(external.TryGetValue(call.Name, out var used) ? T("Used {0}", $"{used.Server.Name} · {used.Tool}") : ProjectTools.Describe(call));
                }
                return box.RunAsync(call, limit, ct);
            }
            var request = new AgentRequest(
                state.Question, start.Files, state.Selection, state.Guide, Environment(check, autonomy), external.Values.Select(e => e.Described).ToList()) { Project = project };
            async Task KeepAsync(IReadOnlyList<ToolStep> steps)
            {
                state = state with { Steps = steps };
                if (tools.Touched || (start.Proposed.Count > 0 && state.Changes.Count == 0))
                {
                    tools.Touched = false;
                    var changes = (await copy!.ChangesAsync()).Changes;
                    if (back.Points.Count == 0 && changes.Count > 0)
                    {
                        back.Add(T("Before changing anything"), steps.Count - 1, start.Run.Plan.Count > 0 ? start.Run.Plan : state.Plan, state.Changes);
                    }
                    state = state with { Changes = changes };
                    back.Add(activity.LastOrDefault() ?? "", steps.Count, state.Plan, changes);
                }
                store.Save(entry.Id, state);
            }
            async Task<(ToolCall, string)?> ReviewAsync()
            {
                if (!settings.AgentReview || state.Reviewed)
                {
                    return null;
                }
                var findings = await ReviewOwnAsync(client, copy!, state.Task, project, Did, Spent, ct);
                state = state with { Reviewed = true };
                if (findings is null)
                {
                    return null;
                }
                reviewed = findings.Count > 0
                    ? T("It reviewed its own changes, and went over {0} thing(s) that it found.", findings.Count)
                    : T("It reviewed its own changes and found nothing wrong.");
                return findings.Count > 0 ? (new ToolCall($"review-{activity.Count}", "review_changes", []), ContextText.SelfReview(findings)) : null;
            }
            var done = await AgentLoop.RunAsync(new AgentWork(
                use =>
                {
                    entry.Text = "";
                    host.Notify();
                    return client.AgentStreamAsync(use.In(request), piece =>
                    {
                        entry.Text += piece;
                        host.Notify();
                    }, ct);
                },
                Run,
                async () =>
                {
                    if (!await tools.NeedsCheckAsync())
                    {
                        return null;
                    }
                    var call = new ToolCall($"check-{activity.Count}", "run_check", []);
                    var found = await Run(call, 12_000);
                    // It passes, or the developer does not want it to run: nothing to go on from.
                    return tools.Checked?.ExitCode == 0 || tools.CheckRefused ? null : (call, found.Text);
                },
                own, info.ToolChars ?? DefaultToolChars, settings.AgentMaxRounds, settings.AgentMaxTokens, Spent, state.Steps, KeepAsync, ReviewAsync), ct);
            var sound = done.Stopped is null && (check is null || (tools.Checked?.ExitCode == 0 && !await tools.NeedsCheckAsync()));
            var result = await CollectAsync(root, copy, $"{CheckText(check, tools)} {reviewed}".TrimEnd(), sound, tokens, null);
            if (done.Stopped is null)
            {
                store.Remove(entry.Id); // finished: nothing to go on with
                if (back.Points.Count > 0)
                {
                    ended.Save(entry.Id, state);
                }
            }
            End(EndText(done));
            return result;
        }
        catch (Exception error)
        {
            End(entry.Text ?? "");
            // What it had done is not lost: the developer decides.
            var failure = ct.IsCancellationRequested ? new OperationCanceledException(ct) : error;
            AgentResult? left = null;
            if (copy is not null)
            {
                try
                {
                    left = await CollectAsync(root, copy, T("Not finished: this is what was done so far."), false, tokens, failure);
                }
                catch (Exception)
                {
                    // nothing can be saved: the failure itself is told
                }
            }
            if (left is { Changes.Count: > 0 })
            {
                return left;
            }
            if (failure == error)
            {
                throw;
            }
            throw failure;
        }
        finally
        {
            foreach (var server in servers)
            {
                server.Dispose();
            }
            copy?.Dispose();
            task.Say(host.IsDemo ? "" : T("{0} tokens.", tokens));
        }
    }

    /// <summary>Another model reads what the agent changed. Null: there is nothing to review, or it could not be.</summary>
    private static async Task<IReadOnlyList<Finding>?> ReviewOwnAsync(
        IDevFactoryApi client, WorkCopy copy, string request, string project, Action<string> did, Action<int> spent, CancellationToken ct)
    {
        var diff = string.Concat((await copy.ChangesAsync()).Changes.Select(c => LineDiff.Unified(c.Path, c.Before, c.After)));
        if (diff.Length == 0)
        {
            return null;
        }
        did(T("Reviewing its own changes"));
        try
        {
            if (diff.Length > MaxReviewChars)
            {
                throw new InvalidOperationException(T("there are too many"));
            }
            var what = request.Length > 10_000 ? request.Substring(0, 10_000) : request;
            var review = await client.ReviewAsync(new ReviewRequest(diff, what, []) { Project = project, Activity = "helper" }, ct);
            spent(review.Tokens);
            return review.Findings.Where(f => f.Severity != "info").ToList();
        }
        catch (Exception ex) when (!ct.IsCancellationRequested)
        {
            did(T("It could not review its changes: {0}", ex.Message));
            return null;
        }
    }

    /// <summary>Shows the plan before anything is changed: the developer can correct it, or ask for another.</summary>
    private static async Task<PlanReply> ApprovePlanAsync(ChatTask task, IReadOnlyList<string> steps, string? notes)
    {
        var reply = await task.PromptAsync(new Prompt(
            "plan", T("This is my plan. Is it all right?"), [new PromptOption("ok", T("Go ahead")), new PromptOption("other", T("Another plan"))], notes, Steps: steps));
        if (reply.Value != "ok")
        {
            return new PlanReply(false, [], reply.Text);
        }
        var wanted = reply.Text.Split('\n').Select(line => Bullet.Replace(line, "").Trim()).Where(line => line.Length > 0).ToList();
        return new PlanReply(true, wanted.Count > 0 ? wanted : steps);
    }

    /// <summary>A change of the agent over the file as it is now. <c>Clash</c>: both touch the same lines, and the agent's stay.</summary>
    private static async Task<(string? Content, bool Clash)> MergeWithAsync(string? current, WorkChange change)
    {
        if ((current is null ? null : Workspace.Normalize(current).TrimStart('\uFEFF')) == change.Before)
        {
            return (change.After, false);
        }
        var merged = current is not null && change.Before is not null && change.After is not null ? await WorkCopy.MergeAsync(current, change.Before, change.After) : null;
        return (merged ?? change.After, merged is null);
    }

    /// <summary>The open solution, in the copy.</summary>
    private string? InCopy(WorkCopy copy, string root) =>
        Ide.Solution is { } solution && Workspace.IsInside(root, solution) && !Workspace.SamePath(root, solution)
            ? Path.Combine(copy.Folder, Workspace.ToRelative(root, solution).Replace('/', '\\'))
            : null;

    /// <summary>The changes, over the files as the developer has them now (they may have gone on working meanwhile).</summary>
    private async Task<AgentResult> CollectAsync(string root, WorkCopy copy, string summary, bool sound, int tokens, Exception? failure)
    {
        var (changes, skipped) = await copy.ChangesAsync();
        var files = new List<SourceFile>();
        var wanted = new List<WantedFile>();
        var clashes = new List<string>();
        foreach (var change in changes)
        {
            var current = await host.Previews.ReadProjectAsync(Workspace.ToFull(root, change.Path));
            if (current is not null)
            {
                files.Add(new SourceFile(change.Path, current));
            }
            var (content, clash) = await MergeWithAsync(current, change);
            wanted.Add(new WantedFile(change.Path, content));
            if (clash)
            {
                clashes.Add(change.Path);
            }
        }
        string[] notes =
        [
            summary,
            clashes.Count > 0 ? T("You changed these files meanwhile, in the same lines: check that nothing of yours is lost: {0}.", string.Join(", ", clashes)) : "",
            skipped.Count > 0 ? T("Not included, because they are not text or may hold secrets: {0}.", string.Join(", ", skipped.Take(10))) : "",
        ];
        return new AgentResult(string.Join("\n\n", notes.Where(n => n.Length > 0)), files, wanted, sound && clashes.Count == 0, tokens, failure);
    }

    private Permissions MakePermissions(string root, string autonomy, ChatTask task)
    {
        List<string> Allowed() => host.Memory.Get<List<string>>(AllowedKey(root)) ?? [];
        return new Permissions(autonomy, async (request, always, risk) =>
        {
            var reply = await task.PromptAsync(PermissionPrompt(request, always, risk is not null));
            return new PermissionReply(reply.Value is "once" or "always" ? reply.Value : "no", reply.Text);
        }, key => Allowed().Contains(key), key => host.Memory.Set(AllowedKey(root), Allowed().Append(key).Distinct().ToList()));
    }

    /// <summary>Reading and searching happen in the copy, with what the agent changed; the commits are those of the project.</summary>
    private static Toolbox MakeToolbox(string root, WorkCopy copy)
    {
        var editor = new ProjectEditor(relative => Task.FromResult(copy.Read(relative)), () => []);
        var box = new Toolbox(copy.Folder, editor);
        var project = new Toolbox(root, editor);
        var mine = box.Tools["git_changes"];
        box.Tools.Remove("git_history");
        if (project.Tools.TryGetValue("git_history", out var commits))
        {
            box.Tools["git_history"] = commits;
            box.Tools["git_changes"] = (args, limit, ct) => (args.Text("commit") is null ? mine : project.Tools["git_changes"])(args, limit, ct);
        }
        return box;
    }

    /// <summary>What Visual Studio knows about the code, with what the agent changed in its copy.</summary>
    private void AddIdeTools(Toolbox box, AgentTools tools, WorkCopy copy, string root)
    {
        var project = ProjectTools.Create(Ide, host.Previews, root, DefaultToolChars, [], _ => { });
        Tool AsItWas(string name) => async (args, limit, ct) =>
            $"(In the project as it was before your changes)\n{(await project.RunAsync(new ToolCall("", name, args), limit - 60, ct)).Text}";
        async Task<List<WantedFile>> ChangedAsync() =>
            (await copy.ChangesAsync()).Changes.Select(c => new WantedFile(Workspace.ToFull(root, c.Path), c.After)).ToList();
        box.Tools["find_definition"] = AsItWas("find_definition");
        box.Tools["find_references"] = AsItWas("find_references");
        box.Tools["list_problems"] = async (args, _, ct) =>
        {
            var only = args.Text("path") is { } path ? Workspace.ToFull(root, await box.ResolveAsync(path)) : null;
            var changed = await ChangedAsync();
            if (only is not null && !changed.Any(c => Workspace.SamePath(c.Path, only)))
            {
                changed.Add(new WantedFile(only, copy.Read(Workspace.ToRelative(root, only))));
            }
            var problems = (await Ide.ProblemsWithAsync(changed, ct))?.Where(p => Workspace.IsInside(root, p.Path) && (only is null || Workspace.SamePath(p.Path, only)))
                .Select(p => p with { Path = Workspace.ToRelative(root, p.Path) }).OrderByDescending(p => p.IsError).ToList();
            return problems is { Count: > 0 }
                ? ContextText.Problems(problems)
                : $"The IDE {(problems is null ? "does not check" : "shows no problems in")} those files. Not every language is checked in the copy: run_check is what counts.";
        };
        box.Tools["rename_symbol"] = async (args, _, ct) =>
        {
            var file = await box.ResolveAsync(args.Required("path"));
            string name = args.Required("name"), next = args.Required("new_name");
            var line = args.Number("line") ?? 1;
            var near = ProjectTools.NearestLine(copy.Read(file) ?? "", name, line) ?? throw new ToolException($"{name} is not in {file}:{line}.");
            if (await Ide.RenameAsync(await ChangedAsync(), Workspace.ToFull(root, file), near, name, next, ct) is not { Count: > 0 } touched)
            {
                throw new ToolException($"The IDE cannot rename {name} in this language: use search_code and edit_file.");
            }
            if (touched.Any(f => !Workspace.IsInside(root, f.Path)))
            {
                throw new ToolException($"{name} is also used outside the project: it cannot be renamed.");
            }
            var written = new List<string>();
            foreach (var (full, content) in touched)
            {
                var relative = Workspace.ToRelative(root, full);
                await tools.ChangeAsync(relative, copy.Read(relative), content);
                written.Add(relative);
            }
            var left = (await Git.RunAsync(copy.Folder, ct, 1, "grep", "--untracked", "-lwF", "-e", name)).Trim();
            return $"Renamed in: {string.Join(", ", written)}." + (left.Length == 0 ? ""
                : $"\n{name} is still written in these files. See whether they mean the same thing, and change them too if so:\n{string.Join("\n", left.Split('\n').Take(30))}");
        };
    }

    private void AddTalkingTools(
        Toolbox box, AgentTools tools, IDevFactoryApi client, ServerInfo info, ChatTask task, string root, string project, string autonomy, Action<string> did, Action<int> spent)
    {
        box.Tools["remember"] = async (args, _, _) =>
        {
            var note = args.Required("note");
            await tools.AllowAsync(new PermissionRequest("note", T("Remember this about the project, in every chat"), note));
            ProjectNotes.Add(root, note);
            return "Written down.";
        };
        box.Tools["ask_helpers"] = async (args, _, ct) => await AskHelpersAsync(client, info, root, project, args.Texts("questions").Take(MaxHelpers).ToList(), did, spent, ct);
        if (autonomy == "ask")
        {
            box.Tools["ask_developer"] = async (args, _, _) =>
            {
                var options = args.Texts("options").Take(4).Select(o => new PromptOption(o, o)).ToList();
                var reply = await task.PromptAsync(new Prompt("question", args.Required("question"), options));
                return $"The developer answers: {(reply.Text.Length > 0 ? reply.Text : reply.Value.Length > 0 ? reply.Value : "(nothing)")}";
            };
        }
    }

    /// <summary>Several questions about the code at once, each with its own conversation that only reads.</summary>
    private async Task<string> AskHelpersAsync(
        IDevFactoryApi client, ServerInfo info, string root, string project, IReadOnlyList<string> questions, Action<string> did, Action<int> spent, CancellationToken ct)
    {
        if (questions.Count == 0)
        {
            throw new ToolException("\"questions\" is missing.");
        }
        var answers = new string[questions.Count];
        var next = -1;
        async Task Help()
        {
            for (var i = Interlocked.Increment(ref next); i < questions.Count; i = Interlocked.Increment(ref next))
            {
                var mine = i;
                var tools = ProjectTools.Create(Ide, host.Previews, root, (info.ToolChars ?? DefaultToolChars) / 2, [], call => did($"{T("Helper {0}", mine + 1)}: {ProjectTools.Describe(call)}"));
                try
                {
                    var request = new AskRequest(questions[mine], []) { Project = project, Activity = "helper" };
                    var (reply, tokens, _) = await ToolLoop.AskAsync(use => client.AskStreamAsync(use.In(request), _ => { }, ct), tools, ct);
                    spent(tokens);
                    answers[i] = reply.Answer;
                }
                catch (Exception ex) when (!ct.IsCancellationRequested)
                {
                    answers[i] = $"Error: {ex.Message}";
                }
            }
        }
        await Task.WhenAll(Enumerable.Range(0, HelpersAtOnce).Select(_ => Help()));
        return string.Join("\n\n", questions.Select((q, i) => $"## {q}\n\n{answers[i]}"));
    }

    /// <summary>The developer's MCP servers that the company allows. One that fails does not stop the task.</summary>
    private static async Task<IReadOnlyList<McpServer>> ConnectAsync(
        IReadOnlyDictionary<string, McpSettings> configured, IReadOnlyList<string> allowed, Action<string> did, CancellationToken ct)
    {
        var connected = await Task.WhenAll(configured.Select(async pair =>
        {
            var (name, settings) = (pair.Key, pair.Value);
            if (!settings.IsAllowed(allowed))
            {
                did(T("{0} is not used: your company's server does not allow “{1}”", name, settings.Describe()));
                return null;
            }
            try
            {
                var server = await McpServer.ConnectAsync(name, settings, ct);
                did(T("Connected to {0} ({1} tools)", name, server.Tools.Count));
                return server;
            }
            catch (Exception ex)
            {
                did(T("{0} could not be started: {1}", name, ex.Message));
                return null;
            }
        }));
        return connected.OfType<McpServer>().ToList();
    }

    private static Prompt PermissionPrompt(PermissionRequest request, bool always, bool risky)
    {
        var lasting = request.Kind switch
        {
            "edit" => T("Allow all changes in this task"),
            "page" => T("Always this site, in this project"),
            _ => T("Always in this project"),
        };
        return new Prompt(
            "permission", request.Title,
            [new PromptOption("once", T("Allow")), .. always ? new[] { new PromptOption("always", lasting) } : [], new PromptOption("no", T("No"))],
            request.Reason, request.Detail, request.Kind == "edit",
            request.Kind == "external" ? T("This tool belongs to another program: it gets what is shown here, and may act outside this project.")
                : !risky ? null
                : request.Kind == "page" ? T("This address is inside your computer or your network, and what it says goes to the model.")
                : T("Look at it twice: it could affect things outside this project."));
    }

    private static string Environment(string? check, string autonomy) => string.Join("\n",
        "System: Windows, commands run in cmd.exe.",
        check is null ? "No tests or build were found, so there is no run_check: check your work in another way if you can." : $"run_check runs: {check}",
        "Installed dependencies are shared with the project. Files that Git ignores are not in the copy.",
        autonomy == "ask"
            ? "The developer is asked for permission for each change and command."
            : "Nobody is watching: decide by yourself, and say in the final answer what you assumed. Risky commands are refused.");

    /// <summary>What the developer should know about the check, whatever the model says.</summary>
    private static string CheckText(string? command, AgentTools tools) =>
        command is null ? T("Not tried: no tests or build were found in the project (Tools > Options > Patogramer, Check command).")
        : tools.Checked is not { } result || tools.CheckRefused ? T("Not tried: `{0}` has not run.", command)
        : result.ExitCode == 0 ? T("Tried with `{0}`: it passes.", command)
        : T("Careful: `{0}` still fails with these changes.", command);

    private static string EndText(AgentFinished done)
    {
        var why = done.Stopped switch
        {
            "rounds" => T("Stopped: it reached the most steps a task may take (Tools > Options > Patogramer, Agent: most steps)."),
            "tokens" => T("Stopped: it reached the most tokens a task may use (Tools > Options > Patogramer, Agent: most tokens)."),
            _ => "",
        };
        return string.Join("\n\n", new[] { done.Text, why }.Where(t => t.Length > 0));
    }
}
