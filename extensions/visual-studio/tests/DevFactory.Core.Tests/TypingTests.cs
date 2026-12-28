namespace DevFactory.Core.Tests;

/// <summary>The suggestions while typing, and what helps to decide on the changes: risk, usual cost, habits and related tests.</summary>
public sealed class TypingTests : IDisposable
{
    private static readonly DateTime Start = new(2026, 12, 28, 10, 0, 0);
    private readonly TempFolder temp = new();

    public void Dispose() => temp.Dispose();

    private static DateTime At(int minutes) => Start.AddMinutes(minutes);

    [Fact]
    public void The_piece_of_each_file_that_shares_names_goes_with_the_code()
    {
        var filler = string.Join("\n", Enumerable.Range(0, 80).Select(i => $"var other{i} = {i};"));
        var found = Snippets.Best("var cart = new ShoppingCart();\ncart.ApplyDiscount(",
            [new SourceFile("None.cs", filler), new SourceFile("Cart.cs", $"{filler}\nclass ShoppingCart\n{{\n    void ApplyDiscount(int rate) {{ }}\n}}\n")]);
        var snippet = Assert.Single(found);
        Assert.Equal("Cart.cs", snippet.Path);
        Assert.Contains("ApplyDiscount(int rate)", snippet.Text);
        Assert.True(snippet.Text.Length <= 1800);
        Assert.Empty(Snippets.Best("return this;", [new SourceFile("a.cs", "return this;")]));
    }

    [Fact]
    public void The_latest_edits_are_known_the_nearest_to_the_caret_last()
    {
        var edits = new RecentEdits();
        edits.Look("a", "one\ntwo\nthree\nfour\n", At(0));
        edits.Look("b", "x\n", At(0));
        edits.Changed("b", "y\n", At(1));
        edits.Changed("a", "ONE\r\ntwo\r\nthree\r\nFOUR\r\n", At(1));
        Assert.Equal([new RecentEdit("b", "x", "y"), new RecentEdit("a", "four", "FOUR"), new RecentEdit("a", "one", "ONE")], edits.List("a", 0, At(1)));
        Assert.Equal("FOUR", edits.List("a", 3, At(1)).Last().After);
        Assert.Empty(edits.List("a", 0, At(10))); // long ago
        edits.Changed("a", "ONE\ntwo\n3\nFOUR\n", At(10));
        Assert.Equal("3", Assert.Single(edits.List("a", 0, At(10))).After);
        edits.Changed("a", string.Concat(Enumerable.Repeat("pasted\n", 50)), At(10));
        Assert.Empty(edits.List("a", 0, At(10)));
        edits.Forget("a");
        Assert.False(edits.Knows("a"));
    }

    [Fact]
    public void Suggestions_are_counted_by_day_and_can_be_paused()
    {
        var log = new SuggestionLog(new Memory(temp.Full("memory.json")));
        log.Count(new SuggestionCounts(Shown: 3), new DateTime(2026, 12, 22));
        log.Count(new SuggestionCounts(Shown: 9), new DateTime(2026, 12, 21));
        log.Count(new SuggestionCounts(Shown: 1), Start);
        log.Count(new SuggestionCounts(Accepted: 1, Tokens: 5), Start);
        Assert.Equal(new SuggestionCounts(4, 1, 0, 0, 5), log.Week(Start));
        Assert.Null(log.Paused(Start));
        log.Pause(true, Start);
        Assert.Equal(At(60), log.Paused(At(1)));
        Assert.Null(log.Paused(At(61)));
    }

    [Fact]
    public async Task The_demo_suggests_the_next_place_of_a_word_that_was_changed()
    {
        using var demo = new DemoClient(0, 0);
        const string Text = "F(cost)\nprice + 1\nprices\nprice";
        RecentEdit[] edits = [new("a", "F(price)", "F(cost)")];
        var next = await demo.NextEditAsync(new NextEditRequest("a", Text, 0, edits), default);
        Assert.Equal((1, "price + 1", "cost + 1"), (next.Line, next.Old!.Single(), next.New!.Single()));
        Assert.Equal(3, (await demo.NextEditAsync(new NextEditRequest("a", Text, 2, edits), default)).Line);
        Assert.Null((await demo.NextEditAsync(new NextEditRequest("a", "cost", 0, edits), default)).Old);
    }

    [Theory]
    [InlineData("src/CartTests.cs", true)]
    [InlineData("tests/test_cart.py", true)]
    [InlineData("cart.test.ts", true)]
    [InlineData("TestCart.java", true)]
    [InlineData("tests/Cart.cs", true)]
    [InlineData("src/latest.ts", false)]
    [InlineData("src/Contest.cs", false)]
    [InlineData("tests/data.json", false)]
    [InlineData("tests/__init__.py", false)]
    public void Tests_are_known_by_their_name(string path, bool isTest) => Assert.Equal(isTest, RelatedTests.IsTest(path));

    [Fact]
    public void The_tests_of_a_change_are_found()
    {
        string[] files = ["src/Cart.cs", "src/Vat.cs", "src/Alone.cs", "tests/CartTests.cs", "tests/ShopTests.cs"];
        IReadOnlyList<string> Find(params string[] changed) => RelatedTests.Find(changed, files, path => path == "tests/ShopTests.cs" ? "new Vat()" : "AloneInTheDark");
        Assert.Equal(["tests/CartTests.cs"], Find("src/Cart.cs"));
        Assert.Equal(["tests/CartTests.cs", "tests/ShopTests.cs"], Find("src/Vat.cs", "README.md", "tests/CartTests.cs"));
        Assert.Empty(Find("src/Cart.cs", "src/Alone.cs")); // one has none: all of them
    }

    [Theory]
    [InlineData("dotnet test", "t/CartTests.cs t/VatTests.cs", "", "dotnet test --filter \"FullyQualifiedName~CartTests|FullyQualifiedName~VatTests\"")]
    [InlineData("python -m pytest -q", "tests/test_a.py", "", "python -m pytest -q tests/test_a.py")]
    [InlineData("go test ./...", "a/x_test.go a/y_test.go", "", "go test ./a")]
    [InlineData("npm test", "a.test.ts", "jest --ci", "npm test -- a.test.ts")]
    [InlineData("npm test", "a.test.ts", "node --test", null)]
    [InlineData("mvn -q test", "src/CartTest.java", "", "mvn -q test -Dtest=CartTest -DfailIfNoTests=false -Dsurefire.failIfNoSpecifiedTests=false")]
    [InlineData("dotnet build", "ATests.cs", "", null)]
    [InlineData("dotnet test --filter X", "ATests.cs", "", null)]
    [InlineData("python -m pytest", "-p/test_a.py", "", null)]
    [InlineData("python -m pytest && x", "test_a.py", "", null)]
    public void The_check_runs_only_some_tests_when_it_is_known_how(string command, string tests, string script, string? narrowed) =>
        Assert.Equal(narrowed, RelatedTests.Narrow(command, tests.Split(' '), script));

    [Theory]
    [InlineData("src/LoginService.cs", "a", "b", "high", "security")]
    [InlineData("src/a.cs", "x\n", "x\ndb.Run(\"DROP TABLE users\");\n", "high", "data")]
    [InlineData("src/a.cs", "x\nvar price = 1;\n", "x\nvar price = 2;\n", "high", "money")]
    [InlineData("src/a.cs", "var price = 1;\nx\n", "var price = 1;\ny\n", "normal", null)]
    [InlineData("src/a.cs", "x\n", "x\n// the password\n", "low", "comments")]
    [InlineData("src/Author.cs", "a", "b", "normal", null)]
    [InlineData("src/a.cs", "x", null, "high", "deleted")]
    [InlineData("package.json", "{}", "{ }", "high", "settings")]
    [InlineData("docs/login.md", "a", "b", "low", "docs")]
    [InlineData("tests/LoginTests.cs", "a", "b", "low", "tests")]
    public void It_says_how_closely_to_look_at_a_change(string path, string before, string? after, string level, string? reason) =>
        Assert.Equal(new Risk(level, reason), Risk.Of(path, after is null ? "delete" : "modify", before, after));

    [Fact]
    public void Delicate_changes_go_first_and_trivial_ones_last()
    {
        PendingChange Change(string path) => new(new Change(path, "modify", "b", ""), "a");
        Assert.Equal(["Login.cs", "b.cs", "d.cs", "a.md"], Risk.Sort([Change("a.md"), Change("b.cs"), Change("Login.cs"), Change("d.cs")]).Select(c => c.Path));
    }

    [Fact]
    public void What_a_task_usually_takes_comes_from_those_of_the_same_level()
    {
        var done = new List<DoneTask>();
        foreach (var tokens in new[] { 100, 5000, 200 })
        {
            Assert.Null(Estimate.From(done, "quick"));
            done = Estimate.Add(done, new DoneTask("quick", tokens, tokens / 10));
        }
        done = Estimate.Add(done, new DoneTask("quick", 300, 30));
        done = Estimate.Add(done, new DoneTask("thorough", 9_000_000, 1));
        Assert.Equal(new Estimate(4, (100, 5000), (10, 500)), Estimate.From(done, "quick"));
        done = Estimate.Add(done, new DoneTask("quick", 250, 25));
        Assert.Equal((200, 300), Estimate.From(done, "quick")!.Tokens); // the very long one no longer counts
        for (var i = 0; i < 100; i++)
        {
            done = Estimate.Add(done, new DoneTask("quick", 1, 1));
        }
        Assert.Equal(60, done.Count);
    }

    [Fact]
    public void What_is_always_corrected_is_offered_as_a_rule_once()
    {
        var habit = new Correction("var", "int");
        Assert.Equal([habit], Corrections.In("a\n", "a\nvar total = 1;\nvar b = 2;\n", "a\r\nint total = 1;\r\nvar b = 2;\r\n"));
        Assert.Empty(Corrections.In("var old = 1;\n", "var old = 1;\nx\n", "int old = 1;\nx\n")); // it did not write that line
        Assert.Empty(Corrections.In("", "var a = 1;\n", "var a = 2;\n")); // only a number
        Assert.Empty(Corrections.In("", "Foo();\n", "Bar.Baz(1);\nOther();\n")); // written again
        Corrected One(string proposal, string path) => new(proposal, path, [habit]);
        List<Corrected> all = [One("1", "a"), One("1", "b"), One("1", "c")];
        Assert.Null(Corrections.LessonIn(all, [])); // only one proposal
        all = Corrections.Keep(all, One("2", "a"));
        Assert.Equal(new Lesson("var", "int", 4), Corrections.LessonIn(all, []));
        Assert.Null(Corrections.LessonIn(all, [habit]));
        Assert.Null(Corrections.LessonIn([.. all, new Corrected("3", "a", [new Correction("int", "var")])], []));
        Assert.Equal(3, Corrections.Keep(all, new Corrected("2", "a", [])).Count);
    }
}
