using Newtonsoft.Json.Linq;

namespace Patogramer.Core.Tests;

/// <summary>The agent, from the panel: its permissions, its plan, its tasks and what it does by itself.</summary>
public sealed class PanelAgentTests : PanelTests
{
    /// <summary>Runs the agent, answering what it asks with <paramref name="answer"/>.</summary>
    private async Task AnsweringAsync(Task running, Func<JObject, (string Value, string Text)> answer)
    {
        while (!running.IsCompleted)
        {
            if (State()["prompt"] is JObject { HasValues: true } prompt)
            {
                var (value, text) = answer(prompt);
                await Send(new { type = "answer", id = prompt.Value<string>("id"), value, text });
            }
            await Task.Delay(10);
        }
        await running;
    }

    private async Task AgentReadyAsync()
    {
        Directory.Delete(temp.Full(".git"));
        await temp.CommitAsync();
        server.Features = ["agent"];
        (settings.AgentPermissions, settings.ProposalMode) = ("auto", "review");
    }

    /// <summary>A server that writes each of these files, one at a time, and says it is done.</summary>
    private static Func<AgentRequest, AskResponse> Writes(params string[] names) => request =>
        (request.Steps?.Count ?? 0) is var done && done < names.Length
            ? new AskResponse("", 1, [Call($"{done}", "write_file", new { path = names[done], content = $"{names[done]}\n" })])
            : new AskResponse("Done", 1);

    [Fact]
    public async Task One_choice_sets_how_much_the_agent_puts_into_a_task()
    {
        Assert.Equal("balanced", State().Value<string>("agentLevel"));
        await Send(new { type = "agentLevel", value = "thorough" });
        Assert.Equal(("thorough", true, 5_000_000), (State().Value<string>("agentLevel"), settings.AgentHelpers, settings.AgentMaxTokens));
        await Send(new { type = "setting", name = "agentReview", value = false });
        Assert.Equal("custom", State().Value<string>("agentLevel"));
        await Send(new { type = "agentLevel", value = "quick" });
        Assert.Equal(("quick", "fast", "strong"), (Effort.LevelOf(settings), settings.AgentModel, settings.Model));
        settings.AgentModel = "strong";
        Assert.Equal(("custom", "quick"), (Effort.LevelOf(settings), Effort.LevelOf(settings, choosesModel: false)));
    }

    [Fact]
    public async Task The_agent_delivers_a_document_that_is_opened_kept_and_undone()
    {
        Directory.Delete(temp.Full(".git"));
        await temp.CommitAsync();
        (settings.AgentPermissions, settings.AgentPlan) = ("ask", false);
        server.Features = ["agent"];
        server.Work = request => (request.Steps?.Count ?? 0) == 0
            ? new AskResponse("", 1, [Call("1", "run_command", new { command = "powershell -NoProfile -Command \"[IO.File]::WriteAllBytes('report.docx', [byte[]](80, 75, 0, 13, 10, 255))\"", reason = "x" })])
            : new AskResponse("Done", 1);
        await Send(new { type = "mode", mode = "agent" });
        var running = Send(new { type = "send", text = "Write a report" });
        while (!running.IsCompleted)
        {
            if (State()["prompt"] is JObject { HasValues: true } prompt)
            {
                await Send(new { type = "answer", id = prompt.Value<string>("id"), value = "once" });
            }
            await Task.Delay(10);
        }
        await running;
        byte[] expected = [80, 75, 0, 13, 10, 255];
        var report = temp.Full("report.docx");
        var change = State()["proposal"]!["changes"]!.Single();
        Assert.Equal(("report.docx", "create", 6, "pending"), (change.Value<string>("path"), change.Value<string>("action"), change.Value<int>("size"), change.Value<string>("status")));
        Assert.False(File.Exists(report));

        var id = change.Value<string>("id");
        await Send(new { type = "showInFile", id });
        Assert.NotEqual(report, ide.OpenedOutside);
        Assert.Equal(expected, File.ReadAllBytes(ide.OpenedOutside!));
        Directory.Delete(Path.GetDirectoryName(ide.OpenedOutside!)!, true);

        File.WriteAllBytes(report, [1]); // somebody made one meanwhile, and has it open
        using (new FileStream(report, FileMode.Open, FileAccess.Read, FileShare.Read))
        {
            await Send(new { type = "apply", id });
            Assert.Contains("open in another program", State().Value<string>("error"));
            Assert.Equal("pending", State()["proposal"]!["changes"]![0]!.Value<string>("status"));
        }
        await Send(new { type = "apply", id });
        Assert.Contains(ide.Asked, a => a.Contains("has changed since"));
        Assert.Equal(expected, File.ReadAllBytes(report));
        Assert.Equal("applied", State()["proposal"]!["changes"]![0]!.Value<string>("status"));

        await Send(new { type = "undoRound", id = State()["history"]!.Last!.Value<string>("id") });
        Assert.Equal([1], File.ReadAllBytes(report));
    }

    [Fact]
    public async Task The_agent_works_in_a_copy_asks_for_permission_and_tries_what_it_did()
    {
        Directory.Delete(temp.Full(".git"));
        await temp.CommitAsync();
        (settings.CheckCommand, settings.AgentPlan) = ("findstr /c:\"a + b\" src\\Calc.cs", false);
        server.Features = ["tools", "agent"];
        server.Work = request => (request.Steps?.Count ?? 0) switch
        {
            0 => new AskResponse("", 1, [Call("1", "update_plan", new { steps = new[] { new { text = "Fix", status = "doing" } } }), Call("2", "edit_file", new { path = "src/Calc.cs", old_text = "a - b", new_text = "a * b" })]),
            1 => new AskResponse("Finished", 1),
            2 => new AskResponse("", 1, [Call("3", "edit_file", new { path = "src/Calc.cs", old_text = "a * b", new_text = "a + b" })]),
            _ => new AskResponse("Now it adds", 1),
        };
        await Send(new { type = "mode", mode = "agent" });
        var running = Send(new { type = "send", text = "Fix Add" });
        var asked = new List<string>();
        while (!running.IsCompleted)
        {
            if (State()["prompt"] is JObject { HasValues: true } prompt && !asked.Contains(prompt.Value<string>("id")!))
            {
                asked.Add(prompt.Value<string>("id")!);
                Assert.Equal(Calc, File.ReadAllText(calc));
                await Send(new { type = "answer", id = prompt.Value<string>("id"), value = "always" });
            }
            await Task.Delay(10);
        }
        await running;
        Assert.Equal(2, asked.Count); // the changes, and the check
        Assert.Contains("It failed (exit code 1)", server.Worked[2].Steps!.Last().Results.Single().Text);
        var history = State()["history"]!;
        Assert.Equal(("agent", "Now it adds"), (history[1]!.Value<string>("kind"), history[1]!.Value<string>("text")));
        Assert.Equal("Fix", history[1]!["plan"]![0]!.Value<string>("text"));
        Assert.Contains("it passes", history.Last!.Value<string>("summary"));
        Assert.Equal("pass", history[1]!["report"]!["checks"]![0]!.Value<string>("state"));
        Assert.Contains("a + b", ide.Open[calc]);
        Assert.Single(Panel.Previews.HunksOf(calc)); // still to be decided
        Assert.Equal(Calc, File.ReadAllText(calc));
    }

    [Fact]
    public async Task The_agent_without_asking_writes_the_result_and_keeps_what_it_did_when_it_fails()
    {
        settings.CheckCommand = "exit 0";
        Directory.Delete(temp.Full(".git"));
        await temp.CommitAsync();
        server.Features = ["agent"];
        await Send(new { type = "agentPermissions", value = "auto" });
        Assert.Contains("Let the agent work without asking you?", ide.Asked);
        await Send(new { type = "mode", mode = "agent" });
        server.Work = request => request.Steps is { Count: > 0 }
            ? new AskResponse(request.Steps[0].Results[1].Text, 1)
            : new AskResponse("", 1, [Call("1", "write_file", new { path = "New.cs", content = "n\n" }), Call("2", "run_command", new { command = "git push" })]);
        await Send(new { type = "send", text = "Write it" });
        Assert.Contains("Refused", State()["history"]![1]!.Value<string>("text"));
        Assert.Equal("n", ide.Open[temp.Full("New.cs")].Trim());

        server.Work = request => request.Steps is { Count: > 0 } ? throw new InvalidOperationException("no luck")
            : new AskResponse("", 1, [Call("1", "write_file", new { path = "Half.cs", content = "h\n" })]);
        await Send(new { type = "send", text = "More" });
        Assert.Contains(State()["history"]!, e => e.Value<string>("text") == "no luck");
        Assert.Contains("Not finished", State()["history"]!.Last!.Value<string>("summary"));
        Assert.Equal("Half.cs", State()["proposal"]!["changes"]!.Last!.Value<string>("path"));
    }

    [Fact]
    public async Task What_nothing_has_checked_is_not_written_without_asking()
    {
        await AgentReadyAsync();
        await Send(new { type = "tab", tab = "agent" });
        server.Work = Writes("New.cs");
        await Send(new { type = "send", text = "Write it" });
        Assert.Equal("decide", State()["agentTasks"]![0]!.Value<string>("state"));
        Assert.Contains("so you decide", State()["history"]!.Last!.Value<string>("summary"));
    }

    [Fact]
    public async Task The_agent_shows_its_plan_and_follows_the_one_the_developer_corrects()
    {
        Directory.Delete(temp.Full(".git"));
        await temp.CommitAsync();
        server.Features = ["agent"];
        server.Work = request => (request.Steps?.Count ?? 0) switch
        {
            0 => new AskResponse("", 1, [Call("1", "write_file", new { path = "New.cs", content = "n\n" })]),
            1 => new AskResponse("", 1, [Call("2", "propose_plan", new { steps = new[] { "Everything" }, notes = "Quick" })]),
            2 => new AskResponse("", 1, [Call("3", "propose_plan", new { steps = new[] { "Write", "Try" } })]),
            _ => new AskResponse("Done", 1),
        };
        await Send(new { type = "mode", mode = "agent" });
        List<string> shown = [];
        await AnsweringAsync(Send(new { type = "send", text = "Do it" }), prompt =>
        {
            Assert.Equal("plan", prompt.Value<string>("kind"));
            shown.Add(string.Join("+", prompt["steps"]!));
            return shown.Count == 1 ? ("other", "Smaller") : ("ok", "1. Write\n2. Write the tests");
        });
        Assert.Equal(["Everything", "Write+Try"], shown);
        var results = server.Worked.Last().Steps!.Select(s => s.Results.Single().Text).ToList();
        Assert.Contains("Not yet: show your plan", results[0]);
        Assert.Contains("They say: Smaller", results[1]);
        Assert.Contains("2. Write the tests", results[2]);
        Assert.Equal(["Write", "Write the tests"], State()["history"]![1]!["plan"]!.Select(p => p.Value<string>("text")));
        Assert.Contains("propose_plan", server.Worked[0].Tools!);

        await Send(new { type = "agentPlan", value = false });
        await AnsweringAsync(Send(new { type = "send", text = "Again" }), _ => ("no", ""));
        Assert.DoesNotContain("propose_plan", server.Worked.Last().Tools!);
    }

    [Fact]
    public async Task The_agent_goes_on_from_where_it_stopped_also_after_restarting()
    {
        Directory.Delete(temp.Full(".git"));
        await temp.CommitAsync();
        server.Features = ["agent"];
        (settings.AgentPermissions, settings.ProposalMode) = ("auto", "review");
        server.Work = request => request.Steps is { Count: > 0 } ? throw new InvalidOperationException("no luck")
            : new AskResponse("", 3, [Call("1", "write_file", new { path = "Half.cs", content = "half\n" })]);
        await Send(new { type = "mode", mode = "agent" });
        await Send(new { type = "send", text = "Long task" });
        Assert.True(State().Value<bool>("resume"));
        Assert.Equal("decide", State()["agentTasks"]![0]!.Value<string>("state"));

        Restart();
        ide.Open.Clear();
        File.Delete(temp.Full("Half.cs"));
        Assert.True(State().Value<bool>("resume"));
        server.Work = request => request.Steps!.Count == 1
            ? new AskResponse("", 3, [Call("2", "read_file", new { path = "Half.cs" })])
            : new AskResponse("All done", 3);
        await Send(new { type = "resume" });
        var last = server.Worked.Last();
        Assert.StartsWith("Long task", last.Question);
        Assert.Contains("This task stopped half way", last.Question);
        Assert.Contains("half", last.Steps!.Last().Results[0].Text);
        Assert.Contains(State()["history"]!, e => e.Value<string>("text") == "All done" && e.Value<int>("tokens") == 7); // one of them, reviewing its changes
        Assert.Equal("Half.cs", State()["proposal"]!["changes"]!.Single().Value<string>("path"));
        Assert.False(State().Value<bool>("resume"));
    }

    [Fact]
    public async Task The_agent_has_its_own_tab_with_the_list_of_its_tasks()
    {
        await AgentReadyAsync();
        await Send(new { type = "send", text = "Hello" });
        await Send(new { type = "tab", tab = "agent" });
        var state = State();
        Assert.Equal(("agent", true, "agent"), (state.Value<string>("tab"), state.Value<bool>("listing"), state.Value<string>("mode")));
        Assert.Empty(state["agentTasks"]!);

        settings.CheckCommand = "exit 0";
        server.Work = Writes("New.cs");
        await Send(new { type = "send", text = "Write it" });
        state = State();
        Assert.False(state.Value<bool>("listing"));
        Assert.Equal(("Write it", "finished"), (state["agentTasks"]![0]!.Value<string>("title"), state["agentTasks"]![0]!.Value<string>("state")));
        Assert.Equal(1, state["thread"]!.Value<int>("count")); // the task is not one of the chats

        await Send(new { type = "tab", tab = "chat" });
        Assert.Equal(("ask", "Hello"), (State().Value<string>("mode"), State()["history"]![0]!.Value<string>("text")));

        await Send(new { type = "toAgent", text = "" });
        Assert.Contains("Do what we have talked about", server.Worked.Last().Question);
        Assert.Contains("Hello you", server.Worked.Last().Question);
        Assert.Equal(2, State()["agentTasks"]!.Count());

        ide.Answer = _ => false; // no undo
        await Send(new { type = "deleteConversation", id = State()["agentTasks"]!.Last!.Value<string>("id") });
        Assert.Single(State()["agentTasks"]!);
    }

    [Fact]
    public async Task The_tasks_of_the_agent_wait_their_turn()
    {
        await AgentReadyAsync();
        (settings.AgentPermissions, settings.AgentPlan) = ("ask", false);
        ide.InFront = false;
        server.Work = Writes("New.cs");
        await Send(new { type = "tab", tab = "agent" });
        var first = Send(new { type = "send", text = "First" });
        while (State()["prompt"] is not JObject { HasValues: true })
        {
            await Task.Delay(10);
        }
        var prompt = State()["prompt"]!.Value<string>("id");
        await Send(new { type = "tab", tab = "agent" });
        await Send(new { type = "send", text = "Second" });
        Assert.True(State().Value<bool>("listing"));
        await Send(new { type = "send", text = "Third" });
        Assert.Equal(["asking", "waiting", "waiting"], State()["agentTasks"]!.Select(t => t.Value<string>("state")));
        var asking = State()["agentTasks"]![0]!; // it can be answered from the list
        Assert.Equal((prompt, "permission"), (asking["prompt"]!.Value<string>("id"), asking["prompt"]!.Value<string>("kind")));
        Assert.NotNull(asking.Value<string>("started"));
        Assert.Contains("Patogramer needs your answer", Assert.Single(ide.SystemNotices));
        settings.SystemNotices = false;
        var third = State()["agentTasks"]!.Single(t => t.Value<string>("title") == "Third");
        Assert.Equal(2, third.Value<int>("place"));
        await Send(new { type = "unqueue", id = third.Value<string>("id") });

        settings.AgentPermissions = "auto";
        server.Work = _ => new AskResponse("Nothing to do", 1);
        await Send(new { type = "switchConversation", id = State()["agentTasks"]![0]!.Value<string>("id") });
        await Send(new { type = "answer", id = prompt, value = "no" });
        await first;
        for (var i = 0; i < 500 && State()["agentTasks"]!.Any(t => t.Value<string>("state") is "working" or "waiting"); i++)
        {
            await Task.Delay(10);
        }
        Assert.Contains(server.Worked, w => w.Question.StartsWith("Second", StringComparison.Ordinal));
        Assert.DoesNotContain(server.Worked, w => w.Question.StartsWith("Third", StringComparison.Ordinal));
    }

    [Fact]
    public async Task What_waited_when_visual_studio_was_closed_waits_until_it_is_started()
    {
        await AgentReadyAsync();
        await Send(new { type = "tab", tab = "agent" });
        var thread = Panel.History.Current.Id;
        Panel.History.Add(Entry.User("agent", "Later", [], temp.Path));
        Panel.History.SetWaiting(thread, new WaitingTask(1, "Later", "Later", temp.Path, []));
        Restart();
        await Panel.Queue.NextAsync();
        Assert.Empty(server.Worked);
        Assert.True(State()["waiting"]!.Value<bool>("paused"));
        await Send(new { type = "startQueue" });
        for (var i = 0; i < 500 && State()["agentTasks"]![0]!.Value<string>("state") != "finished"; i++)
        {
            await Task.Delay(10);
        }
        Assert.StartsWith("Later", server.Worked.Single().Question);
        Assert.Equal("finished", State()["agentTasks"]![0]!.Value<string>("state"));
    }

    [Fact]
    public async Task The_agent_reviews_its_own_changes_and_goes_back_to_a_step()
    {
        await AgentReadyAsync();
        server.Findings = [new("One.cs", 1, "warning", "Too  short"), new("One.cs", 1, "info", "Fine")];
        server.Work = Writes("One.cs", "Two.cs");
        await Send(new { type = "mode", mode = "agent" });
        await Send(new { type = "send", text = "Two files" });
        var review = server.Worked.Last().Steps!.Last().Results.Single().Text;
        Assert.Contains("One.cs:1 (warning): Too short", review);
        Assert.DoesNotContain("Fine", review);
        Assert.Contains("went over 1 thing ", State()["history"]!.Last!.Value<string>("summary"));
        var worked = State()["history"]!.Single(e => e.Value<string>("kind") == "agent");
        Assert.Equal(3, worked["points"]!.Count());

        server.Findings = [];
        server.Work = _ => new AskResponse("Another way", 1);
        ide.Choice = 0; // undo what was written since
        await Send(new { type = "goBack", id = worked.Value<string>("id"), index = 1, text = "Only one" });
        var last = server.Worked.Last();
        Assert.Contains("gone back to this moment", last.Question);
        Assert.Contains("Only one", last.Question);
        Assert.Single(last.Steps!);
        Assert.Equal(["One.cs"], State()["proposal"]!["changes"]!.Select(c => c.Value<string>("path")));
        Assert.True(State()["history"]!.Last(e => e.Value<string>("role") == "user").Value<bool>("fixed"));
    }

    [Fact]
    public async Task The_agent_hears_the_developer_shares_the_work_and_proves_its_fix()
    {
        await AgentReadyAsync();
        settings.AgentHelpers = true;
        server.Features = [.. server.Features, "model_choice"];
        server.Findings = [];
        var models = new List<string>();
        server.Work = request =>
        {
            if (request.Activity == "helper")
            {
                lock (models)
                {
                    models.Add($"{request.Question}: {request.Model}");
                }
                return request.Steps is { Count: > 0 } ? new AskResponse("Written.", 1)
                    : new AskResponse("", 1, [Call("1", "write_file", new { path = $"src/{request.Question}.txt", content = "x\n" })]);
            }
            switch (request.Steps?.Count ?? 0)
            {
                case 0:
                    return new AskResponse("", 1, [
                        Call("1", "edit_file", new { path = "src/Calc.cs", old_text = "a - b", new_text = "a + b" }),
                        Call("2", "write_file", new { path = "test.cmd", content = "@findstr /c:\"a + b\" src\\Calc.cs\n" })]);
                case 1:
                    Assert.True(State().Value<bool>("listens"));
                    Send(new { type = "tell", text = " Do not touch README.md " }).Wait();
                    Assert.Equal((false, "Do not touch README.md"), Said());
                    return new AskResponse("", 1, [Call("3", "share_work", JObject.Parse("{ parts: [{ title: 'One', task: 'one', simple: true }, { title: 'Two', task: 'two' }] }"))]);
                case 3:
                    return new AskResponse("", 1, [Call("4", "prove_fix", new { tests = new[] { "test.cmd" }, command = ".\\test.cmd" })]);
                default:
                    return new AskResponse("Fixed", 1);
            }
        };
        (bool, string?) Said() => State()["history"]!.Single(e => e.Value<string>("kind") == "agent")["said"]!.Select(s => (s.Value<bool>("read"), s.Value<string>("text"))).Single();
        await Send(new { type = "mode", mode = "agent" });
        await Send(new { type = "send", text = "Fix Add" });
        Assert.Equal((true, "Do not touch README.md"), Said());
        Assert.False(State().Value<bool>("listens"));
        var steps = server.Worked.Last(r => r.Activity != "helper").Steps!;
        Assert.Contains("Changed: src/one.txt", steps[1].Results.Single().Text);
        Assert.Contains("Changed: src/two.txt", steps[1].Results.Single().Text);
        Assert.Equal("developer_says", steps[2].Calls.Single().Name);
        Assert.StartsWith("The test fails without your fix", steps[3].Results.Single().Text);
        Assert.Equal(["one: fast", "two: strong"], models.Distinct().OrderBy(m => m));
        Assert.Contains("Proven with a test: `.\\test.cmd`", State()["history"]!.Last!.Value<string>("summary"));
        Assert.Equal(["src/Calc.cs", "src/one.txt", "src/two.txt", "test.cmd"], State()["proposal"]!["changes"]!.Select(c => c.Value<string>("path")).OrderBy(p => p, StringComparer.Ordinal));
    }

    [Fact]
    public async Task What_helps_the_agent_can_be_turned_off()
    {
        await AgentReadyAsync();
        server.Features = [.. server.Features, "model_choice"];
        (settings.AgentHelpers, settings.AgentTestFirst) = (false, false);
        await Send(new { type = "setting", name = "agentMixModels", value = false });
        await Send(new { type = "mode", mode = "agent" });
        await Send(new { type = "send", text = "Hi" });
        var request = server.Worked.Single();
        Assert.Equal("strong", request.Model);
        Assert.DoesNotContain("share_work", request.Tools!);
        Assert.DoesNotContain("prove_fix", request.Tools!);
        Assert.Contains("start_app", request.Tools!);
    }

    [Fact]
    public void The_tasks_of_older_versions_go_to_the_agent_tab()
    {
        var history = new ChatHistory("""
            {"version":3,"current":"b","threads":[
              {"id":"a","updated":"2026-01-01","entries":[{"id":"1","role":"user","kind":"user","mode":"agent","text":"Work"}]},
              {"id":"b","updated":"2026-01-02","entries":[{"id":"2","role":"user","kind":"user","mode":"ask","text":"Hi"}]}]}
            """, _ => { });
        Assert.Equal(["a"], history.AgentTasks.Select(t => t.Id));
        Assert.Equal(["b"], history.Chats.Select(t => t.Id));
    }
}
