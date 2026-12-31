using System.Runtime.ExceptionServices;

namespace Patogramer.Core;

/// <summary>Where the runs of the agent are kept, and what it was allowed.</summary>
/// <param name="Runs">What each run was doing, to go on if it stops.</param>
/// <param name="Finished">Those that finished, to go back to one of their steps.</param>
/// <param name="Copied">The copy of the project is made: the developer's files are free again.</param>
/// <param name="Took">A whole task ended: its tokens and seconds say what the next ones may take.</param>
internal sealed record AgentRunHost(
    FileStore<SavedRun> Runs, FileStore<SavedRun> Finished, Func<string, Permissions> Permissions, Action Copied, Action<int, double> Took);

/// <summary>One task of the agent, from the copy of the project to what it leaves.</summary>
internal sealed class AgentRun(Controller host, AgentRunHost agent, IPatolinkApi client, ServerInfo info, ChatTask task, AgentStart start)
{
    private readonly ClientSettings settings = host.Settings;
    private readonly string autonomy = host.Settings.AgentPermissions;
    private readonly IReadOnlyDictionary<string, McpSettings> configured = host.Settings.McpServerList();
    private readonly Container? container = host.Settings.Container;
    private readonly DateTime began = DateTime.UtcNow;
    private readonly AgentProgress progress = new(host, task, agent.Runs, start.Run);
    private WorkCopy? copy;
    private AgentTools? tools;
    private IReadOnlyList<McpServer> servers = [];

    private string Root => start.Run.Root;

    public void Tell(string text) => progress.Tell(text);

    public async Task<AgentResult> RunAsync()
    {
        try
        {
            var made = await CopyProjectAsync();
            var steps = await PrepareAsync(made);
            return await FinishAsync(made, steps, await steps.RunAsync());
        }
        catch (Exception error)
        {
            return await LeaveAsync(error);
        }
        finally
        {
            Close();
        }
    }

    private async Task<WorkCopy> CopyProjectAsync()
    {
        if (container is not null)
        {
            await container.CheckAsync(task.Ct);
        }
        // The dependencies of Windows are of no use in Linux.
        copy = await WorkCopy.CreateAsync(Root, ProjectTools.Unsaved(host.Previews, Root), start.Proposed, task.Ct, withDependencies: container is null);
        agent.Copied();
        return copy;
    }

    /// <summary>Its tools over the copy, and what every part of the work has to know.</summary>
    private async Task<AgentSteps> PrepareAsync(WorkCopy made)
    {
        var parts = settings.CheckCommand.Length > 0 ? [new ProjectPart("", settings.CheckCommand)] : Check.FindAll(made.Folder, SolutionIn(made), windows: container is null);
        servers = await AgentServers.ConnectAsync(configured, info.McpAllowed ?? ["*"], progress.Did, task.Ct);
        var external = McpServer.NameAll(servers);
        var toolbox = new AgentToolbox(host, Root, made);
        var box = toolbox.Create();
        var job = new AgentJob(
            client, info, task, Root, await Git.ProjectNameAsync(Root), start.Run.Guide, Check.Join(parts), parts, autonomy, container, agent.Permissions(autonomy),
            info.Can("model_choice"), settings.AgentMixModels, settings.AgentModel, progress.Did, progress.Spent, () => progress.Tokens);
        var helpers = new AgentHelpers(host, job);
        var acting = tools = await AgentTools.CreateAsync(made, box, job.Permissions, ToolOptions(made, job));
        toolbox.AddIdeTools(box, acting);
        helpers.AddTools(box, acting);
        if (settings.AgentHelpers)
        {
            box.Tools["share_work"] = async (args, _, _) => await helpers.ShareAsync(acting, box, made, args, settings.AgentMaxRounds, settings.AgentMaxTokens);
        }
        AgentServers.AddTools(box, acting, external);
        return new AgentSteps(job, start, settings, progress, helpers, made, box, acting, external);
    }

    private AgentToolsOptions ToolOptions(WorkCopy made, AgentJob job)
    {
        async Task<PlanReply> ApproveAsync(IReadOnlyList<string> steps, string? notes)
        {
            var reply = await AgentPrompts.ApprovePlanAsync(task, steps, notes);
            progress.State = progress.State with { Approved = reply.Approved };
            return reply;
        }
        var asksPlan = settings.AgentPlan && autonomy == "ask" && !start.Run.Approved && info.Can("agent_plan");
        return new AgentToolsOptions(
            job.Check, start.Proposed.Count > 0, progress.SetPlan, progress.ShowOutput, asksPlan ? ApproveAsync : null, Proves: settings.AgentTestFirst,
            Narrow: AgentChecks.Narrower(made, job.Parts, settings.AgentRelatedTests), Container: job.Container, CheckOf: AgentChecks.Of(job.Parts),
            Only: AgentChecks.OnlyTests(made, job.Parts), Screenshots: info.Can("screenshots"));
    }

    /// <summary>The open solution, in the copy.</summary>
    private string? SolutionIn(WorkCopy made) =>
        host.Ide.Solution is { } solution && Workspace.IsInside(Root, solution) && !Workspace.SamePath(Root, solution)
            ? Path.Combine(made.Folder, Workspace.ToRelative(Root, solution).Replace('/', '\\'))
            : null;

    private async Task<AgentResult> FinishAsync(WorkCopy made, AgentSteps steps, AgentFinished done)
    {
        var whole = done.Stopped is null;
        var result = await AgentChanges.CollectAsync(host.Previews, Root, made, "", whole && await steps.IsSoundAsync(), progress.Tokens, null, steps.Tried());
        if (whole)
        {
            progress.Finish(agent.Finished);
        }
        progress.End(AgentPrompts.EndText(done), result.Report);
        if (whole && start.Run.Steps.Count == 0 && progress.Tokens > 0) // one that went on did only a part here
        {
            agent.Took(progress.Tokens, (DateTime.UtcNow - began).TotalSeconds);
        }
        return result;
    }

    /// <summary>It could not finish. What it had done is not lost: the developer decides.</summary>
    private async Task<AgentResult> LeaveAsync(Exception error)
    {
        progress.End(progress.Text);
        var failure = task.Ct.IsCancellationRequested ? new OperationCanceledException(task.Ct) : error;
        if (copy is not null)
        {
            try
            {
                var left = await AgentChanges.CollectAsync(host.Previews, Root, copy, T("Not finished: this is what was done so far."), false, progress.Tokens, failure);
                if (left.Changes.Count > 0 || left.Documents.Count > 0)
                {
                    return left;
                }
            }
            catch (Exception)
            {
                // nothing can be saved: the failure itself is told
            }
        }
        ExceptionDispatchInfo.Capture(failure).Throw();
        throw failure; // never reached
    }

    private void Close()
    {
        tools?.Dispose();
        foreach (var server in servers)
        {
            server.Dispose();
        }
        copy?.Dispose();
        task.Say(host.IsDemo ? "" : T("{0} tokens.", progress.Tokens));
    }
}
