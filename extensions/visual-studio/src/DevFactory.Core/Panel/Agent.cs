using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace DevFactory.Core;

/// <summary>What the agent leaves: the changes for the developer to decide, and how sure they can be of them.</summary>
/// <param name="Files">The files as the developer has them now; <paramref name="Changes"/>, as the agent leaves them.</param>
/// <param name="Sound">The check passes, or the project has none.</param>
/// <param name="Failure">It stopped half way: there may be changes all the same.</param>
public sealed record AgentResult(string Summary, IReadOnlyList<SourceFile> Files, IReadOnlyList<WantedFile> Changes, bool Sound, int Tokens, Exception? Failure);

/// <summary>
/// The agent mode inside Visual Studio: it gives the model a copy of the project and the tools to work in it, asks the
/// developer for permission, and returns what changed. The controller shows it as any other proposal.
/// </summary>
public sealed class Agent(Controller host)
{
    private const int MaxHelpers = 4;
    private const int HelpersAtOnce = 2;
    private const int MaxActivity = 200;
    private const int DefaultToolChars = 60_000;

    private IIde Ide => host.Ide;

    private static string AllowedKey(string root) => $"agentAllowed|{Workspace.HexHash(root.ToLowerInvariant()).Substring(0, 16)}";

    /// <summary>Forgets what was allowed for good in a project.</summary>
    public void ForgetPermissions(string root) => host.Memory.Set(AllowedKey(root), null);

    /// <param name="proposed">Changes of this chat still to be decided: the agent goes on from them.</param>
    public async Task<AgentResult> RunAsync(
        IDevFactoryApi client, ServerInfo? info, string task, ReadContext context, string? guide, IReadOnlyList<WantedFile> proposed, CancellationToken ct)
    {
        var root = context.Root;
        var settings = host.Settings;
        var autonomy = settings.AgentPermissions;
        var configured = settings.McpServerList();
        var history = host.History;
        var entry = host.Reply(new Entry { Role = "assistant", Kind = "agent", Text = "", Streaming = true, Looked = [T("Copying the project…")], Plan = [] });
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
            history.Persist();
        }
        WorkCopy? copy = null;
        IReadOnlyList<McpServer> servers = [];
        try
        {
            copy = await WorkCopy.CreateAsync(root, ProjectTools.Unsaved(Ide, root), proposed, ct);
            var check = settings.CheckCommand.Length > 0 ? settings.CheckCommand : Check.Detect(copy.Folder, InCopy(copy, root));
            servers = await ConnectAsync(configured, info?.McpAllowed ?? ["*"], Did, ct);
            var external = McpServer.NameAll(servers);
            var box = MakeToolbox(root, copy);
            var tools = await AgentTools.CreateAsync(copy, box, MakePermissions(root, autonomy, ct), check, plan =>
            {
                entry.Plan = plan;
                host.Notify();
            });
            AddIdeTools(box, tools, copy, root);
            AddTalkingTools(box, tools, client, info, root, autonomy, Did);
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
                if (call.Name != "update_plan")
                {
                    Did(external.TryGetValue(call.Name, out var used) ? T("Used {0}", $"{used.Server.Name} · {used.Tool}") : ProjectTools.Describe(call));
                }
                return box.RunAsync(call, limit, ct);
            }
            var request = new AgentRequest(task, context.Files, context.Selection, guide, Environment(check, autonomy), external.Values.Select(e => e.Described).ToList());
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
                own, info?.ToolChars ?? DefaultToolChars, settings.AgentMaxRounds, settings.AgentMaxTokens,
                tokens => host.Say(host.IsDemo ? "" : T("{0} tokens.", tokens))), ct);
            var sound = done.Stopped is null && (check is null || (tools.Checked?.ExitCode == 0 && !await tools.NeedsCheckAsync()));
            var result = await CollectAsync(root, copy, CheckText(check, tools), sound, done.Tokens, null);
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
                    left = await CollectAsync(root, copy, T("Not finished: this is what was done so far."), false, 0, failure);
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
        }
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
        foreach (var (path, before, after) in changes)
        {
            var current = await Ide.ReadAsync(Workspace.ToFull(root, path));
            if (current is not null)
            {
                files.Add(new SourceFile(path, current));
            }
            var content = after;
            if ((current is null ? null : Workspace.Normalize(current).TrimStart('\uFEFF')) != before)
            {
                var merged = current is not null && before is not null && after is not null ? await WorkCopy.MergeAsync(current, before, after) : null;
                content = merged ?? after;
                if (merged is null)
                {
                    clashes.Add(path);
                }
            }
            wanted.Add(new WantedFile(path, content));
        }
        string[] notes =
        [
            summary,
            clashes.Count > 0 ? T("You changed these files meanwhile, in the same lines: check that nothing of yours is lost: {0}.", string.Join(", ", clashes)) : "",
            skipped.Count > 0 ? T("Not included, because they are not text or may hold secrets: {0}.", string.Join(", ", skipped.Take(10))) : "",
        ];
        return new AgentResult(string.Join("\n\n", notes.Where(n => n.Length > 0)), files, wanted, sound && clashes.Count == 0, tokens, failure);
    }

    private Permissions MakePermissions(string root, string autonomy, CancellationToken ct)
    {
        List<string> Allowed() => host.Memory.Get<List<string>>(AllowedKey(root)) ?? [];
        return new Permissions(autonomy, async (request, always, risk) =>
        {
            var reply = await host.PromptAsync(PermissionPrompt(request, always, risk is not null), ct);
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
        var project = ProjectTools.Create(Ide, root, DefaultToolChars, [], _ => { });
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

    private void AddTalkingTools(Toolbox box, AgentTools tools, IDevFactoryApi client, ServerInfo? info, string root, string autonomy, Action<string> did)
    {
        box.Tools["remember"] = async (args, _, _) =>
        {
            var note = args.Required("note");
            await tools.AllowAsync(new PermissionRequest("note", T("Remember this about the project, in every chat"), note));
            ProjectNotes.Add(root, note);
            return "Written down.";
        };
        box.Tools["ask_helpers"] = async (args, _, ct) => await AskHelpersAsync(client, info, root, args.Texts("questions").Take(MaxHelpers).ToList(), did, ct);
        if (autonomy == "ask")
        {
            box.Tools["ask_developer"] = async (args, _, ct) =>
            {
                var options = args.Texts("options").Take(4).Select(o => new PromptOption(o, o)).ToList();
                var reply = await host.PromptAsync(new Prompt("question", args.Required("question"), options), ct);
                return $"The developer answers: {(reply.Text.Length > 0 ? reply.Text : reply.Value.Length > 0 ? reply.Value : "(nothing)")}";
            };
        }
    }

    /// <summary>Several questions about the code at once, each with its own conversation that only reads.</summary>
    private async Task<string> AskHelpersAsync(IDevFactoryApi client, ServerInfo? info, string root, IReadOnlyList<string> questions, Action<string> did, CancellationToken ct)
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
                var tools = ProjectTools.Create(Ide, root, (info?.ToolChars ?? DefaultToolChars) / 2, [], call => did($"{T("Helper {0}", mine + 1)}: {ProjectTools.Describe(call)}"));
                try
                {
                    answers[i] = (await ToolLoop.AskAsync(use => client.AskStreamAsync(use.In(new AskRequest(questions[mine], [])), _ => { }, ct), tools, ct)).Reply.Answer;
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
        var lasting = request.Kind == "edit" ? T("Allow all changes in this task") : T("Always in this project");
        return new Prompt(
            "permission", request.Title,
            [new PromptOption("once", T("Allow")), .. always ? new[] { new PromptOption("always", lasting) } : [], new PromptOption("no", T("No"))],
            request.Reason, request.Detail, request.Kind == "edit",
            request.Kind == "external" ? T("This tool belongs to another program: it gets what is shown here, and may act outside this project.")
                : risky ? T("Look at it twice: it could affect things outside this project.") : null);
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
