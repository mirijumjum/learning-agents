namespace DevFactory.Core.Tests;

/// <summary>A server that answers what each test says, and keeps what it was asked.</summary>
public sealed class ScriptedServer : IDevFactoryApi
{
    public List<(string? User, long? Tokens)> Limits { get; } = [];

    public List<Rating> Rated { get; } = [];

    public bool RatingFails { get; set; }

    public Task RateAsync(Rating rating, CancellationToken ct)
    {
        Rated.Add(rating);
        return RatingFails ? throw new InvalidOperationException("no luck") : Task.CompletedTask;
    }

    public List<CompleteRequest> Completed { get; } = [];

    public bool CompletionFails { get; set; }

    public Task SetLimitAsync(string? user, long? tokens, CancellationToken ct)
    {
        Limits.Add((user, tokens));
        return Task.CompletedTask;
    }

    public Task<Completion> CompleteAsync(CompleteRequest request, CancellationToken ct)
    {
        Completed.Add(request);
        return CompletionFails ? throw new InvalidOperationException("no luck") : Task.FromResult(new Completion(" = 1;", 3));
    }

    public List<NextEditRequest> NextAsked { get; } = [];

    /// <summary>What the model has written of a proposal, each time there is more.</summary>
    public List<string> Written { get; } = [];

    /// <summary>Called when all of it is written, before the proposal comes.</summary>
    public Action? Told { get; set; }

    /// <summary>It always says to change line 4 too.</summary>
    public Task<NextEdit> NextEditAsync(NextEditRequest request, CancellationToken ct)
    {
        NextAsked.Add(request);
        return Task.FromResult(new NextEdit(3, ["    int Old() => 0;"], ["    int Older() => 0;"], 4));
    }

    /// <summary>What a question waits for before it is answered.</summary>
    public Func<AskRequest, Task> Hold { get; set; } = _ => Task.CompletedTask;

    public IReadOnlyList<Finding> Findings { get; set; } = [new("src/Calc.cs", 2, "info", "Look")];

    public List<TeamItem> Items { get; } = [];

    public bool Everybody { get; private set; }

    public Task<UsageReport> UsageAsync(string from, string to, bool everybody, CancellationToken ct)
    {
        Everybody = everybody;
        IReadOnlyList<KindUsage> kinds = [new("ask", 2, 30)];
        return Task.FromResult(new UsageReport(from, to, 2, 30, kinds, [], everybody ? [new PersonUsage("=ana", from, 2, 30, kinds, [])] : null));
    }

    public string Week { get; private set; } = "";

    public Task<WeekSummary> WeekSummaryAsync(string to, CancellationToken ct)
    {
        Week = to;
        return Task.FromResult(new WeekSummary(Usage.AddDays(to, -6), to, 2, 30, 1, [new("ask", 2, 30)], new WeekTotals(0, 0, 0), [], [new PersonLimit("ana", 100, 90)]));
    }

    public ModelSettings Model { get; private set; } = new("local", "http://127.0.0.1:1/v1", "old", "", "ok", ["old"], 16384, 4096);

    public string? ModelState { get; set; }

    public Task<ModelSettings> ModelSettingsAsync(CancellationToken ct) => Task.FromResult(Model);

    public Task<FoundModels> FindModelsAsync(string url, CancellationToken ct) => Task.FromResult(new FoundModels(url + "/v1", ["new", "small"]));

    public Task<ModelSettings> SaveModelAsync(string url, string strong, string fast, CancellationToken ct) =>
        Task.FromResult(Model = Model with { Url = url, Strong = strong, Fast = fast });

    public Task<ServerStatus> StatusAsync(CancellationToken ct) =>
        Task.FromResult(new ServerStatus("2026-01-02T03:04:05+00:00", 1, 0, 0, [new("ask", 4, 1, 2.5, 0)], [new("big", 5, 0, 2, 1)], []));

    public Task<TeamItems> TeamAsync(CancellationToken ct) => Task.FromResult(new TeamItems(Items.ToList()));

    public Task SaveTeamItemAsync(TeamItem item, bool isNew, CancellationToken ct)
    {
        Items.Add(item);
        return Task.CompletedTask;
    }

    public Task DeleteTeamItemAsync(string kind, string name, CancellationToken ct)
    {
        Items.RemoveAll(i => i.Kind == kind && i.Name == name);
        return Task.CompletedTask;
    }

    public Func<WhoAmI> Who { get; set; } = () => new WhoAmI("ana", "token", "local", null);

    public List<AskRequest> Asked { get; } = [];

    public List<ProposeRequest> Proposed { get; } = [];

    public Func<ProposeRequest, Proposal> Propose { get; set; } = _ => new Proposal("", [], 0);

    public bool Wait { get; set; }

    public string[] Features { get; set; } = ["ask_stream"];

    public List<AgentRequest> Worked { get; } = [];

    /// <summary>What the agent's model says each time.</summary>
    public Func<AgentRequest, AskResponse> Work { get; set; } = _ => new AskResponse("Done", 1);

    public Func<AskRequest, AskResponse> Reply { get; set; } = _ => new AskResponse("Hello you", 7);

    public Task<AskResponse> AgentStreamAsync(AgentRequest request, Action<string> onText, CancellationToken ct)
    {
        Worked.Add(request);
        var reply = Work(request);
        onText(reply.Answer);
        return Task.FromResult(reply);
    }

    public List<SummaryRequest> Summarized { get; } = [];

    public Task<Summary> SummarizeAsync(SummaryRequest request, CancellationToken ct)
    {
        Summarized.Add(request);
        return Task.FromResult(new Summary("It listed the files.", 7));
    }

    public Task<GuidePart> WriteGuideAsync(GuideRequest request, CancellationToken ct) => Task.FromResult(new GuidePart($"About {request.Name}", 10));

    public string BaseUrl => "http://test/";

    public Task<ServerInfo> InfoAsync(CancellationToken ct) => Down is { } down ? throw down : Task.FromResult(new ServerInfo("DevFactory", "1", "local", "token", true, Kinds.All, Features: Features, ModelState: ModelState));

    /// <summary>What goes wrong when it is asked whether it is there.</summary>
    public Exception? Down { get; set; }

    public Task<WhoAmI> WhoAmIAsync(CancellationToken ct) => Task.FromResult(Who());

    public Task<AskResponse> AskAsync(AskRequest request, CancellationToken ct) => AskStreamAsync(request, _ => { }, ct);

    public async Task<AskResponse> AskStreamAsync(AskRequest request, Action<string> onText, CancellationToken ct)
    {
        Asked.Add(request);
        if (Wait)
        {
            await Task.Delay(-1, ct);
        }
        await Hold(request);
        var reply = Reply(request);
        foreach (var word in reply.Answer.Split(' '))
        {
            onText(word);
        }
        return reply;
    }

    public Task<Proposal> ProposeAsync(ProposeRequest request, CancellationToken ct, Action<string>? onText = null)
    {
        Proposed.Add(request);
        Written.ForEach(written => onText?.Invoke(written));
        Told?.Invoke();
        return Task.FromResult(Propose(request));
    }

    public Task<Review> ReviewAsync(ReviewRequest request, CancellationToken ct) => Task.FromResult(new Review("Fine", Findings, 1));

    public void Dispose()
    {
    }
}
