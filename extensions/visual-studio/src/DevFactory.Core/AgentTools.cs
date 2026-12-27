using Newtonsoft.Json.Linq;

namespace DevFactory.Core;

/// <summary>
/// The tools that act, for the agent mode: they change files of its copy of the project and run commands there. The
/// server only passes on what the model asks for (ACTING in server/src/devfactory/tools.py describes them to it).
/// </summary>
public sealed class AgentTools
{
    private const int DefaultMinutes = 5;
    private const int MaxMinutes = 15;
    private const int MaxDetail = 20_000;
    private readonly WorkCopy copy;
    private readonly Toolbox box;
    private readonly Permissions permissions;
    private readonly string? checkCommand;
    private readonly Action<IReadOnlyList<PlanStep>> onPlan;
    private readonly string start;
    private string? checkedState;

    private AgentTools(WorkCopy copy, Toolbox box, Permissions permissions, string? checkCommand, Action<IReadOnlyList<PlanStep>> onPlan, string start)
    {
        this.copy = copy;
        this.box = box;
        this.permissions = permissions;
        this.checkCommand = checkCommand;
        this.onPlan = onPlan;
        this.start = start;
        box.Tools["edit_file"] = async (args, _, _) => await EditAsync(args);
        box.Tools["write_file"] = async (args, _, _) => await WriteAsync(args);
        box.Tools["delete_file"] = async (args, _, _) => await DeleteAsync(args);
        box.Tools["run_command"] = async (args, limit, ct) => await CommandAsync(args, limit, ct);
        box.Tools["update_plan"] = (args, _, _) => Task.FromResult<ToolResult>(Plan(args));
        if (checkCommand is not null)
        {
            box.Tools["run_check"] = async (_, limit, ct) => await CheckAsync(limit, ct);
        }
    }

    /// <summary>The last time the project's check ran.</summary>
    public CheckResult? Checked { get; private set; }

    /// <summary>The developer does not want the check to run.</summary>
    public bool CheckRefused { get; private set; }

    public static async Task<AgentTools> CreateAsync(WorkCopy copy, Toolbox box, Permissions permissions, string? checkCommand, Action<IReadOnlyList<PlanStep>> onPlan) =>
        new(copy, box, permissions, checkCommand, onPlan, await copy.StateAsync());

    /// <summary>Something changed and the check has not run since: it is time to try it.</summary>
    public async Task<bool> NeedsCheckAsync()
    {
        if (checkCommand is null || CheckRefused)
        {
            return false;
        }
        var now = await copy.StateAsync();
        return now != start && now != checkedState;
    }

    public async Task AllowAsync(PermissionRequest request)
    {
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

    private async Task<string> CheckAsync(int limit, CancellationToken ct)
    {
        try
        {
            await AllowAsync(new PermissionRequest("command", T("Run the project's check"), checkCommand!, checkCommand!, Chosen: true));
        }
        catch (ToolException)
        {
            CheckRefused = true;
            throw;
        }
        var result = await ExecuteAsync(checkCommand!, MaxMinutes, ct);
        checkedState = await copy.StateAsync();
        Checked = result;
        return Describe(result, limit);
    }

    private async Task<CheckResult> ExecuteAsync(string command, int minutes, CancellationToken ct)
    {
        try
        {
            return await Check.RunAsync(command, copy.Folder, ct, TimeSpan.FromMinutes(minutes), copy.Environment, Permissions.IsCredential);
        }
        finally
        {
            box.Forget();
        }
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
        onPlan(steps);
        return "Shown.";
    }

    /// <summary>The end of the output: that is where the errors usually are.</summary>
    private static string Describe(CheckResult result, int limit)
    {
        var head = result.ExitCode == 0 ? "It worked (exit code 0)." : $"It failed (exit code {result.ExitCode}).";
        var room = Math.Max(0, limit - head.Length - 40);
        var output = result.Output.Length > room ? "…" + result.Output.Substring(result.Output.Length - room) : result.Output;
        return $"{head}\n{(output.Length > 0 ? output : "(no output)")}";
    }
}
