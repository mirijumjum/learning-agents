using System.Net;
using System.Net.Sockets;

namespace DevFactory.Core.Tests;

/// <summary>What is wrong with the connection, what is half way in the project and the report of the agent.</summary>
public class ConnectionTests
{
    private const string Info = """{"name":"DevFactory","version":"9","mode":"local","auth":"token","enabled":true,"kinds":[]}""";
    [Fact]
    public async Task Says_at_once_that_the_model_is_not_there()
    {
        Dictionary<string, (HttpStatusCode, string)> With(string state) => new()
        {
            ["/v1/info"] = (HttpStatusCode.OK, $$"""{"name":"DevFactory","version":"3","mode":"local","auth":"none","enabled":true,"model_state":"{{state}}"}"""),
            ["/v1/whoami"] = (HttpStatusCode.OK, """{"user":"ana","auth":"none","mode":"local"}"""),
            ["/v1/assist/ask"] = (HttpStatusCode.OK, """{"answer":"OK","tokens":1}"""),
        };
        Assert.EndsWith("ok", await StatesAsync(With("ok")));
        Assert.EndsWith("fail", await StatesAsync(With("down")));
        Assert.EndsWith("fail", await StatesAsync(With("missing")));
    }

    private const string Address = "http://127.0.0.1:8080";

    /// <summary>Diagnoses a server that answers this; what is not here is not found.</summary>
    private static async Task<string> StatesAsync(Dictionary<string, (HttpStatusCode, string)> answers, bool signedIn = true)
    {
        var http = new FakeHttp((request, _) =>
        {
            var (status, body) = answers.TryGetValue(request.RequestUri.AbsolutePath, out var found) ? found : (HttpStatusCode.NotFound, "nothing here");
            return FakeHttp.Json(body, status);
        });
        return States(await LookAsync(Address, http, signedIn));
    }

    private static Task<IReadOnlyList<DiagnosisStep>> LookAsync(string address, HttpMessageHandler? http = null, bool signedIn = true, TimeSpan? timeout = null) =>
        new Diagnosis(address, () => new ServerClient(address, (_, _) => Task.FromResult<string?>("x"), http, timeout ?? TimeSpan.FromSeconds(10)), _ => signedIn, _ => { }).RunAsync(default);

    private static string States(IEnumerable<DiagnosisStep> steps) => string.Join(" ", steps.Select(s => s.State));

    private static Dictionary<string, (HttpStatusCode, string)> Good(string info = Info) => new()
    {
        ["/v1/info"] = (HttpStatusCode.OK, info), ["/v1/whoami"] = (HttpStatusCode.OK, """{"user":"ana"}"""), ["/v1/assist/ask"] = (HttpStatusCode.OK, """{"answer":"OK","tokens":3}"""),
    };

    [Fact]
    public async Task Goes_step_by_step_until_the_model_answers()
    {
        Assert.Equal("ok ok skip ok ok", await StatesAsync(Good()));
        Assert.Equal("ok ok skip ok fail", await StatesAsync(new(Good()) { ["/v1/assist/ask"] = (HttpStatusCode.BadGateway, """{"error":"down"}""") }));
        Assert.Equal("ok ok skip fail skip", await StatesAsync(new(Good()) { ["/v1/whoami"] = (HttpStatusCode.Unauthorized, """{"error":"no"}""") }));
        Assert.Equal("ok ok skip ok fail", await StatesAsync(Good(Info.Replace("true", "false"))));
        Assert.Equal("ok ok skip fail skip", await StatesAsync(Good(Info.Replace("\"kinds\"", "\"sign_in\":{\"issuer\":\"x\"},\"kinds\"")), signedIn: false));
    }

    [Theory]
    [InlineData(HttpStatusCode.OK, "<html>")]
    [InlineData(HttpStatusCode.OK, "{}")]
    [InlineData(HttpStatusCode.NotFound, "no")]
    [InlineData(HttpStatusCode.ServiceUnavailable, "no")]
    public async Task Knows_a_server_that_is_not_DevFactory(HttpStatusCode status, string body) =>
        Assert.Equal("ok fail skip skip skip", await StatesAsync(new() { ["/v1/info"] = (status, body) }));

    [Fact]
    public async Task Knows_that_nobody_listens_or_answers()
    {
        var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        var address = $"http://127.0.0.1:{((IPEndPoint)listener.LocalEndpoint).Port}";
        var silent = await LookAsync(address, timeout: TimeSpan.FromSeconds(1)); // it takes the call and says nothing
        Assert.Equal("fail", silent[1].State);
        Assert.Contains("does not answer", silent[1].Fix);
        listener.Stop();
        var nobody = await LookAsync(address);
        Assert.Equal("ok fail skip skip skip", States(nobody));
        Assert.Contains("no server listens", nobody[1].Fix);
        Assert.Equal("fail skip skip skip skip", States(await LookAsync("http://devfactory.lan")));
    }

    [Fact]
    public async Task Counts_what_has_no_commit_yet_and_the_conflicts()
    {
        Assert.Equal(3, Moment.Count(" M a.ts\0R  new.ts\0old.ts\0?? c.ts\0"));
        Assert.Equal(0, Moment.Count(""));
        using var temp = new TempFolder();
        Task Run(params string[] arguments) => Git.RunAsync(temp.Path, default, ["-c", "user.name=t", "-c", "user.email=t@t", .. arguments]);
        Assert.Null(await Moment.OfAsync(temp.Path));
        await temp.CommitAsync(("a.txt", "one\n"));
        Assert.Null(await Moment.OfAsync(temp.Path));
        await Run("checkout", "-q", "-b", "other");
        temp.Write("a.txt", "two\n");
        await Run("commit", "-qam", "2");
        await Run("checkout", "-q", "-");
        temp.Write("a.txt", "three\n");
        await Run("commit", "-qam", "3");
        await Assert.ThrowsAnyAsync<Exception>(() => Run("merge", "other"));
        temp.Write("b.txt", "new\n");
        Assert.Equal(new Moment(2, 1), await Moment.OfAsync(temp.Path));
    }

    [Fact]
    public void The_report_says_what_was_checked_and_what_to_look_at()
    {
        WorkChange[] changes = [new("src/auth.ts", "a\n", "b\n"), new("src/x.ts", "a\n", "b\n"), new("package.json", "{}", "{ }")];
        var report = AgentReport.Of(new Tried(new CheckTried("npm test", 0, false), ("npm test a", false), 1), changes, ["src/x.ts"], [])!;
        Assert.Equal(["pass", "fail", "pass"], report.Checks.Select(c => c.State));
        Assert.Contains("1 thing that", report.Checks[2].Text);
        Assert.Equal([new("src/auth.ts", "security"), new("package.json", "settings")], report.Look);
        Assert.Single(report.Notes);
        var untried = new Tried(new CheckTried(null, null, false), Review: -1);
        Assert.Null(AgentReport.Of(untried, [], [], []));
        Assert.Equal(["none", "none"], AgentReport.Of(untried, changes, [], [])!.Checks.Select(c => c.State));
        var many = AgentReport.Of(untried, Enumerable.Range(0, 10).Select(i => new WorkChange($"src/auth{i}.ts", "a", "b")).ToList(), [], [])!;
        Assert.Equal((8, 1), (many.Look.Count, many.Notes.Count));
    }
}
