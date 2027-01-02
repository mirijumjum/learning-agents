using Newtonsoft.Json.Linq;

namespace Patogramer.Core;

/// <summary>Others that work for the agent: those that look for answers, those that write a part, and the one that reviews.</summary>
internal sealed class AgentHelpers(Controller host, AgentJob job)
{
    /// <summary>A longer diff is not read well by a reviewer, and may not fit in the model. The same in VS Code.</summary>
    private const int MaxReviewChars = 200_000;

    private const int MaxHelpers = 4;
    private const int HelpersAtOnce = 2;

    /// <summary>The tools of a helper that writes.</summary>
    private static readonly string[] HelperTools = ["list_files", "search_code", "read_file", "git_history", "git_changes", "edit_file", "write_file", "delete_file", "run_check", "file_outline", "run_tests"];

    private IIde Ide => host.Ide;

    /// <summary>What the agent may write down, and whom it may ask.</summary>
    public void AddTools(Toolbox box, AgentTools tools)
    {
        box.Tools["remember"] = async (args, _, _) =>
        {
            var note = args.Required("note");
            await tools.AllowAsync(new PermissionRequest("note", T("Remember this about the project, in every chat"), note));
            ProjectNotes.Add(job.Root, note);
            return "Written down.";
        };
        box.Tools["ask_helpers"] = async (args, _, _) => await AskHelpersAsync(args.Texts("questions").Take(MaxHelpers).ToList());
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
    private async Task<string> AskHelpersAsync(IReadOnlyList<string> questions)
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
                var tools = ProjectTools.Create(Ide, host.Previews, job.Root, job.ToolChars / 2, [], call => job.Did($"{T("Helper {0}", mine + 1)}: {ProjectTools.Describe(call)}"), host.Settings.DatabaseSchemaCommand);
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
    public async Task<string> ShareAsync(AgentTools tools, Toolbox box, WorkCopy copy, JObject arguments, int maxRounds, int maxTokens)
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
                var mine = new AgentToolbox(host, job.Root, own).Create();
                using var acting = await AgentTools.CreateAsync(own, mine, job.Permissions, new AgentToolsOptions(
                    job.Check, false, _ => { }, (_, _) => { }, Narrow: AgentChecks.Narrower(own, job.Parts, host.Settings.AgentRelatedTests), Container: job.Container, CheckOf: AgentChecks.Of(job.Parts), Only: AgentChecks.OnlyTests(own, job.Parts)));
                var request = new AgentRequest(part.Task, [], null, job.Guide, AgentPrompts.Environment(job.Check, job.Autonomy, job.Container), [])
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

    /// <summary>Another model reads what the agent changed. Null: there is nothing to review, or it could not be.</summary>
    public async Task<IReadOnlyList<Finding>?> ReviewAsync(WorkCopy copy, string request)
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
}
