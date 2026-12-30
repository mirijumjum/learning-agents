using System.Text.RegularExpressions;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace DevFactory.Core;

/// <summary>What the agent leaves: the changes for the developer to decide, and how sure they can be of them.</summary>
/// <param name="Files">The files as the developer has them now; <paramref name="Changes"/>, as the agent leaves them.</param>
/// <param name="Sound">The check passes. Without one, nothing says that it works: the developer decides.</param>
/// <param name="Failure">It stopped half way: there may be changes all the same.</param>
public sealed record AgentResult(string Summary, IReadOnlyList<SourceFile> Files, IReadOnlyList<WantedFile> Changes, bool Sound, int Tokens, Exception? Failure, AgentReport? Report = null)
{
    /// <summary>What it leaves that is not text, over what the developer has now.</summary>
    public IReadOnlyList<DocumentChange> Documents { get; init; } = [];
}

/// <summary>What the agent starts from: a new message, or a run that stopped.</summary>
/// <param name="Proposed">Changes it goes on from: of this chat, still to be decided, or its own of an earlier time.</param>
internal sealed record AgentStart(SavedRun Run, IReadOnlyList<SourceFile> Files, IReadOnlyList<WantedFile> Proposed);

/// <summary>What the parts of one task share.</summary>
/// <param name="Check">The command that checks the project.</param>
/// <param name="Parts">The projects that it checks.</param>
/// <param name="Container">Where the commands run. Null: in this computer.</param>
/// <param name="Mixes">Each of the server's two models does what suits it.</param>
/// <param name="Did">Shows what is being done.</param>
/// <param name="Used">Tokens of the whole task, with those of its helpers.</param>
internal sealed record AgentJob(
    IDevFactoryApi Client, ServerInfo Info, ChatTask Task, string Root, string Project, string? Guide, string? Check, IReadOnlyList<ProjectPart> Parts, string Autonomy, Container? Container, Permissions Permissions,
    bool Chooses, bool Mixes, string Chosen, Action<string> Did, Action<int> Spent, Func<int> Used)
{
    public int ToolChars => Info.ToolChars ?? Agent.DefaultToolChars;

    /// <summary>The model for a part of the work. Null: the server has only one.</summary>
    public string? Model(Part part) => !Chooses ? null : Mixes ? ModelParts.For(part, Chosen) : Chosen;
}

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
    internal const int DefaultToolChars = 60_000;

    /// <summary>The tools of a helper that writes.</summary>
    private static readonly string[] HelperTools = ["list_files", "search_code", "read_file", "git_history", "git_changes", "edit_file", "write_file", "delete_file", "run_check"];

    private static readonly Regex Bullet = new(@"^\s*(\d+[.)]|[-*])\s+");

    /// <summary>How to say something to the tasks that are being done, by their chat.</summary>
    private readonly Dictionary<string, Action<string>> listening = [];

    /// <summary>What each run was doing, to go on if it stops.</summary>
    private FileStore<SavedRun> runs = new(folder, KeepRuns, RunLife);

    /// <summary>Those that finished, to go back to one of their steps.</summary>
    private FileStore<SavedRun> finished = new(FinishedIn(folder), KeepRuns, RunLife);

    private static string FinishedIn(string folder) => Path.Combine(folder, "finished");

    /// <summary>A task has its copy of the project: the developer's files are free again.</summary>
    public event Action<string>? Copied;

    private IIde Ide => host.Ide;

    /// <summary>Whether the task of a chat can be told something while it is done.</summary>
    public bool Listens(string thread) => listening.ContainsKey(thread);

    /// <summary>The developer says something to the agent while it works: it reads it before its next step.</summary>
    public void Tell(string thread, string text)
    {
        if (listening.TryGetValue(thread, out var tell))
        {
            tell(text);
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

    /// <summary>How to run only the tests of what changed in a copy, unless the developer always wants all of them.</summary>
    private Func<IReadOnlyList<string>, Task<string?>>? Narrower(WorkCopy copy, IReadOnlyList<ProjectPart> parts) => !host.Settings.AgentRelatedTests ? null : async changed =>
    {
        var files = (await Repository.FilesAsync(copy.Folder, CancellationToken.None)).Select(f => f.Path).ToList();
        var narrowed = false;
        var checks = Check.PartsWith(parts, changed).Select(part =>
        {
            string Within(string file) => part.Folder.Length > 0 ? $"{part.Folder}/{file}" : file;
            var tests = RelatedTests.Find(Check.FilesIn(changed, part), Check.FilesIn(files, part), file => copy.Read(Within(file)));
            var command = RelatedTests.Narrow(part.Command, tests, TestScript(copy.Read(Within("package.json"))));
            narrowed |= command is not null;
            return part with { Command = command ?? part.Command };
        }).ToList();
        return narrowed ? Check.Join(checks) : null;
    };

    /// <summary>The "test" of a package.json.</summary>
    private static string TestScript(string? json)
    {
        try
        {
            return JObject.Parse(json ?? "{}")["scripts"]?["test"]?.ToString() ?? "";
        }
        catch (JsonException)
        {
            return ""; // it is broken: only the whole check can say so
        }
    }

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
        if (undecided is null && saved.Documents is { Count: > 0 } lost)
        {
            note += $"\n\n(These files that you had made or changed are not text and are now as they were before your work: {string.Join(", ", lost)}. If they are still needed, make them again.)";
        }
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
        var level = Effort.LevelOf(settings);
        var began = DateTime.UtcNow;
        var autonomy = settings.AgentPermissions;
        var configured = settings.McpServerList();
        var said = (state.Unread ?? []).Select(text => new SaidMeanwhile(text, false)).ToList();
        var entry = task.Reply(new Entry { Role = "assistant", Kind = "agent", Text = "", Streaming = true, Looked = [T("Copying the project…")], Plan = state.Plan, Said = said.ToList() });
        var activity = new List<string>();
        void Did(string what)
        {
            lock (activity) // helpers work at the same time
            {
                activity.Add(what);
                entry.Looked = activity.Skip(activity.Count - MaxActivity).ToList();
            }
            host.Notify();
        }
        List<string> Unread() => said.Where(s => !s.Read).Select(s => s.Text).ToList();
        void ShowSaid()
        {
            state = state with { Unread = Unread() };
            entry.Said = said.ToList();
            host.Notify();
        }
        string? News()
        {
            if (Unread() is not { Count: > 0 } texts)
            {
                return null;
            }
            said = said.Select(s => s with { Read = true }).ToList();
            ShowSaid();
            return $"The developer writes to you while you work:\n{string.Join("\n\n", texts)}";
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
            lock (activity)
            {
                tokens += more;
                task.Spent(more);
                entry.Tokens = tokens > 0 ? tokens : null;
            }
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
        listening[task.Thread] = text =>
        {
            said.Add(new SaidMeanwhile(text, false));
            ShowSaid();
            if (store.Has(entry.Id))
            {
                store.Save(entry.Id, state);
            }
        };
        WorkCopy? copy = null;
        AgentTools? tools = null;
        IReadOnlyList<McpServer> servers = [];
        int? reviewed = null;
        try
        {
            var container = settings.Container;
            if (container is not null)
            {
                await container.CheckAsync(ct);
            }
            copy = await WorkCopy.CreateAsync(root, ProjectTools.Unsaved(host.Previews, root), start.Proposed, ct, withDependencies: container is null); // those of Windows are of no use in Linux
            Copied?.Invoke(task.Thread);
            var parts = settings.CheckCommand.Length > 0 ? [new ProjectPart("", settings.CheckCommand)] : Check.FindAll(copy.Folder, InCopy(copy, root), windows: container is null);
            var check = Check.Join(parts);
            servers = await ConnectAsync(configured, info.McpAllowed ?? ["*"], Did, ct);
            var external = McpServer.NameAll(servers);
            var box = MakeToolbox(root, copy);
            var job = new AgentJob(
                client, info, task, root, await Git.ProjectNameAsync(root), state.Guide, check, parts, autonomy, container, MakePermissions(root, autonomy, task),
                info.Can("model_choice"), settings.AgentMixModels, settings.AgentModel, Did, Spent, () => tokens);
            var acting = tools = await AgentTools.CreateAsync(copy, box, job.Permissions, new AgentToolsOptions(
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
                }, Proves: settings.AgentTestFirst, Narrow: Narrower(copy, parts), Container: container, CheckOf: changed => Check.Join(Check.PartsWith(parts, changed))));
            AddIdeTools(box, acting, copy, root);
            AddTalkingTools(box, acting, job);
            if (settings.AgentHelpers)
            {
                box.Tools["share_work"] = async (args, _, _) => await ShareAsync(acting, box, copy, args, job, settings.AgentMaxRounds, settings.AgentMaxTokens);
            }
            var own = box.Tools.Keys.ToList();
            foreach (var pair in external)
            {
                var (server, tool, _) = pair.Value;
                box.Tools[pair.Key] = async (args, _, stop) =>
                {
                    await acting.AllowAsync(new PermissionRequest("external", T("Use {0} of {1}", tool, server.Name), args.ToString(Formatting.Indented), $"{server.Name}/{tool}"));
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
                state.Question, start.Files, state.Selection, state.Guide, Environment(check, autonomy, container), external.Values.Select(e => e.Described).ToList()) { Project = job.Project };
            async Task KeepAsync(IReadOnlyList<ToolStep> steps, WorkSummary? memory)
            {
                state = state with { Steps = steps, Memory = memory };
                if (acting.Touched || (start.Proposed.Count > 0 && state.Changes.Count == 0))
                {
                    acting.Touched = false;
                    var (changes, documents, _) = await copy!.ChangesAsync();
                    if (back.Points.Count == 0 && changes.Count > 0)
                    {
                        back.Add(T("Before changing anything"), steps.Count - 1, start.Run.Plan.Count > 0 ? start.Run.Plan : state.Plan, state.Changes);
                    }
                    state = state with { Changes = changes, Documents = documents.Select(d => d.Path).ToList() };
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
                var findings = await ReviewOwnAsync(copy!, state.Task, job);
                state = state with { Reviewed = true };
                reviewed = findings?.Count ?? -1;
                return findings?.Count > 0 ? (new ToolCall($"review-{activity.Count}", "review_changes", []), ContextText.SelfReview(findings)) : null;
            }
            async Task<(ToolCall, string)?> VerifyAsync()
            {
                if (await acting.NeedsCheckAsync())
                {
                    var call = new ToolCall($"check-{activity.Count}", "run_check", []);
                    acting.Finishing = true;
                    var found = await Run(call, 12_000);
                    acting.Finishing = false;
                    if (acting.Checked?.ExitCode != 0 && !acting.CheckRefused)
                    {
                        return (call, found.Text);
                    } // It passes, or the developer does not want it to run: nothing to go on from.
                }
                if (await acting.NeedsProofAsync())
                {
                    Did(T("Trying again the test of the fix"));
                    var found = await acting.ProveAgainAsync(12_000, ct);
                    var (tests, command, _, proven) = acting.Proof!;
                    return proven ? null : (new ToolCall($"proof-{activity.Count}", "prove_fix", new JObject { ["tests"] = new JArray(tests), ["command"] = command }), found);
                }
                return null;
            }
            Task<Summary> SummarizeAsync(IReadOnlyList<ToolStep> steps)
            {
                Did(T("Summing up what it has done, to make room"));
                return client.SummarizeAsync(new SummaryRequest(state.Question, steps) { Project = job.Project }, ct);
            }
            var done = await AgentLoop.RunAsync(new AgentWork(
                use =>
                {
                    entry.Text = "";
                    host.Notify();
                    return client.AgentStreamAsync(use.In(request with { Model = job.Model(acting.IsPlanning ? Part.Plan : Part.Work) }), piece =>
                    {
                        entry.Text += piece;
                        host.Notify();
                    }, ct);
                },
                Run, VerifyAsync, own, job.ToolChars, settings.AgentMaxRounds, settings.AgentMaxTokens, Spent, state.Steps, KeepAsync, ReviewAsync,
                state.Memory, News, info.Can("agent_summary") ? SummarizeAsync : null, job.Used), ct);
            var sound = done.Stopped is null && tools.Checked?.ExitCode == 0 && !await tools.NeedsCheckAsync() && tools.Proof?.Proven != false;
            var tried = new Tried(new CheckTried(tools.Checked?.Command ?? check, tools.Checked?.ExitCode, tools.CheckRefused), tools.Proof is { } proof ? (proof.Command, proof.Proven) : null, reviewed);
            var result = await CollectAsync(root, copy, "", sound, tokens, null, tried);
            entry.Report = result.Report;
            if (done.Stopped is null)
            {
                store.Remove(entry.Id); // finished: nothing to go on with
                if (back.Points.Count > 0)
                {
                    ended.Save(entry.Id, state);
                }
            }
            End(EndText(done));
            if (done.Stopped is null && start.Run.Steps.Count == 0 && tokens > 0) // one that went on did only a part here
            {
                host.Memory.Set(DoneKey(root), Estimate.Add(Done(root), new DoneTask(level, tokens, (DateTime.UtcNow - began).TotalSeconds)));
            }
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
            listening.Remove(task.Thread);
            tools?.Dispose();
            foreach (var server in servers)
            {
                server.Dispose();
            }
            copy?.Dispose();
            task.Say(host.IsDemo ? "" : T("{0} tokens.", tokens));
        }
    }

    /// <summary>Another model reads what the agent changed. Null: there is nothing to review, or it could not be.</summary>
    private static async Task<IReadOnlyList<Finding>?> ReviewOwnAsync(WorkCopy copy, string request, AgentJob job)
    {
        var ct = job.Task.Ct;
        var diff = string.Concat((await copy.ChangesAsync()).Changes.Select(c => LineDiff.Unified(c.Path, c.Before, c.After)));
        if (diff.Length == 0)
        {
            return null;
        }
        job.Did(T("Reviewing its own changes"));
        try
        {
            if (diff.Length > MaxReviewChars)
            {
                throw new InvalidOperationException(T("there are too many"));
            }
            var what = request.Length > 10_000 ? request.Substring(0, 10_000) : request;
            var review = await job.Client.ReviewAsync(new ReviewRequest(diff, what, []) { Project = job.Project, Activity = "helper", Model = job.Model(Part.Review) }, ct);
            job.Spent(review.Tokens);
            return review.Findings.Where(f => f.Severity != "info").ToList();
        }
        catch (Exception ex) when (!ct.IsCancellationRequested)
        {
            job.Did(T("It could not review its changes: {0}", ex.Message));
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
    private async Task<AgentResult> CollectAsync(string root, WorkCopy copy, string summary, bool sound, int tokens, Exception? failure, Tried? tried = null)
    {
        var (changes, made, skipped) = await copy.ChangesAsync();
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
        var documents = new List<DocumentChange>();
        foreach (var document in made)
        {
            var current = Documents.Read(Workspace.ToFull(root, document.Path));
            if (Documents.Same(current, document.After))
            {
                continue; // the developer already has it
            }
            if (!Documents.Same(current, document.Before))
            {
                clashes.Add(document.Path);
            }
            documents.Add(document with { Before = current });
        }
        string[] notes = [summary, string.Join(" ", tried?.Checks().Select(c => c.Text) ?? []), .. AgentReport.NotesOf(clashes, skipped)];
        return new AgentResult(
            string.Join("\n\n", notes.Where(n => n.Length > 0)), files, wanted, sound && clashes.Count == 0, tokens, failure,
            tried is null ? null : AgentReport.Of(tried, changes, clashes, skipped, documents)) { Documents = documents };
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

    private void AddTalkingTools(Toolbox box, AgentTools tools, AgentJob job)
    {
        box.Tools["remember"] = async (args, _, _) =>
        {
            var note = args.Required("note");
            await tools.AllowAsync(new PermissionRequest("note", T("Remember this about the project, in every chat"), note));
            ProjectNotes.Add(job.Root, note);
            return "Written down.";
        };
        box.Tools["ask_helpers"] = async (args, _, _) => await AskHelpersAsync(args.Texts("questions").Take(MaxHelpers).ToList(), job);
        if (job.Autonomy == "ask")
        {
            box.Tools["ask_developer"] = async (args, _, _) =>
            {
                var options = args.Texts("options").Take(4).Select(o => new PromptOption(o, o)).ToList();
                var reply = await job.Task.PromptAsync(new Prompt("question", args.Required("question"), options));
                return $"The developer answers: {(reply.Text.Length > 0 ? reply.Text : reply.Value.Length > 0 ? reply.Value : "(nothing)")}";
            };
        }
    }

    /// <summary>Several questions about the code at once, each with its own conversation that only reads.</summary>
    private async Task<string> AskHelpersAsync(IReadOnlyList<string> questions, AgentJob job)
    {
        var ct = job.Task.Ct;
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
                var tools = ProjectTools.Create(Ide, host.Previews, job.Root, job.ToolChars / 2, [], call => job.Did($"{T("Helper {0}", mine + 1)}: {ProjectTools.Describe(call)}"));
                try
                {
                    var request = new AskRequest(questions[mine], []) { Project = job.Project, Activity = "helper", Model = job.Model(Part.Search) };
                    var (reply, tokens, _) = await ToolLoop.AskAsync(use => job.Client.AskStreamAsync(use.In(request), _ => { }, ct), tools, ct);
                    job.Spent(tokens);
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

    /// <summary>Several parts of the changes at once, each done by a helper in a copy of its own.</summary>
    private async Task<string> ShareAsync(AgentTools tools, Toolbox box, WorkCopy copy, JObject arguments, AgentJob job, int maxRounds, int maxTokens)
    {
        var parts = SharedWork.PartsOf(arguments);
        if (tools.IsPlanning)
        {
            throw new ToolException("Not yet: the developer has to approve your plan first.");
        }
        var ct = job.Task.Ct;
        try
        {
            return await SharedWork.ShareAsync(copy, parts, async (part, own) =>
            {
                var mine = MakeToolbox(job.Root, own);
                using var acting = await AgentTools.CreateAsync(own, mine, job.Permissions, new AgentToolsOptions(
                    job.Check, false, _ => { }, (_, _) => { }, Narrow: Narrower(own, job.Parts), Container: job.Container, CheckOf: changed => Check.Join(Check.PartsWith(job.Parts, changed))));
                var request = new AgentRequest(part.Task, [], null, job.Guide, Environment(job.Check, job.Autonomy, job.Container), [])
                {
                    Project = job.Project, Activity = "helper", Model = job.Model(part.Simple ? Part.Simple : Part.Work),
                };
                var done = await AgentLoop.RunAsync(new AgentWork(
                    use => job.Client.AgentStreamAsync(use.In(request), _ => { }, ct),
                    (call, limit) =>
                    {
                        job.Did($"{part.Title}: {ProjectTools.Describe(call)}");
                        return mine.RunAsync(call, limit, ct);
                    },
                    () => Task.FromResult<(ToolCall, string)?>(null), // the whole is checked, once it is together
                    HelperTools.Where(mine.Tools.ContainsKey).ToList(), job.ToolChars / 2, maxRounds, maxTokens, job.Spent, Used: job.Used), ct);
                return done.Stopped is null ? done.Text : $"{done.Text}\n(It stopped before finishing: it reached the limit of {done.Stopped}.)";
            }, ct);
        }
        finally
        {
            tools.Touched = true;
            box.Forget();
        }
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

    private static string Environment(string? check, string autonomy, Container? container) => string.Join("\n",
        container?.Text ?? "System: Windows, commands run in cmd.exe.",
        check is null ? "No tests or build were found, so there is no run_check: check your work in another way if you can." : $"run_check runs: {check}",
        $"{(container is null ? "Installed dependencies are shared with the project. " : "")}Files that Git ignores are not in the copy.",
        autonomy == "ask"
            ? "The developer is asked for permission for each change and command."
            : "Nobody is watching: decide by yourself, and say in the final answer what you assumed. Risky commands are refused.");

    /// <summary>What the developer should know about the check, whatever the model says.</summary>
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
