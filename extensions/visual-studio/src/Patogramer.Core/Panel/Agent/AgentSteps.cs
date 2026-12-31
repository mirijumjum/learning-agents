using Newtonsoft.Json.Linq;

namespace Patogramer.Core;

/// <summary>The work of the agent once it has its copy and its tools: what happens at each step, and before it is over.</summary>
internal sealed class AgentSteps(
    AgentJob job, AgentStart start, ClientSettings settings, AgentProgress progress, AgentHelpers helpers, WorkCopy copy, Toolbox box, AgentTools tools,
    IReadOnlyDictionary<string, McpTool> external)
{
    private const int CheckChars = 12_000;

    /// <summary>How many things its review found: null if there was none, -1 if it failed.</summary>
    private int? reviewed;

    private CancellationToken Ct => job.Task.Ct;

    public Task<AgentFinished> RunAsync()
    {
        var state = progress.State;
        var request = new AgentRequest(
            state.Question, start.Files, state.Selection, state.Guide, AgentPrompts.Environment(job.Check, job.Autonomy, job.Container), external.Values.Select(e => e.Described).ToList()) { Project = job.Project };
        return AgentLoop.RunAsync(new AgentWork(
            use =>
            {
                progress.Write("");
                return job.Client.AgentStreamAsync(
                    use.In(request with { Model = job.Model(tools.IsPlanning ? Part.Plan : Part.Work) }), piece => progress.Write(progress.Text + piece), Ct);
            },
            CallAsync, async () => await CheckAsync() ?? await ProveAsync(), box.Tools.Keys.Where(name => !external.ContainsKey(name)).ToList(), job.ToolChars,
            settings.AgentMaxRounds, settings.AgentMaxTokens, progress.Spent, state.Steps, SaveStepAsync, ReviewAsync,
            state.Memory, progress.News, job.Info.Can("agent_summary") ? SummarizeAsync : null, job.Used), Ct);
    }

    /// <summary>Whether what it leaves works, as far as its check and its proof can say.</summary>
    public async Task<bool> IsSoundAsync() => tools.Checked?.ExitCode == 0 && !await tools.NeedsCheckAsync() && tools.Proof?.Proven != false;

    /// <summary>What it did to know that its changes are right.</summary>
    public Tried Tried() => new(
        new CheckTried(tools.Checked?.Command ?? job.Check, tools.Checked?.ExitCode, tools.CheckRefused), tools.Proof is { } proof ? (proof.Command, proof.Proven) : null, reviewed);

    private Task<ToolResult> CallAsync(ToolCall call, int limit)
    {
        if (call.Name is not ("update_plan" or "propose_plan"))
        {
            progress.Did(external.TryGetValue(call.Name, out var used) ? T("Used {0}", $"{used.Server.Name} · {used.Tool}") : ProjectTools.Describe(call));
        }
        return box.RunAsync(call, limit, Ct);
    }

    /// <summary>Runs the check if something changed since the last one. Null: it passes, or the developer does not want it to run.</summary>
    private async Task<(ToolCall, string)?> CheckAsync()
    {
        if (!await tools.NeedsCheckAsync())
        {
            return null;
        }
        var call = new ToolCall($"check-{progress.Count}", "run_check", []);
        tools.Finishing = true;
        var found = await CallAsync(call, CheckChars);
        tools.Finishing = false;
        return tools.Checked?.ExitCode == 0 || tools.CheckRefused ? null : (call, found.Text);
    }

    /// <summary>Tries again the test of a fix if something changed since. Null: it still proves it.</summary>
    private async Task<(ToolCall, string)?> ProveAsync()
    {
        if (!await tools.NeedsProofAsync())
        {
            return null;
        }
        progress.Did(T("Trying again the test of the fix"));
        var found = await tools.ProveAgainAsync(CheckChars, Ct);
        var (tests, command, _, proven) = tools.Proof!;
        return proven ? null : (new ToolCall($"proof-{progress.Count}", "prove_fix", new JObject { ["tests"] = new JArray(tests), ["command"] = command }), found);
    }

    /// <summary>Looks once at its own changes. Null: there is nothing to correct.</summary>
    private async Task<(ToolCall, string)?> ReviewAsync()
    {
        if (!settings.AgentReview || progress.State.Reviewed)
        {
            return null;
        }
        var findings = await helpers.ReviewAsync(copy, progress.State.Task);
        progress.State = progress.State with { Reviewed = true };
        reviewed = findings?.Count ?? -1;
        return findings?.Count > 0 ? (new ToolCall($"review-{progress.Count}", "review_changes", []), ContextText.SelfReview(findings)) : null;
    }

    private Task<Summary> SummarizeAsync(IReadOnlyList<ToolStep> steps)
    {
        progress.Did(T("Summing up what it has done, to make room"));
        return job.Client.SummarizeAsync(new SummaryRequest(progress.State.Question, steps) { Project = job.Project }, Ct);
    }

    private async Task SaveStepAsync(IReadOnlyList<ToolStep> steps, WorkSummary? memory)
    {
        progress.State = progress.State with { Steps = steps, Memory = memory };
        if (tools.Touched || (start.Proposed.Count > 0 && progress.State.Changes.Count == 0))
        {
            tools.Touched = false;
            var (changes, documents, _) = await copy.ChangesAsync();
            progress.StepDone(steps.Count, start.Run.Plan, changes, documents);
        }
        progress.Save();
    }
}
