using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace DevFactory.Core.Tests;

/// <summary>The pages of the panel: the connection, the team, the usage and the start screen.</summary>
public sealed class PanelPagesTests : PanelTests
{
    [Fact]
    public async Task A_server_with_its_own_models_asks_for_the_api_token_and_shows_the_model()
    {
        server.Who = () => throw new ApiException(System.Net.HttpStatusCode.Unauthorized, "401: Missing or wrong token.", true);
        await Send(new { type = "connect" });
        var connection = State()["connection"]!;
        Assert.True(connection.Value<bool>("connected"));
        Assert.False(connection.Value<bool>("signIn"));
        Assert.Equal("", connection.Value<string>("user"));

        server.Who = () => new WhoAmI("service", "token", "local", new Dictionary<string, string> { ["strong"] = "coder", ["fast"] = "coder" });
        await Send(new { type = "setApiToken" });
        connection = State()["connection"]!;
        Assert.Equal(("service", "coder"), (connection.Value<string>("user"), connection.Value<string>("model")));

        server.Who = () => new WhoAmI("ana", "company", "palantir", new Dictionary<string, string> { ["strong"] = "ri.language-model" });
        await Send(new { type = "connect" });
        Assert.Equal("", State()["connection"]!.Value<string>("model"));
    }

    [Fact]
    public void The_panel_gets_only_what_changes()
    {
        var sender = new StateSender();
        object State(string? error, params string[] history) => new { error, tab = "chat", history = history.Select(text => new { text }) };
        string Next(object state) => sender.Changes(state).ToString(Newtonsoft.Json.Formatting.None);
        Assert.Equal("{\"type\":\"state\",\"state\":{\"error\":\"no\",\"tab\":\"chat\",\"history\":[]},\"gone\":[],\"from\":0}", Next(State("no")));
        Assert.Equal("{\"type\":\"state\",\"state\":{\"history\":[{\"text\":\"a\"},{\"text\":\"b\"}]},\"gone\":[\"error\"],\"from\":0}", Next(State(null, "a", "b")));
        Assert.Equal("{\"type\":\"state\",\"state\":{\"history\":[{\"text\":\"bc\"}]},\"gone\":[],\"from\":1}", Next(State(null, "a", "bc")));
        Assert.Equal("{\"type\":\"state\",\"state\":{},\"gone\":[],\"from\":2}", Next(State(null, "a", "bc")));
        Assert.Equal("{\"type\":\"state\",\"state\":{\"history\":[]},\"gone\":[],\"from\":1}", Next(State(null, "a")));
    }

    [Fact]
    public async Task The_team_shares_rules_and_commands()
    {
        server.Features = ["ask_stream", "team"];
        await Send(new { type = "connect" });
        await Send(new { type = "page", page = "team" });
        Assert.Equal("team", State()["page"]!.Value<string>("id"));
        var saved = await Send(new { type = "saveTeam", kind = "command", name = "Nuevo Endpoint", text = "Add {input} with tests", mode = "ask", here = true, isNew = true });
        Assert.Equal("teamSaved", JObject.FromObject(saved!).Value<string>("type"));
        Assert.Equal("nuevo-endpoint", State()["commands"]!.Single().Value<string>("name"));
        Assert.Equal(Path.GetFileName(temp.Path), server.Items.Single().Project);
        Assert.Null(await Send(new { type = "saveTeam", kind = "rule", name = "x", text = " ", mode = "", here = false, isNew = true }));
        Assert.Equal("Write a name and a text.", State()["page"]!.Value<string>("error"));

        await Send(new { type = "send", text = "/nuevo-endpoint invoices" });
        Assert.StartsWith("Add invoices with tests", server.Asked.Last().Question);
        Assert.Equal("/nuevo-endpoint invoices", State()["history"]![0]!.Value<string>("text"));
        await Send(new { type = "send", text = "/other thing" });
        Assert.StartsWith("/other thing", server.Asked.Last().Question);
        await Send(new { type = "deleteTeam", kind = "command", name = "nuevo-endpoint" });
        Assert.Empty(server.Items);
    }

    [Fact]
    public async Task Only_a_manager_sees_what_everybody_uses()
    {
        server.Features = ["ask_stream", "usage"];
        await Send(new { type = "connect" });
        await Send(new { type = "page", page = "usage" });
        Assert.False(server.Everybody);
        Assert.Null(State()["page"]!["report"]!["users"]);
        server.Who = () => new WhoAmI("boss", "company", "palantir", null, Manager: true);
        await Send(new { type = "connect" });
        await Send(new { type = "usage", from = "2026-02-28", to = "2026-02-01", everybody = true });
        Assert.True(server.Everybody);
        var page = State()["page"]!;
        Assert.Equal(("2026-02-01", "2026-02-28", true), (page.Value<string>("from"), page.Value<string>("to"), page.Value<bool>("manager")));
        Assert.Equal("=ana", page["report"]!["users"]![0]!.Value<string>("user"));
        Assert.Contains("\"'=ana\",ask,2,30", Usage.ToCsv(await server.UsageAsync("a", "b", true, default)));
        await Send(new { type = "page" });
        Assert.Null(State()["page"]);
    }

    [Fact]
    public async Task Counts_what_is_used_of_the_limit_and_a_manager_sets_it()
    {
        server.Features = ["ask_stream", "usage", "limits"];
        server.Who = () => new WhoAmI("boss", "company", "palantir", null, Manager: true, Allowance: new Allowance(100, 10));
        await Send(new { type = "connect" });
        await Send(new { type = "send", text = "Hello" });
        Assert.Equal(17, State()["connection"]!["allowance"]!.Value<long>("used"));
        await Send(new { type = "page", page = "usage" });
        Assert.True(State()["page"]!.Value<bool>("limits"));
        await Send(new { type = "setLimit", user = "ana", tokens = 5000 });
        await Send(new { type = "setLimit", user = "", tokens = (long?)null });
        Assert.Equal([("ana", 5000L), (null, null)], server.Limits);
    }

    [Fact]
    public async Task Only_managers_see_the_summary_of_the_week()
    {
        server.Features = ["ask_stream", "usage", "summary"];
        await Send(new { type = "connect" });
        Assert.False(State()["pages"]!.Value<bool>("summary"));
        server.Who = () => new WhoAmI("boss", "company", "palantir", null, Manager: true);
        await Send(new { type = "connect" });
        Assert.True(State()["pages"]!.Value<bool>("summary"));
        await Send(new { type = "page", page = "summary" });
        await Send(new { type = "week", weeks = 2 });
        Assert.Equal(Usage.WeekEnd(2, DateTime.Today), server.Week);
        Assert.Equal((2, "ana"), (State()["page"]!.Value<int>("weeksAgo"), State()["page"]!["week"]!["near"]![0]!.Value<string>("user")));
    }

    [Fact]
    public async Task Only_managers_see_how_the_server_is_doing()
    {
        server.Features = ["ask_stream", "status"];
        await Send(new { type = "connect" });
        Assert.False(State()["pages"]!.Value<bool>("status"));
        server.Who = () => new WhoAmI("boss", "company", "palantir", null, Manager: true);
        await Send(new { type = "connect" });
        await Send(new { type = "page", page = "status" });
        var report = State()["page"]!["report"]!;
        Assert.Equal((4, "big", 1), (report["kinds"]![0]!.Value<int>("ok"), report["models"]![0]!.Value<string>("model"), report["models"]![0]!.Value<int>("reserve")));
    }

    [Fact]
    public async Task Says_what_is_wrong_with_the_connection()
    {
        settings.ServerUrl = "http://devfactory.lan"; // it is refused before anything is sent
        await Send(new { type = "diagnose" });
        var page = State()["page"]!;
        Assert.Equal("diagnosis", page.Value<string>("id"));
        Assert.Equal(["fail", "skip", "skip", "skip", "skip"], page["steps"]!.Select(s => s.Value<string>("state")));
        await Send(new { type = "connect" });
        Assert.Equal("diagnosis", State()["page"]!.Value<string>("id")); // it stays when the connection changes
        await Send(new { type = "page", page = "" });
        Assert.False(State()["page"] is JObject);
    }

    [Fact]
    public async Task The_start_screen_says_what_is_half_way()
    {
        Directory.Delete(temp.Full(".git"));
        await temp.CommitAsync(("a.txt", "one\n"));
        temp.Write("a.txt", "two\n");
        temp.Write("b.txt", "new\n");
        await Send(new { type = "newConversation" });
        for (var i = 0; i < 500 && State()["moment"] is not JObject; i++)
        {
            await Task.Delay(10);
        }
        Assert.Equal((2, 0), (State()["moment"]!.Value<int>("changes"), State()["moment"]!.Value<int>("conflicts")));
    }

    [Fact]
    public async Task The_first_steps_show_until_they_are_done()
    {
        JToken? Steps() => State()["firstSteps"] is JObject steps ? steps : null;
        Assert.False(Steps()!.Value<bool>("connected"));
        await Send(new { type = "connect" });
        Assert.True(Steps()!.Value<bool>("connected"));
        await Send(new { type = "send", text = "Hello" });
        Assert.Equal((true, false), (Steps()!.Value<bool>("asked"), Steps()!.Value<bool>("kept")));
        Panel.Settings.FirstSteps = false;
        Assert.Null(Steps());
        Panel.Settings.FirstSteps = true;
        await Send(new { type = "skipFirstSteps" });
        Assert.Null(Steps());
    }

    [Fact]
    public async Task The_server_and_its_model_are_changed_from_the_panel()
    {
        JObject Page() => (JObject)State()["page"]!;
        await Send(new { type = "page", page = "connection" });
        Assert.Equal((settings.ServerUrl, false), (Page().Value<string>("server"), Page().Value<bool>("choosesModel"))); // it opens without a connection
        await Send(new { type = "server", url = "http://somewhere.lan" });
        Assert.Contains("https://", Page().Value<string>("error"));

        server.Features = ["model_settings"];
        settings.DemoMode = true;
        await Send(new { type = "server", url = "http://127.0.0.1:9000/" });
        Assert.Equal(("http://127.0.0.1:9000", false), (settings.ServerUrl, settings.DemoMode));
        Assert.Equal("old", Page()["model"]!.Value<string>("strong"));

        await Send(new { type = "findModels", url = "http://127.0.0.1:2" });
        Assert.Equal(["new", "small"], Page()["found"]!["models"]!.Values<string>());
        await Send(new { type = "saveModel", url = "http://127.0.0.1:2/v1", strong = "new", fast = "" });
        Assert.Equal(("new", true), (Page()["model"]!.Value<string>("strong"), Page().Value<bool>("saved")));

        server.ModelState = "down";
        await Panel.Connection.LookAsync();
        Assert.Equal("down", State()["connection"]!.Value<string>("modelState"));
    }

    [Fact]
    public async Task Knows_when_the_server_is_lost_and_when_it_comes_back()
    {
        (bool Connected, bool Lost) Now() => (State()["connection"]!.Value<bool>("connected"), State()["connection"]!.Value<bool>("lost"));
        await Panel.Connection.LookAsync();
        Assert.Equal((false, false), Now()); // nobody has tried to connect yet

        server.Down = new ApiException(0, "refused");
        await Panel.Connection.ConnectAsync(quiet: true);
        await Panel.Connection.LookAsync();
        Assert.Equal((false, false), Now());
        server.Down = null;
        await Panel.Connection.LookAsync();
        Assert.Equal((true, false), Now()); // it connects by itself

        server.Down = new ApiException(0, "refused");
        await Panel.Connection.LookAsync();
        Assert.Equal((true, true), Now());
        server.Down = null;
        await Panel.Connection.LookAsync();
        Assert.Equal((true, false), Now());

        server.Down = new ApiException(System.Net.HttpStatusCode.RequestTimeout, "slow");
        await Panel.Connection.LookAsync();
        Assert.Equal((true, false), Now()); // only slow once
        await Panel.Connection.LookAsync();
        Assert.Equal((true, true), Now());
    }

    [Fact]
    public async Task Chooses_the_model_and_tells_of_a_new_version()
    {
        server.Features = ["ask_stream", "model_choice"];
        server.Who = () => new WhoAmI("ana", "token", "local", new Dictionary<string, string> { ["strong"] = "big", ["fast"] = "small" }, Extensions: new Releases(
            new Release("99.0.0", new Dictionary<string, IReadOnlyList<string>> { ["en"] = ["Ducks"] }), "https://example.com/"));
        Panel.Version = "3.3.0";
        await Panel.Connection.ConnectAsync();
        var model = State()["model"]!;
        Assert.Equal((true, "strong", "small"), (model.Value<bool>("available"), model.Value<string>("chosen"), (string?)model["names"]!["fast"]));
        await Send(new { type = "setting", name = "model", value = "fast" });
        Assert.Equal("fast", State()["model"]!.Value<string>("chosen"));
        await Send(new { type = "setting", name = "model", value = "other" });
        Assert.Equal("strong", settings.Model);

        Assert.Equal(("99.0.0", "Ducks"), (State()["update"]!.Value<string>("version"), (string?)State()["update"]!["notes"]![0]));
        await Send(new { type = "dismissUpdate" });
        Assert.Null(State()["update"]);
    }
}
