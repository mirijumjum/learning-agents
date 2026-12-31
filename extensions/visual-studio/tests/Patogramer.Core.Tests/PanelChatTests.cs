using Newtonsoft.Json.Linq;

namespace Patogramer.Core.Tests;

/// <summary>Messages and answers: what goes with a question, what is kept, and what is asked again.</summary>
public sealed class PanelChatTests : PanelTests
{
    [Fact]
    public async Task Asks_with_the_open_file_and_streams_the_answer()
    {
        ide.Problems.Add(new Problem(calc, 3, true, "Bad  thing", "C#", "CS1"));
        var draws = 0;
        Panel.Changed += () => draws++;
        await Send(new { type = "send", text = "What is it?" });
        var request = Assert.Single(server.Asked);
        Assert.Equal("src/Calc.cs", request.Files.Single().Path);
        Assert.Contains("src/Calc.cs:3: error [C# CS1]: Bad thing", request.Question);
        Assert.StartsWith("What is it?\n\n---\n", request.Question);
        var history = (JArray)State()["history"]!;
        Assert.Equal("What is it?", history[0].Value<string>("text"));
        Assert.Equal(("answer", "Hello you"), (history[1].Value<string>("kind"), history[1].Value<string>("text")));
        Assert.Null(history[1]["streaming"]);
        Assert.True(draws > 3);
    }

    [Fact]
    public async Task Cancels_and_reports_errors_in_the_chat()
    {
        server.Wait = true;
        var running = Send(new { type = "send", text = "Slow" });
        while (server.Asked.Count == 0)
        {
            await Task.Delay(10);
        }
        Assert.NotEqual("", State().Value<string>("busy"));
        await Send(new { type = "cancel" });
        await running;
        Assert.Equal("Cancelled.", State()["history"]!.Last!.Value<string>("text"));
        Assert.Equal("", State().Value<string>("busy"));
    }

    [Fact]
    public async Task Mentions_files_picks_them_and_reads_the_failed_build_once()
    {
        dynamic reply = (await Send(new { type = "mention", query = "read", seq = 4 }))!;
        var json = JObject.FromObject(reply);
        Assert.Equal("README.md", (string)json["items"][0]["Label"]);
        await Send(new { type = "pickFiles" });
        Assert.Equal("README.md", State()["context"]!["files"]![0]!.Value<string>("path"));
        await Send(new { type = "dropFiles", uris = new[] { new Uri(calc).AbsoluteUri, "file://server/share/x.txt", "https://x" } });
        Assert.Equal(2, State()["context"]!["files"]!.Count());

        Panel.Context.BuildFailed(new FailedCommand("Build", 1, "error CS0000", DateTime.UtcNow));
        Assert.Equal("Build", State()["failure"]!.Value<string>("command"));
        await Send(new { type = "send", text = "Why?" });
        Assert.Contains("error CS0000", server.Asked.Last().Question);
        await Send(new { type = "send", text = "Again" });
        Assert.DoesNotContain("error CS0000", server.Asked.Last().Question);
    }

    [Fact]
    public async Task Adds_related_files()
    {
        var other = temp.Write("src/Other.cs", "class Other {}\n");
        ide.Definitions.AddRange([other, calc, @"C:\Windows\win.ini"]);
        await Send(new { type = "send", text = "Hi" });
        Assert.Equal(["src/Calc.cs", "src/Other.cs"], server.Asked.Last().Files.Select(f => f.Path));
        await Send(new { type = "includeRelated", value = false });
        await Send(new { type = "send", text = "Hi" });
        Assert.Single(server.Asked.Last().Files);
    }

    [Fact]
    public async Task Conversations_are_kept_searched_and_restored()
    {
        await Send(new { type = "send", text = "First question" });
        await Send(new { type = "newConversation" });
        await Send(new { type = "send", text = "Second" });
        using (var again = new Controller(ide, settings, data.Path))
        {
            Assert.Equal(2, again.History.List.Count);
        }
        ide.Pick = items => (items.First(i => i.Label.Contains("First")), PickAction.Open);
        await Send(new { type = "conversations" });
        Assert.Equal("First question", State()["thread"]!.Value<string>("title"));
        await Send(new { type = "exportConversation" });
        Assert.StartsWith("# First question", ide.Document);
        ide.Answer = _ => false;
        await Send(new { type = "deleteConversation" });
        Assert.Equal(1, State()["thread"]!.Value<int>("count"));
    }

    [Fact]
    public async Task Demo_mode_needs_no_server()
    {
        await Send(new { type = "demo", value = true });
        Assert.True(State()["connection"]!.Value<bool>("demo"));
        await ProposeAsync("Try");
        Assert.Contains(DemoClient.Marker, ide.Open[calc]);
        await Panel.Git.CommitMessageAsync(); // not a real repository: an error in the chat, not a crash
        Assert.Equal("error", State()["history"]!.Last!.Value<string>("kind"));
    }

    [Fact]
    public async Task The_lightbulb_asks_for_a_fix_of_its_line()
    {
        server.Propose = _ => new Proposal("", [], 1);
        await Panel.Shortcuts.FixProblemAsync(new Problem(calc, 3, true, "Wrong", "C#", "CS7"), explain: false);
        var request = server.Proposed.Single();
        Assert.StartsWith("Fix this error, line 3: Wrong (C# CS7)", request.Instruction);
        Assert.Equal(("fix", 3, 3), (request.Kind, request.Selection!.StartLine, request.Selection.EndLine));
    }

    [Fact]
    public async Task Sends_again_what_failed_and_makes_the_change_an_answer_describes()
    {
        server.Reply = _ => throw new InvalidOperationException("no luck");
        await Send(new { type = "send", text = "How do I fix Add?" });
        Assert.True(State()["history"]!.Last!.Value<bool>("retry"));
        server.Reply = _ => new AskResponse("Use + in src/Calc.cs:3", 7);
        await Send(new { type = "retry" });
        var history = State()["history"]!;
        Assert.Equal(2, history.Count());
        Assert.True(history[1]!.Value<bool>("doable"));
        Assert.Equal(["src/Calc.cs:3"], history[1]!["links"]!.Select(l => (string?)l));
        await Send(new { type = "openLink", id = history[1]!.Value<string>("id"), text = "src/Calc.cs:3" });
        Assert.Equal(2, ide.Shown);

        server.Propose = _ => new Proposal("", [new Change("src/Calc.cs", "modify", Better, "")], 5);
        await Send(new { type = "doIt", id = history[1]!.Value<string>("id") });
        Assert.Contains("You answered:\nUse + in", server.Proposed.Single().Instruction);
        Assert.Equal(2, Panel.Previews.HunksOf(calc).Count);
    }

    [Fact]
    public async Task Looks_at_the_project_by_itself_and_remembers_the_conversation()
    {
        Directory.Delete(temp.Full(".git"));
        await temp.CommitAsync();
        server.Features = ["ask_stream", "tools"];
        server.Reply = request => request.Steps is { Count: > 0 }
            ? new AskResponse(request.Steps[0].Results[0].Text, 2)
            : new AskResponse("Let me see", 1, [Call("1", "read_file", new { path = "README.md" })]);
        await Send(new { type = "send", text = "What is this?" });
        var answer = State()["history"]!.Last!;
        Assert.Contains("# Demo", answer.Value<string>("text"));
        Assert.Equal(["Read README.md"], answer["looked"]!.Select(l => (string?)l));
        await Send(new { type = "explore", value = false });
        server.Reply = _ => new AskResponse("ok", 1);
        await Send(new { type = "send", text = "And why?" });
        Assert.Null(server.Asked.Last().Tools);
        Assert.Contains("Developer: What is this?", server.Asked.Last().Question);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task A_question_needs_no_file_nor_a_project(bool project)
    {
        ide.Active = null;
        ide.WorkspaceFolder = project ? temp.Path : null;
        server.Features = ["ask_stream", "tools"];
        server.Reply = _ => new AskResponse("A list", 1);
        await Send(new { type = "explore", value = project });
        await Send(new { type = "mode", mode = "ask" });
        await Send(new { type = "send", text = "What is a tuple? @changes" });
        Assert.Equal("A list", State()["history"]!.Last!.Value<string>("text"));
        var asked = server.Asked.Last();
        Assert.Empty(asked.Files);
        Assert.Equal(project, asked.Tools is not null);
        Assert.Equal(project, asked.Project is not null);
        await Send(new { type = "explore", value = false });
        await Send(new { type = "mode", mode = "edit" });
        await Send(new { type = "send", text = "Change it" });
        Assert.Equal("error", State()["history"]!.Last!.Value<string>("kind"));
    }

    [Fact]
    public async Task Reads_the_whole_repository_and_sends_what_it_knows()
    {
        Directory.Delete(temp.Full(".git"));
        await temp.CommitAsync();
        server.Features = ["ask_stream", "project_guide"];
        await Send(new { type = "learnProject" });
        Assert.Contains("Read the whole repository?", ide.Asked);
        Assert.True(State()["guide"]!.Value<bool>("exists"));
        Assert.True(File.Exists(temp.Full(".patogramer/overview.md")));
        await Send(new { type = "send", text = "Hi" });
        Assert.Contains("About", server.Asked.Last().Guide);
        await Send(new { type = "learnProject" });
        Assert.Contains(ide.Said, s => s.StartsWith("The project guide is up to date"));
    }

    [Fact]
    public async Task Works_in_a_chat_while_another_one_is_used()
    {
        ide.Answer = _ => false;
        var go = new TaskCompletionSource<bool>();
        server.Hold = request => request.Question.StartsWith("Slow") ? go.Task : Task.CompletedTask;
        var slow = Send(new { type = "send", text = "Slow" });
        var first = Panel.History.Current.Id;
        await Send(new { type = "newConversation" });
        Assert.Equal("", State().Value<string>("busy"));
        Assert.Equal("Slow", State()["elsewhere"]![0]!.Value<string>("title"));
        await Send(new { type = "send", text = "Quick" });
        Assert.Equal("Hello you", State()["history"]!.Last!.Value<string>("text"));
        go.SetResult(true);
        await slow;
        Assert.Equal(2, State()["history"]!.Count());
        Assert.Empty(State()["elsewhere"]!);
        Assert.Contains("The answer is in the chat “Slow”.", ide.Said);
        await Send(new { type = "openConversation", id = first });
        Assert.Equal("Hello you", State()["history"]!.Last!.Value<string>("text"));
        Assert.Equal((7, 7), (State()["history"]!.Last!.Value<int>("tokens"), State()["thread"]!.Value<int>("tokens")));
    }

    [Fact]
    public async Task A_message_already_sent_can_be_changed_and_sent_again()
    {
        await Send(new { type = "send", text = "One" });
        await Send(new { type = "send", text = "Two" });
        var id = State()["history"]![0]!.Value<string>("id");
        await Send(new { type = "resend", id, text = "Other" });
        Assert.StartsWith("Other", server.Asked.Last().Question);
        Assert.Equal(["Other", "Hello you"], State()["history"]!.Select(e => e.Value<string>("text")));
    }

    [Fact]
    public async Task An_answer_that_was_no_good_is_asked_again_saying_why()
    {
        await Send(new { type = "send", text = "One" });
        await Send(new { type = "send", text = "Two" });
        string Id(int at) => State()["history"]![at]!.Value<string>("id")!;
        await Send(new { type = "rate", id = Id(1), good = false });
        await Send(new { type = "rate", id = Id(3), good = false });
        Assert.Equal([null, true], new[] { 1, 3 }.Select(i => State()["history"]![i]!.Value<bool?>("again"))); // only the latest one
        await Send(new { type = "again", id = Id(1), reason = "wrong" });
        Assert.Equal(2, server.Asked.Count);
        await Send(new { type = "again", id = Id(3), reason = "wrong", text = "it is blue" });
        var asked = server.Asked.Last().Question;
        Assert.StartsWith("Two", asked);
        Assert.Contains("It had mistakes", asked);
        Assert.Contains("In their words: it is blue", asked);
        Assert.Contains("Developer: One", asked);
        Assert.DoesNotContain("Hello you", asked);
        Assert.Equal(["One", "Hello you", "Two", "Hello you"], State()["history"]!.Select(e => e.Value<string>("text")));
        Assert.Null(State()["history"]![3]!["rating"]);
    }

    [Fact]
    public async Task A_proposal_that_was_no_good_is_taken_back_and_the_one_before_it_stays()
    {
        server.Propose = _ => new Proposal("one", [new Change("src/Calc.cs", "modify", Better, "")], 5);
        await ProposeAsync();
        server.Propose = _ => new Proposal("two", [new Change("src/Calc.cs", "modify", "bad\n", ""), new Change("New.cs", "create", "n\n", "")], 5);
        await Send(new { type = "send", text = "More" });
        var second = State()["history"]!.Last(e => e.Value<string>("kind") == "proposal").Value<string>("id");
        await Send(new { type = "rate", id = second, good = false });
        server.Propose = _ => throw new InvalidOperationException("no luck");
        await Send(new { type = "again", id = second, reason = "other" });
        var request = server.Proposed.Last();
        Assert.StartsWith("More", request.Instruction);
        Assert.Contains("It was not what was asked", request.Instruction);
        Assert.Equal([("Fix Add", "one")], request.History.Select(r => (r.Instruction.Split('\n')[0], r.Summary)));
        Assert.Contains("a + b", request.Files.Single().Content);
        // Nothing came: the first proposal is still there to decide.
        Assert.Equal(["src/Calc.cs"], State()["proposal"]!["changes"]!.Select(c => c.Value<string>("path")));
        Assert.True(State()["history"]!.Single(e => e.Value<string>("kind") == "proposal").Value<bool>("live"));
        Assert.Equal(2, State()["proposal"]!["changes"]![0]!.Value<int>("blocks"));
    }

    [Fact]
    public async Task What_a_bad_proposal_said_is_not_told_again()
    {
        server.Propose = _ => new Proposal("It is the other way round", [], 5);
        await ProposeAsync();
        await Send(new { type = "rate", id = State()["history"]![1]!.Value<string>("id"), good = false });
        await Send(new { type = "send", text = "Give me the code" });
        Assert.Equal("", server.Proposed.Last().History.Single().Summary);
    }

    [Fact]
    public async Task Editing_a_message_whose_changes_were_applied_asks_what_to_do_with_them()
    {
        server.Propose = _ => new Proposal("Adds", [new Change("src/Calc.cs", "modify", Better, "")], 5);
        settings.ProposalMode = "auto";
        await ProposeAsync();
        var applied = Workspace.Normalize(ide.Open[calc]);
        Assert.Contains("a + b", applied);
        var id = State()["history"]![0]!.Value<string>("id");
        ide.Choice = null;
        await Send(new { type = "resend", id, text = "Other" });
        Assert.Single(server.Proposed); // they changed their mind
        ide.Choice = 0;
        server.Propose = _ => new Proposal("Nothing", [], 1);
        await Send(new { type = "resend", id, text = "Other" });
        Assert.Equal(2, server.Proposed.Count);
        Assert.Contains("a - b", ide.Open[calc]);
    }

    [Fact]
    public async Task A_message_can_bring_the_changes_the_build_the_errors_and_a_folder()
    {
        Directory.Delete(temp.Full(".git"));
        await temp.CommitAsync();
        temp.Write("README.md", "# Other\n");
        ide.Problems.Add(new Problem(temp.Full("README.md"), 1, true, "Wrong", "X", "1"));
        Panel.Context.BuildPassed(new FailedCommand("Build", 0, "All good", DateTime.UtcNow));
        await Send(new { type = "send", text = "Look at @changes, @build and @errors" });
        var question = server.Asked.Last().Question;
        Assert.Contains("+# Other", question);
        Assert.Contains("All good", question);
        Assert.Contains("README.md:1: error", question);

        await Send(new { type = "send", text = "Mail me@changes.com" });
        Assert.DoesNotContain("+# Other", server.Asked.Last().Question);

        var kinds = (await Panel.Context.SuggestAsync("s")).Select(m => (m.Kind, m.Label));
        Assert.Contains(("folder", "src/"), kinds);
        await Send(new { type = "addMention", full = temp.Full("src") });
        Assert.Contains("Calc.cs", State()["context"]!.ToString());
    }

    [Fact]
    public async Task A_quick_button_uses_what_is_written_and_goes_on_in_edit()
    {
        server.Propose = _ => new Proposal("Adds", [new Change("src/Calc.cs", "modify", Better, "")], 5);
        await Send(new { type = "quick", mode = "document", text = "In Spanish" });
        Assert.Equal(("document", "edit"), (server.Proposed.Single().Kind, State().Value<string>("mode")));
    }

    [Fact]
    public async Task The_buttons_of_a_function_send_only_it()
    {
        await Send(new { type = "connect" });
        var block = new CodeBlock("Add", 1, 1, 2);
        await Panel.Shortcuts.RunOnFunctionAsync(calc, block, "ask");
        Assert.Equal((1, 2), (ide.Active!.StartLine, ide.Active.EndLine));
        Assert.StartsWith("Explain what this code does", Panel.History.All[0].Text);
        ide.Problems.Add(new Problem(calc, 3, true, "wrong", null, null));
        await Panel.Shortcuts.RunOnFunctionAsync(calc, block, "fix");
        Assert.Equal("Fix the errors marked in Add.", Panel.History.All.Last(e => e.Role == "user").Text);
        ide.Problems.Clear();
        await Panel.Shortcuts.RunOnFunctionAsync(calc, block, "fix");
        Assert.Equal("Look for bugs in Add and fix them.", Panel.History.All.Last(e => e.Role == "user").Text);
        Assert.Equal("Add", CodeBlock.At([new CodeBlock("Calc", 0, 0, 9), block], 2)!.Name);
        Assert.Null(CodeBlock.At([block], 5));
    }

    [Fact]
    public async Task Rates_an_answer_and_takes_it_back()
    {
        server.Features = ["ask_stream", "feedback"];
        await Send(new { type = "send", text = "What is it?" });
        var history = (JArray)State()["history"]!;
        var id = history[1].Value<string>("id");
        bool? Shown() => State()["history"]![1]!.Value<bool?>("rating");
        await Send(new { type = "rate", id, good = false });
        Assert.True(State().Value<bool>("rates"));
        Assert.False(Shown());
        await Send(new { type = "rate", id, good = true });
        await Send(new { type = "rate", id, good = true });
        Assert.Null(Shown());
        await Send(new { type = "rate", id = history[0].Value<string>("id"), good = true }); // only the answers
        Assert.Equal([new Rating("ask", false, null), new("ask", true, false), new("ask", null, true)], server.Rated);
        server.RatingFails = true;
        await Send(new { type = "rate", id, good = true });
        Assert.Null(Shown());
        Assert.Equal("no luck", State().Value<string>("error"));
    }
}
