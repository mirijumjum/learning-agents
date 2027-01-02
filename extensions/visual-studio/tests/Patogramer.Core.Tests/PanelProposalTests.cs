using Newtonsoft.Json.Linq;

namespace Patogramer.Core.Tests;

/// <summary>Proposals: how they are shown in the files, decided, checked and undone.</summary>
public sealed class PanelProposalTests : PanelTests
{
    [Fact]
    public async Task Resolves_a_conflict_and_says_why_some_lines_are_so()
    {
        settings.DemoMode = true;
        Directory.Delete(temp.Full(".git"));
        await temp.CommitAsync(("src/Vat.cs", "// VAT\nint vat = 21;\n"));
        var path = temp.Write("src/Vat.cs", "// VAT\n<<<<<<< HEAD\nint vat = 10;\n=======\nint vat = 4;\n>>>>>>> other\n");
        ide.OpenFile(path);
        Assert.Equal(1, State()["context"]!["active"]!.Value<int>("conflicts"));
        await Send(new { type = "resolveConflicts" });
        var history = (JArray)State()["history"]!;
        Assert.Equal(["user", "proposal", "note"], history.Select(e => e.Value<string>("kind") ?? "user"));
        Assert.Contains("git add", history[2].Value<string>("text"));
        await Send(new { type = "applyAll" });
        Assert.Equal("// VAT\nint vat = 10;\nint vat = 4;\n", Workspace.Normalize(ide.Open[path]));

        await Send(new { type = "newConversation" });
        ide.Active = new ActiveEditor(path, 0, 0, 0, 0, 0, "");
        await Panel.Shortcuts.WhyAsync();
        history = (JArray)State()["history"]!;
        Assert.Contains("src/Vat.cs:1)", history[0].Value<string>("text"));
        Assert.Equal("answer", history[1].Value<string>("kind"));
        await Panel.Shortcuts.WhyAsync(path, 1, 1);
        Assert.Equal(2, ((JArray)State()["history"]!).Count);
        Assert.Contains("No commit has these lines", State().Value<string>("error"));
    }

    [Fact]
    public async Task A_conflict_left_half_resolved_is_never_written_without_asking()
    {
        settings.ProposalMode = "auto";
        var marked = "<<<<<<< HEAD\na\n=======\nb\n>>>>>>> other\n";
        var path = temp.Write("src/Calc.cs", marked);
        ide.OpenFile(path);
        server.Propose = _ => new Proposal("Half", [new Change("src/Calc.cs", "modify", "a\n>>>>>>> other\n", "")], 1);
        await Send(new { type = "resolveConflicts" });
        Assert.Contains("still conflict marks", ((JArray)State()["history"]!).Last!.Value<string>("text"));
        Assert.Equal("pending", State()["proposal"]!["changes"]![0]!.Value<string>("status"));
    }

    [Fact]
    public async Task Shows_the_proposal_in_the_file_and_keeps_or_drops_each_block()
    {
        server.Propose = _ => new Proposal("Adds", [new Change("src/Calc.cs", "modify", Better, "")], 5);
        await ProposeAsync();
        // The new line of the change replaces both old ones; the last line is added.
        var hunks = Panel.Previews.HunksOf(calc);
        Assert.Equal([HunkKind.Modify, HunkKind.Add], hunks.Select(h => h.Kind));
        Assert.Contains("a + b", ide.Open[calc]);
        Assert.Contains("\r\n", ide.Open[calc]);
        Assert.Equal(2, State()["proposal"]!["changes"]![0]!.Value<int>("blocks"));

        await Panel.Previews.MoveAsync(1);
        await Panel.Previews.DecideAtCaretAsync(accept: false);
        Assert.DoesNotContain("// end", ide.Open[calc]);
        await Panel.Previews.DecideAtCaretAsync(accept: true);
        Assert.Empty(Panel.Previews.HunksOf(calc));
        Assert.Equal(Better.Replace("// end\n", "").Replace("\n", "\r\n"), ide.Open[calc]);
        Assert.Equal("applied", State()["proposal"]!["changes"]![0]!.Value<string>("status"));
        Assert.Equal(Calc, File.ReadAllText(calc)); // not saved

        var round = State()["history"]!.Last!;
        Assert.True(round.Value<bool>("live") && round.Value<bool>("undo"));
        await Send(new { type = "undoRound", id = round.Value<string>("id") });
        Assert.Equal(Calc, ide.Open[calc]);
    }

    [Fact]
    public async Task A_refinement_replaces_what_is_shown_and_a_failed_one_puts_it_back()
    {
        server.Propose = _ => new Proposal("one", [new Change("src/Calc.cs", "modify", Better, "")], 5);
        await ProposeAsync();
        server.Propose = _ => throw new InvalidOperationException("no luck");
        await Send(new { type = "send", text = "More" });
        Assert.Equal(2, Panel.Previews.HunksOf(calc).Count);
        Assert.Equal("no luck", State()["history"]!.Last!.Value<string>("text"));

        server.Propose = request =>
        {
            Assert.Equal(Better, request.Files.Single().Content);
            Assert.Equal("Fix Add", request.History.Single().Instruction);
            return new Proposal("two", [new Change("src/Calc.cs", "modify", Calc.Replace("\r\n", "\n") + "// x\n", "")], 5);
        };
        await Send(new { type = "send", text = "Only x" });
        Assert.Equal(HunkKind.Add, Panel.Previews.HunksOf(calc).Single().Kind);
        await Send(new { type = "discardAll" });
        Assert.Equal(Calc, ide.Open[calc]);
        Assert.Equal("discarded", State()["proposal"]!["changes"]![0]!.Value<string>("status"));
    }

    [Fact]
    public async Task Creates_and_removes_a_new_file_and_deletes_only_when_told()
    {
        var old = temp.Write("Old.cs", "x\n");
        server.Propose = _ => new Proposal("", [new Change("New.cs", "create", "n\n", ""), new Change("Old.cs", "delete", "", "")], 5);
        await Send(new { type = "addMention", full = old });
        await ProposeAsync();
        Assert.Equal("n\r\n", ide.Open[temp.Full("New.cs")]);
        Assert.True(File.Exists(old));
        await Panel.Previews.DecideAllAsync(temp.Full("New.cs"), accept: false);
        Assert.False(File.Exists(temp.Full("New.cs")));
        await Send(new { type = "applyAll" });
        Assert.False(File.Exists(old));
        await Send(new { type = "undoRound", id = State()["history"]!.Last!.Value<string>("id") });
        Assert.Equal("x\n", ide.Open[old]);
    }

    [Fact]
    public async Task Typing_in_a_block_settles_it_and_closing_the_file_leaves_it_pending()
    {
        server.Propose = _ => new Proposal("", [new Change("src/Calc.cs", "modify", Better, "")], 5);
        await ProposeAsync();
        ide.Type(calc, ide.Open[calc].Replace("a + b", "b + a"), new TextEdit(2, 30, 2, 35, 0));
        Assert.Single(Panel.Previews.HunksOf(calc));
        ide.Close(calc);
        Assert.Empty(Panel.Previews.HunksOf(calc));
        Assert.Equal("pending", State()["proposal"]!["changes"]![0]!.Value<string>("status"));
    }

    [Fact]
    public async Task Asks_before_sending_secrets_and_before_changing_sensitive_files()
    {
        var env = temp.Write(".env", "KEY=1\n");
        ide.OpenFile(env);
        ide.Answer = _ => false;
        await Send(new { type = "send", text = "Hi" });
        Assert.Empty(server.Asked);
        Assert.Contains(".env may hold secrets.", ide.Asked);

        ide.OpenFile(calc);
        server.Propose = _ => new Proposal("", [new Change("package.json", "create", "{}\n", "")], 5);
        await ProposeAsync();
        // It is in the file to be looked at, but not on disk, and it is not kept in bulk without a yes.
        Assert.Equal("", File.ReadAllText(temp.Full("package.json")));
        await Send(new { type = "applyAll" });
        Assert.Equal("pending", State()["proposal"]!["changes"]![0]!.Value<string>("status"));
        ide.Answer = _ => true;
        await Send(new { type = "applyAll" });
        Assert.Equal("applied", State()["proposal"]!["changes"]![0]!.Value<string>("status"));
        Assert.Equal("{}\r\n", ide.Open[temp.Full("package.json")]);
    }

    [Fact]
    public async Task Warns_when_the_file_changed_and_refuses_paths_outside()
    {
        server.Propose = _ => new Proposal("", [new Change("src/Calc.cs", "modify", Better, ""), new Change("../evil.cs", "create", "x", "")], 5);
        await ProposeAsync();
        ide.Close(calc); // no longer previewed in the file: it is written whole
        ide.Open[calc] = File.ReadAllText(calc) + "// mine\r\n";
        var changes = State()["proposal"]!["changes"]!;
        await Send(new { type = "apply", id = changes[0]!.Value<string>("id") });
        Assert.False(File.Exists(Path.Combine(temp.Path, "..", "evil.cs")));
        await Send(new { type = "apply", id = changes[1]!.Value<string>("id") });
        Assert.Contains("src/Calc.cs has changed since the proposal was made.", ide.Asked);
        Assert.Equal(["failed", "applied"], State()["proposal"]!["changes"]!.Select(c => c.Value<string>("status")));
    }

    [Fact]
    public async Task Accepts_automatically_saves_and_runs_the_check()
    {
        (settings.ProposalMode, settings.SaveAfterApply, settings.CheckAfterApply, settings.CheckCommand) = ("auto", true, true, "echo broken& exit 1");
        server.Propose = _ => new Proposal("", [new Change("src/Calc.cs", "modify", Better, "")], 5);
        await ProposeAsync();
        Assert.Equal(Better.Replace("\n", "\r\n"), File.ReadAllText(calc));
        var check = State()["history"]!.Last!;
        Assert.Equal(("check", 1), (check.Value<string>("kind"), check.Value<int>("exitCode")));
        settings.CheckAfterApply = false;
        await Send(new { type = "fixCheck", id = check.Value<string>("id") });
        Assert.Contains("broken", server.Proposed.Last().Instruction);
    }

    [Fact]
    public async Task Reviews_the_uncommitted_changes_and_goes_to_a_finding()
    {
        Directory.Delete(temp.Full(".git"));
        await temp.CommitAsync();
        temp.Write("src/Calc.cs", Calc + "// new\r\n");
        await Send(new { type = "mode", mode = "review" });
        await Send(new { type = "send", text = "" });
        var review = State()["history"]!.Last!;
        Assert.Equal("review", review.Value<string>("kind"));
        await Send(new { type = "finding", id = review.Value<string>("id"), index = 0 });
        Assert.Equal(1, ide.Shown);
    }

    [Fact]
    public async Task Does_not_write_over_a_file_it_never_read()
    {
        server.Propose = _ => new Proposal("", [new Change("README.md", "create", "gone\n", "")], 5);
        await ProposeAsync();
        Assert.StartsWith("The model wanted to replace README.md", State()["history"]!.Last!.Value<string>("text"));
        Assert.Equal("# Demo\n", File.ReadAllText(temp.Full("README.md")));
    }

    [Fact]
    public async Task The_change_is_seen_while_it_is_written_and_gives_way_to_the_proposal()
    {
        server.Written.AddRange(["SUMMARY:\nIt adds.", "SUMMARY:\nIt adds.\n=== FILE: a.cs ===\nnew"]);
        var seen = "";
        server.Told = () => seen = State()["history"]!.Last!.Value<string>("text")!;
        await ProposeAsync();
        Assert.Equal("It adds.\n\n- `a.cs`\n\n```\nnew\n```", seen);
        Assert.Equal("proposal", State()["history"]!.Last!.Value<string>("kind"));
        Assert.Equal(2, State()["history"]!.Count());
    }

    [Fact]
    public async Task Each_chat_has_its_own_changes_in_the_files()
    {
        server.Propose = _ => new Proposal("one", [new Change("src/Calc.cs", "modify", Better, "")], 5);
        await ProposeAsync();
        var first = Panel.History.Current.Id;
        await Send(new { type = "newConversation" });
        Assert.Equal(Calc, ide.Open[calc]);
        await Send(new { type = "mode", mode = "ask" });
        await Send(new { type = "send", text = "And this?" });
        Assert.Equal(Workspace.Normalize(Calc), Workspace.Normalize(server.Asked.Last().Files.Single().Content));
        await Send(new { type = "openConversation", id = first });
        Assert.Equal(2, Panel.Previews.HunksOf(calc).Count);
        // The model reads the project, not what is only proposed.
        await Send(new { type = "send", text = "What does it do?" });
        Assert.DoesNotContain("a + b", server.Asked.Last().Files.Single().Content);
    }

    [Fact]
    public async Task Undoes_a_round_after_restarting_and_keeps_what_came_later()
    {
        settings.ProposalMode = "auto";
        var before = string.Concat(Enumerable.Range(1, 12).Select(i => $"line {i}\n"));
        var notes = temp.Write("notes.txt", before);
        ide.OpenFile(notes);
        server.Propose = _ => new Proposal("", [new Change("notes.txt", "modify", before.Replace("line 2\n", "two\n"), "")], 5);
        await ProposeAsync();
        ide.Open[notes] = ide.Open[notes].Replace("line 11\n", "mine\n");
        Restart();
        var round = State()["history"]!.Last!;
        Assert.True(round.Value<bool>("undo"));
        await Send(new { type = "undoRound", id = round.Value<string>("id") });
        Assert.Equal(before.Replace("line 11\n", "mine\n"), ide.Open[notes]);
        Assert.False(State()["history"]![1]!.Value<bool>("undo"));
    }

    [Fact]
    public async Task Fixes_a_finding_and_then_the_rest()
    {
        Directory.Delete(temp.Full(".git"));
        await temp.CommitAsync();
        temp.Write("src/Calc.cs", Calc + "// new\r\n");
        server.Findings = [new Finding("src/Calc.cs", 2, "warning", "First"), new Finding("README.md", 1, "info", "Second"), new Finding("src/Calc.cs", 3, "info", "Third")];
        await Send(new { type = "mode", mode = "review" });
        await Send(new { type = "send", text = "" });
        var id = State()["history"]!.Last!.Value<string>("id");
        await Send(new { type = "fixFindings", id, index = 1 });
        var request = server.Proposed.Single();
        Assert.Equal(("fix", "README.md"), (request.Kind, request.Files.Single().Path));
        Assert.Contains("- README.md:1 (info): Second", request.Instruction);
        await Send(new { type = "fixFindings", id });
        Assert.DoesNotContain("Second", server.Proposed.Last().Instruction.Split(["Earlier"], StringSplitOptions.None)[0]);
        Assert.Contains("Third", server.Proposed.Last().Instruction);
        Assert.Equal([1, 0, 2], State()["history"]![1]!["asked"]!.Select(i => (int)i));
        await Send(new { type = "fixFindings", id });
        Assert.Equal(2, server.Proposed.Count);
    }

    [Fact]
    public async Task Shows_the_output_of_the_check_while_it_runs()
    {
        settings.CheckCommand = "echo first& ping -n 3 127.0.0.1 >nul& echo last";
        await Send(new { type = "connect" });
        var running = Send(new { type = "runCheck" });
        var live = false;
        while (!running.IsCompleted)
        {
            live |= State()["history"]!.Last is { } last && last.Value<bool?>("streaming") == true && last.Value<string>("output") == "first";
            await Task.Delay(20);
        }
        await running;
        Assert.True(live);
        var done = State()["history"]!.Last!;
        Assert.Contains("last", done.Value<string>("output"));
        Assert.Null(done["streaming"]);
    }

    [Fact]
    public async Task Shows_the_delicate_files_first_and_learns_from_the_corrections()
    {
        await Send(new { type = "connect" });
        for (var i = 1; i <= 2; i++)
        {
            var folder = $"fix{i}";
            server.Propose = _ => new Proposal("Adds",
                [new Change($"{folder}/a.txt", "create", "text\n", ""), new Change($"{folder}/Login.cs", "create", "var total = 1;\n", ""), new Change($"{folder}/Shop.cs", "create", "var total = 1;\n", "")], 5);
            await Send(new { type = "newConversation" });
            await ProposeAsync();
            var changes = State()["proposal"]!["changes"]!;
            Assert.Equal([$"{folder}/Login.cs", $"{folder}/Shop.cs", $"{folder}/a.txt"], changes.Select(c => c.Value<string>("path")));
            Assert.Equal("security", changes[0]!["risk"]!.Value<string>("reason"));
            await Panel.Proposals.ApplyAllAsync();
            foreach (var name in new[] { "Login.cs", "Shop.cs" })
            {
                var path = temp.Full($"{folder}/{name}");
                ide.Type(path, ide.Open[path].Replace("var", "int"));
                await ide.SaveAsync(path);
            }
        }
        Assert.Equal(4, State()["lesson"]!.Value<int>("times"));
        await Send(new { type = "lesson", value = true });
        Assert.Null(State()["lesson"]?.Value<string>("from"));
        Assert.Contains("- Write `int` instead of `var`.", ProjectNotes.Read(temp.Path));
    }

    [Fact]
    public async Task A_build_that_fails_is_explained_or_fixed_once()
    {
        await Send(new { type = "connect" });
        void Fail() => Panel.Context.BuildFailed(new FailedCommand("Build", 1, "error CS0000", DateTime.UtcNow));
        Fail();
        Assert.True(State()["failure"]!.Value<bool>("help"));
        await Send(new { type = "explainFailure" });
        Assert.Equal(("ask", "Explain why Build fails and how to fix it."), (Panel.History.All[0].Mode, Panel.History.All[0].Text));
        Assert.Contains("error CS0000", server.Asked.Last().Question);
        Assert.Null(State()["failure"]);
        Fail();
        Panel.Settings.FailureHelp = "off";
        Assert.False(State()["failure"]!.Value<bool>("help"));
        await Send(new { type = "dismissFailure" });
        Assert.Null(State()["failure"]);
    }
}
