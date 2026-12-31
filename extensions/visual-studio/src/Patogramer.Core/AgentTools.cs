using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace Patogramer.Core;

/// <summary>What the developer says about a plan: yes, maybe with changes, or what they want instead.</summary>
public sealed record PlanReply(bool Approved, IReadOnlyList<string> Steps, string Comment = "");

/// <param name="Check">The command that checks the project, if there is one.</param>
/// <param name="Changed">The copy already has changes that were never checked.</param>
/// <param name="OnOutput">The output of the command that is running; null when it ends.</param>
/// <param name="ApprovePlan">Shows the plan (its steps and some notes) and waits, when nothing may be done before the developer approves it.</param>
/// <param name="Web">How to read web pages, in the tests.</param>
/// <param name="Proves">A bug is fixed with a test that shows it.</param>
/// <param name="Container">Where its commands run. Null: in this computer, as the developer.</param>
/// <param name="Only">The command that runs only some tests: those of these files, those with this name, or both. Null: it is not known how.</param>
/// <param name="Screenshots">The model sees images: a page it looks at goes with its screenshot.</param>
/// <param name="CheckOf">The check of the projects that these files belong to, if there are several. Null: <paramref name="Check"/>.</param>
/// <param name="Narrow">The same, only with the tests of these files. Null: it has to be the whole one.</param>
public sealed record AgentToolsOptions(
    string? Check, bool Changed, Action<IReadOnlyList<PlanStep>> OnPlan, Action<string, string?> OnOutput, Func<IReadOnlyList<string>, string?, Task<PlanReply>>? ApprovePlan = null,
    HttpMessageHandler? Web = null, bool Proves = false, Func<IReadOnlyList<string>, Task<string?>>? Narrow = null, Container? Container = null,
    Func<IReadOnlyList<string>, string?>? CheckOf = null, Func<IReadOnlyList<string>, string, string?>? Only = null, bool Screenshots = false);

/// <summary>A test that shows a bug: it fails with the project as it was, and passes with the changes.</summary>
/// <param name="State">The copy it was tried on.</param>
public sealed record Proof(IReadOnlyList<string> Tests, string Command, string State, bool Proven);

/// <summary>
/// The tools that act, for the agent mode: they change files of its copy of the project and run commands there. The
/// server only passes on what the model asks for (ACTING in server/src/patolink/tools/catalog.py describes them to it).
/// </summary>
public sealed class AgentTools : IDisposable
{
    private const int DefaultMinutes = 5;
    private const int MaxMinutes = 15;
    private const int MaxDetail = 20_000;
    private readonly WorkCopy copy;
    private readonly Toolbox box;
    private readonly Permissions permissions;
    private readonly AgentToolsOptions options;
    private readonly string start;
    private readonly Apps apps;
    private bool planPending;
    private string? checkedState;

    /// <summary>The state of the copy where the related tests passed, but not all of them were tried.</summary>
    private string? relatedPassed;

    private AgentTools(WorkCopy copy, Toolbox box, Permissions permissions, AgentToolsOptions options, string start)
    {
        this.copy = copy;
        this.box = box;
        this.permissions = permissions;
        this.options = options;
        this.start = start;
        apps = new Apps(launch: options.Container is { } container ? container.Start : null);
        planPending = options.ApprovePlan is not null;
        box.Tools["edit_file"] = async (args, _, _) => await EditAsync(args);
        box.Tools["write_file"] = async (args, _, _) => await WriteAsync(args);
        box.Tools["delete_file"] = async (args, _, _) => await DeleteAsync(args);
        box.Tools["run_command"] = async (args, limit, ct) => await CommandAsync(args, limit, ct);
        box.Tools["read_page"] = async (args, limit, ct) => await PageAsync(args, limit, ct);
        box.Tools["start_app"] = async (args, _, ct) => await StartAppAsync(args, ct);
        box.Tools["call_app"] = async (args, limit, ct) => await CallAppAsync(args, limit, ct);
        box.Tools["look_at_page"] = LookAsync;
        box.Tools["app_output"] = async (args, _, _) => await apps.OutputAsync(args.Text("id"));
        box.Tools["stop_app"] = async (args, _, _) => await apps.StopAsync(args.Text("id"));
        box.Tools["update_plan"] = (args, _, _) => Task.FromResult<ToolResult>(Plan(args));
        if (options.ApprovePlan is not null)
        {
            box.Tools["propose_plan"] = async (args, _, _) => await ProposeAsync(args);
        }
        if (options.Proves)
        {
            box.Tools["prove_fix"] = async (args, limit, ct) => await ProveAsync(args, limit, ct);
        }
        if (options.Check is not null)
        {
            box.Tools["run_check"] = async (_, limit, ct) => await CheckAsync(limit, ct);
            if (options.Only is not null)
            {
                box.Tools["run_tests"] = async (args, limit, ct) => await TestsAsync(args, limit, ct);
            }
        }
    }

    /// <summary>The last time the project's check ran.</summary>
    public CheckResult? Checked { get; private set; }

    /// <summary>The last test of a fix.</summary>
    public Proof? Proof { get; private set; }

    /// <summary>Nothing may be changed yet: the developer has not approved a plan.</summary>
    public bool IsPlanning => planPending;

    /// <summary>The developer does not want the check to run.</summary>
    public bool CheckRefused { get; private set; }

    /// <summary>It says it has finished: the whole check counts now.</summary>
    public bool Finishing { get; set; }

    /// <summary>Something ran or changed since this was last set to false.</summary>
    public bool Touched { get; set; }

    public static async Task<AgentTools> CreateAsync(WorkCopy copy, Toolbox box, Permissions permissions, AgentToolsOptions options) =>
        new(copy, box, permissions, options, options.Changed ? "" : await copy.StateAsync());

    /// <summary>Something changed and the check has not run since: it is time to try it.</summary>
    public async Task<bool> NeedsCheckAsync()
    {
        if (options.Check is null || CheckRefused)
        {
            return false;
        }
        var now = await copy.StateAsync();
        return now != start && now != checkedState;
    }

    /// <summary>The fix was shown to work, but something has changed since.</summary>
    public async Task<bool> NeedsProofAsync() => Proof is not null && Proof.State != await copy.StateAsync();

    /// <summary>What it started is stopped.</summary>
    public void Dispose() => apps.Dispose();

    public async Task AllowAsync(PermissionRequest request)
    {
        if (planPending && request is { Chosen: false, Kind: not ("note" or "page") })
        {
            throw new ToolException("Not yet: show your plan with propose_plan first. The developer has to approve it.");
        }
        if (await permissions.RefusalAsync(request) is { } refusal)
        {
            throw new ToolException(refusal);
        }
    }

    /// <summary>Changes a file of the copy, if the developer lets it. <paramref name="after"/> null deletes it.</summary>
    public async Task<string> ChangeAsync(string relative, string? before, string? after)
    {
        var title = before is null ? T("Create {0}", relative) : after is null ? T("Delete {0}", relative) : T("Change {0}", relative);
        var diff = LineDiff.Unified(relative, before, after);
        await AllowAsync(new PermissionRequest("edit", title, diff.Length > MaxDetail ? diff.Substring(0, MaxDetail) : diff, relative));
        if (after is null)
        {
            copy.Remove(relative);
        }
        else
        {
            copy.Write(relative, after);
        }
        Touched = true;
        box.Forget();
        return after is null ? $"Deleted {relative}." : $"Written {relative}.";
    }

    /// <summary>The path as the copy has it. Secrets and the project guide are out of reach, new files included.</summary>
    private string Target(JObject arguments)
    {
        var relative = Arguments.CleanPath(arguments.Required("path"));
        if (Repository.IsSecret(relative))
        {
            throw new ToolException($"{relative} cannot be changed: it may hold secrets.");
        }
        copy.Full(relative);
        return relative;
    }

    private async Task<(string Relative, string Before)> ExistingAsync(JObject arguments)
    {
        var relative = await box.ResolveAsync(Target(arguments));
        return (relative, copy.Read(relative) ?? "");
    }

    private static string? Raw(JObject arguments, string name) => arguments[name] is { Type: JTokenType.String } value ? (string)value! : null;

    private async Task<string> EditAsync(JObject arguments)
    {
        var (relative, before) = await ExistingAsync(arguments);
        var text = Workspace.Normalize(before);
        var wanted = Workspace.Normalize(Raw(arguments, "old_text") ?? "");
        if (wanted.Length == 0 || Raw(arguments, "new_text") is not { } replacement)
        {
            throw new ToolException("\"old_text\" and \"new_text\" are needed.");
        }
        var at = text.IndexOf(wanted, StringComparison.Ordinal);
        if (at < 0)
        {
            throw new ToolException($"old_text is not in {relative}. Read the file again and copy it exactly.");
        }
        if (text.IndexOf(wanted, at + 1, StringComparison.Ordinal) >= 0)
        {
            throw new ToolException($"old_text appears more than once in {relative}: include more lines around it.");
        }
        var after = text.Substring(0, at) + Workspace.Normalize(replacement) + text.Substring(at + wanted.Length);
        return after == text ? "Nothing changes." : await ChangeAsync(relative, before, Workspace.MatchLineEndings(after, before));
    }

    private async Task<string> WriteAsync(JObject arguments)
    {
        var content = Raw(arguments, "content") ?? throw new ToolException("\"content\" is missing.");
        var relative = Target(arguments);
        if (Documents.Is(relative))
        {
            throw new ToolException($"{relative} is not a text file: make it with a program, with run_command.");
        }
        relative = (await box.PathsAsync()).TryGetValue(relative, out var known) ? known : relative;
        var before = copy.Read(relative);
        return before is not null && Workspace.Normalize(before) == Workspace.Normalize(content) ? "Nothing changes." : await ChangeAsync(relative, before, content);
    }

    private async Task<string> DeleteAsync(JObject arguments)
    {
        var (relative, before) = await ExistingAsync(arguments);
        return await ChangeAsync(relative, before, null);
    }

    private async Task<string> CommandAsync(JObject arguments, int limit, CancellationToken ct)
    {
        var command = arguments.Required("command");
        await AllowAsync(new PermissionRequest("command", T("Run a command"), command, command, arguments.Text("reason")));
        return Describe(await ExecuteAsync(command, Math.Min(arguments.Number("minutes") ?? DefaultMinutes, MaxMinutes), ct), limit);
    }

    /// <summary>Runs the related tests while it works, and all of them when it finishes or if it asks again.</summary>
    private async Task<string> CheckAsync(int limit, CancellationToken ct)
    {
        var changed = (await copy.ChangesAsync()).Changes.Select(c => c.Path).ToList();
        var related = Finishing || options.Narrow is null || await copy.StateAsync() == relatedPassed
            ? null : await options.Narrow(changed);
        var command = related ?? options.CheckOf?.Invoke(changed) ?? options.Check!;
        try
        {
            await AllowAsync(new PermissionRequest("command", T("Run the project's check"), command, options.Check!, Chosen: true));
        }
        catch (ToolException)
        {
            CheckRefused = true;
            throw;
        }
        var result = await ExecuteAsync(command, MaxMinutes, ct);
        if (related is not null)
        {
            var passed = result.ExitCode == 0;
            relatedPassed = passed ? await copy.StateAsync() : null;
            var note = $"Only the tests of what you changed ran{(passed ? ". All of them run by themselves when you finish: you do not need to ask for it" : "")}. ({related})";
            return $"{note}\n{Describe(result, limit - note.Length)}";
        }
        checkedState = await copy.StateAsync();
        Checked = result;
        return Describe(result, limit);
    }

    /// <summary>Only some tests, chosen by the model. They say nothing about the whole: that is for the check.</summary>
    private async Task<string> TestsAsync(JObject arguments, int limit, CancellationToken ct)
    {
        var files = new List<string>();
        foreach (var file in arguments.Texts("files"))
        {
            files.Add(await box.ResolveAsync(file));
        }
        var name = arguments.Text("name") ?? "";
        if (files.Count == 0 && name.Length == 0)
        {
            throw new ToolException("\"files\" or \"name\" is needed. To run them all, use run_check.");
        }
        var command = options.Only!(files, name) ?? throw new ToolException($"it is not known how to run only those tests with \"{options.Check}\": use run_check, or run_command.");
        // It is the developer's own check, with less to run: the same permission.
        await AllowAsync(new PermissionRequest("command", T("Run some of the project's tests"), command, options.Check!, Chosen: true));
        return $"{command}\n{Describe(await ExecuteAsync(command, MaxMinutes, ct), limit - command.Length - 1)}";
    }

    private Task<ToolResult> LookAsync(JObject arguments, int limit, CancellationToken ct)
    {
        var (url, _) = apps.Reach(arguments.Required("url"));
        var phone = arguments["phone"] is { Type: JTokenType.Boolean } value && (bool)value;
        return Browser.LookAsync(new Look(url.AbsoluteUri, phone, options.Screenshots, apps.IsMine), limit, ct);
    }

    private async Task<string> StartAppAsync(JObject arguments, CancellationToken ct)
    {
        var command = arguments.Required("command");
        if (options.Container is { Network: false } && arguments.Number("port") is not null)
        {
            throw new ToolException("commands run in a container without network, so an application cannot be called from outside. Start it and call it in the same command, with run_command.");
        }
        await AllowAsync(new PermissionRequest("command", T("Start the application, to try it"), command, command, arguments.Text("reason")));
        Touched = true;
        return await apps.StartAsync(command, arguments.Number("port"), copy.Folder, copy.Environment, ct);
    }

    private Task<string> CallAppAsync(JObject arguments, int limit, CancellationToken ct)
    {
        var headers = (arguments["headers"] as JObject ?? []).Properties().ToDictionary(p => p.Name, p => p.Value.ToString());
        var body = arguments["body"] is { Type: not JTokenType.Null } value ? value.Type == JTokenType.String ? (string)value! : value.ToString(Formatting.None) : null;
        return apps.CallAsync(new AppCall(arguments.Required("url"), (arguments.Text("method") ?? "GET").ToUpperInvariant(), headers, body), limit, ct);
    }

    private async Task<string> ProveAsync(JObject arguments, int limit, CancellationToken ct)
    {
        var command = arguments.Required("command");
        var tests = new List<string>();
        foreach (var name in arguments.Texts("tests"))
        {
            tests.Add(await box.ResolveAsync(name));
        }
        if (tests.Count == 0)
        {
            throw new ToolException("\"tests\" is missing.");
        }
        await AllowAsync(new PermissionRequest("command", T("Run the test of the fix, without it and with it"), command, command, string.Join(", ", tests)));
        return await TryProofAsync(tests, command, limit, ct);
    }

    /// <summary>Runs again a proof that the developer allowed, on what the copy has now.</summary>
    public Task<string> ProveAgainAsync(int limit, CancellationToken ct) => TryProofAsync(Proof!.Tests, Proof.Command, limit, ct);

    private async Task<string> TryProofAsync(IReadOnlyList<string> tests, string command, int limit, CancellationToken ct)
    {
        CheckResult without;
        using (var before = await copy.AsItWasAsync(tests, ct))
        {
            without = await ExecuteAsync(command, MaxMinutes, ct, before);
        }
        var with = await ExecuteAsync(command, MaxMinutes, ct);
        var proven = without.ExitCode != 0 && with.ExitCode == 0;
        Proof = new Proof(tests, command, await copy.StateAsync(), proven);
        var room = (limit - 300) / 2;
        return string.Join("\n\n",
            without.ExitCode == 0 ? "NOT PROVEN: the test also passes without your fix, so it does not show the bug."
                : proven ? "The test fails without your fix and passes with it. See below that it fails because of the bug, and not for another reason."
                : "NOT PROVEN: the test still fails with your changes.",
            $"--- Without your changes ---\n{Describe(without, room)}",
            $"--- With your changes ---\n{Describe(with, room)}");
    }

    /// <param name="other">Another copy to run it in, instead of the agent's.</param>
    private async Task<CheckResult> ExecuteAsync(string command, int minutes, CancellationToken ct, WorkCopy? other = null)
    {
        var where = other ?? copy;
        try
        {
            options.OnOutput(command, "");
            return await Check.RunAsync(
                command, where.Folder, ct, TimeSpan.FromMinutes(minutes), where.Environment, Permissions.IsCredential, output => options.OnOutput(command, output),
                options.Container is { } container ? container.Start : null);
        }
        finally
        {
            Touched = true;
            options.OnOutput(command, null);
            box.Forget();
        }
    }

    private async Task<string> PageAsync(JObject arguments, int limit, CancellationToken ct)
    {
        var url = WebPage.Address(arguments.Required("url"));
        await AllowAsync(new PermissionRequest(
            "page", T("Read a web page of {0}", url.Authority), url.AbsoluteUri, url.Authority, arguments.Text("reason"),
            Risk: WebPage.IsInside(url) ? "it is inside the developer's computer or network" : null));
        return await WebPage.ReadAsync(url, Math.Max(1, arguments.Number("part") ?? 1), limit, ct, options.Web);
    }

    private async Task<string> ProposeAsync(JObject arguments)
    {
        var steps = arguments.Texts("steps").Select(s => s.Trim()).Where(s => s.Length > 0).Take(20).ToList();
        if (steps.Count == 0)
        {
            throw new ToolException("\"steps\" is missing.");
        }
        var reply = await options.ApprovePlan!(steps, arguments.Text("notes"));
        planPending = !reply.Approved;
        if (!reply.Approved)
        {
            return $"The developer wants another plan.{(reply.Comment.Length > 0 ? $" They say: {reply.Comment}" : "")} Show the new one with propose_plan.";
        }
        options.OnPlan(reply.Steps.Select(text => new PlanStep(text, "pending")).ToList());
        var approved = reply.Steps.SequenceEqual(steps) ? "The developer approves the plan." : "The developer approves the plan with changes. Follow it like this:";
        return $"{approved}\n{string.Join("\n", reply.Steps.Select((step, i) => $"{i + 1}. {step}"))}";
    }

    private string Plan(JObject arguments)
    {
        var steps = (arguments["steps"] as JArray ?? []).OfType<JObject>().Where(s => s.Text("text") is not null).Take(20).Select(s =>
        {
            var text = s.Text("text")!;
            return new PlanStep(text.Length > 200 ? text.Substring(0, 200) : text, s.Text("status") is "doing" or "done" ? s.Text("status")! : "pending");
        }).ToList();
        if (steps.Count == 0)
        {
            throw new ToolException("\"steps\" is missing.");
        }
        options.OnPlan(steps);
        return "Shown.";
    }

    /// <summary>The end of the output: that is where the errors usually are.</summary>
    private static string Describe(CheckResult result, int limit)
    {
        var failures = result.ExitCode == 0 ? [] : RelatedTests.Failures(result.Output);
        var list = failures.Count > 0 ? $"\nTests that fail:\n{string.Join("\n", failures.Select(name => $"- {name}"))}\nOutput:" : "";
        var head = result.ExitCode == 0 ? "It worked (exit code 0)." : $"It failed (exit code {result.ExitCode}).{list.Substring(0, Math.Min(list.Length, Math.Max(0, limit / 2)))}";
        var room = Math.Max(0, limit - head.Length - 40);
        var output = result.Output.Length > room ? "…" + result.Output.Substring(result.Output.Length - room) : result.Output;
        return $"{head}\n{(output.Length > 0 ? output : "(no output)")}";
    }
}
