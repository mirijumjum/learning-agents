namespace DevFactory.Core.Tests;

/// <summary>
/// Against a real DevFactory server in demo mode. Runs only when DEVFACTORY_TEST_SERVER is set,
/// for example: DEVFACTORY_MODE=demo devfactory serve, then DEVFACTORY_TEST_SERVER=http://127.0.0.1:8080.
/// </summary>
public class ServerEndToEndTests
{
    private static readonly string? Url = Environment.GetEnvironmentVariable("DEVFACTORY_TEST_SERVER");

    [Fact]
    public async Task The_panel_explores_works_as_an_agent_and_reads_the_repository()
    {
        if (Url is null)
        {
            return;
        }
        using var temp = new TempFolder();
        using var data = new TempFolder();
        await temp.CommitAsync(("src/Calc.cs", "class Calc\n{\n}\n"));
        var settings = ClientSettings.Load(Path.Combine(data.Path, "settings.json"));
        (settings.ServerUrl, settings.AgentPermissions) = (Url, "auto");
        var ide = new FakeIde(temp.Path);
        using var panel = new Controller(ide, settings, data.Path);

        await panel.RunAsync("Where is Calc?");
        var answer = panel.History.All.Last();
        Assert.StartsWith("Demo answer", answer.Text);
        Assert.NotEmpty(answer.Looked!);

        await panel.LearnProjectAsync();
        Assert.Contains("Demo notes", File.ReadAllText(temp.Full(".patogramer/overview.md")));

        await panel.SetModeAsync("agent");
        await panel.RunAsync("Write the demo file");
        Assert.Equal("Demo task: I wrote `demo-agent.md`. No model was used.", panel.History.All.Single(e => e.Kind == "agent").Text);
        Assert.Contains("Written by the agent mode", ide.Open[temp.Full("demo-agent.md")]);
        Assert.True(panel.History.Current.Tokens > 0);

        // Asking first: the plan is shown before anything is changed.
        settings.AgentPermissions = "ask";
        var running = panel.RunAsync("Write it again");
        List<string> kinds = [];
        while (!running.IsCompleted)
        {
            if (panel.Tasks.Asking is var (id, prompt))
            {
                kinds.Add(prompt.Kind);
                panel.Tasks.Answer(id, prompt.Kind == "plan" ? "ok" : "always", "");
            }
            await Task.Delay(20);
        }
        await running;
        Assert.Equal("plan", kinds[0]);
        Assert.DoesNotContain("plan", kinds.Skip(1));
    }

    [Fact]
    public async Task Ask_propose_refine_review_and_jobs()
    {
        if (Url is null)
        {
            return;
        }
        using var client = new ServerClient(Url, (_, _) => Task.FromResult<string?>(Environment.GetEnvironmentVariable("DEVFACTORY_API_TOKEN")));
        var info = await client.InfoAsync(default);
        Assert.Equal("DevFactory", info.Name);
        Assert.Contains("tests", info.Kinds!);

        var file = new SourceFile("src/Calc.cs", "class Calc\r\n{\r\n}\r\n");
        var answer = await client.AskAsync(new AskRequest("What is Calc?", [file], null), default);
        Assert.StartsWith("Demo answer", answer.Answer);

        var pieces = new List<string>();
        var streamed = await client.AskStreamAsync(new AskRequest("What is Calc?", [file]), pieces.Add, default);
        Assert.Equal(streamed.Answer, string.Concat(pieces));

        var conversation = new ProposalConversation("edit", [file], new Selection("src/Calc.cs", "class Calc", 1, 1));
        conversation.Accept("Add a method", await client.ProposeAsync(conversation.Request("Add a method"), default));
        var change = Assert.Single(conversation.Changes);
        Assert.Equal("modify", change.Action);
        Assert.EndsWith("// changed by the demo\n", change.Change.Content);

        conversation.Accept("Again", await client.ProposeAsync(conversation.Request("Again"), default));
        Assert.Equal(2, conversation.Changes.Single().Change.Content.Split(["// changed by the demo"], StringSplitOptions.None).Length - 1);

        var review = await client.ReviewAsync(new ReviewRequest(Git.NewFileDiff("src/Calc.cs", "x"), "", []), default);
        Assert.Equal("src/Calc.cs", review.Findings.Single().Path);

        var name = $"e2e-{Guid.NewGuid():N}".Substring(0, 20);
        await client.SaveTeamItemAsync(new TeamItem("command", name, "Add {input}", "shop", "agent"), true, default);
        await Assert.ThrowsAsync<ApiException>(() => client.SaveTeamItemAsync(new TeamItem("command", name, "Other", "", "ask"), true, default));
        var saved = (await client.TeamAsync(default)).Items.Single(i => i.Name == name);
        Assert.Equal(("shop", "agent", true), (saved.Project, saved.Mode, saved.Editable));
        await client.DeleteTeamItemAsync("command", name, default);
        Assert.DoesNotContain((await client.TeamAsync(default)).Items, i => i.Name == name);

        await client.AskAsync(new AskRequest("Commit", []) { Activity = "commit" }, default);
        string Day(int offset) => DateTime.UtcNow.AddDays(offset).ToString("yyyy-MM-dd");
        var usage = await client.UsageAsync(Day(-1), Day(1), false, default);
        Assert.Contains(usage.Kinds, k => k.Kind == "commit" && k.Tokens > 0);
        Assert.Null(usage.Users);
        if ((await client.WhoAmIAsync(default)).Manager)
        {
            Assert.NotEmpty((await client.UsageAsync(Day(-1), Day(1), true, default)).Users!);
            var week = await client.WeekSummaryAsync(Day(1), default); // the server counts by its own date, not by that of UTC
            Assert.True(week is { Tokens: > 0, People: > 0, Kinds.Count: > 0, Before: not null, Near: not null, Ratings: not null });
        }

        var step = new ToolStep("Looking", [new ToolCall("1", "list_files", [])], [new CallResult("1", "a.cs")]);
        Assert.NotEmpty((await client.SummarizeAsync(new SummaryRequest("Fix it", [step]), default)).Text);
        Assert.True(info.Can("agent_summary"));

        client.ChosenModel = () => "fast";
        Assert.StartsWith("Demo answer of the fast model", (await client.AskAsync(new AskRequest("What is Calc?", [file]), default)).Answer);
        client.ChosenModel = () => null;
        await client.RateAsync(new Rating("ask", false, null), default);
        if ((await client.WhoAmIAsync(default)) is { Manager: true, Extensions: { } extensions })
        {
            Assert.NotNull(extensions.VisualStudio);
            Assert.Contains((await client.UsageAsync(Day(-1), Day(1), true, default)).Ratings!, r => r is { Kind: "ask", Bad: > 0 });
        }
        await client.RateAsync(new Rating("ask", null, false), default);
        Assert.Contains("DevFactory", await WebPage.ReadAsync(new Uri(new Uri(Url), "/v1/info"), 1, 5000, default));

        Assert.Contains("demo", (await client.CompleteAsync(new CompleteRequest("src/Calc.cs", "int a = 1;", ""), default)).Text);
        if ((await client.WhoAmIAsync(default)).Manager)
        {
            await client.SetLimitAsync("e2e@example.com", 5000, default);
            var limits = (await client.UsageAsync(Day(-1), Day(1), true, default)).Limits!;
            Assert.Equal(5000, limits.Single(l => l.User == "e2e@example.com").Tokens);
            await client.SetLimitAsync("e2e@example.com", null, default);
            Assert.DoesNotContain((await client.UsageAsync(Day(-1), Day(1), true, default)).Limits!, l => l.User == "e2e@example.com");
        }

        RecentEdit[] edits = [new("src/Calc.cs", "F(price);", "F(cost);")];
        Assert.NotNull((await client.CompleteAsync(new CompleteRequest("src/Calc.cs", "int a", "", [new Snippet("src/My shop.cs", "class Shop {}")], edits), default)).Text);
        Assert.Equal(1, (await client.NextEditAsync(new NextEditRequest("src/Calc.cs", "F(cost);\nG(price);", 0, edits), default)).Line);

        var job = await client.CreateJobAsync(new JobRequest("An adder", ["en"]), default);
        Assert.Equal("queued", job.Status);
        Assert.Contains((await client.ListJobsAsync(default)).Jobs, j => j.Id == job.Id);
        for (var i = 0; i < 120; i++)
        {
            var state = await client.GetJobAsync(job.Id, default);
            if (state.Status is "done" or "error")
            {
                Assert.Equal("done", state.Status);
                Assert.NotEmpty(state.Progress!);
                var zip = await client.DownloadArtifactsAsync(job.Id, default);
                Assert.True(zip.Length > 100);
                return;
            }
            await Task.Delay(500);
        }
        Assert.Fail("The job did not finish.");
    }
}
