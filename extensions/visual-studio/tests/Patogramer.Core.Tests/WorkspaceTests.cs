namespace Patogramer.Core.Tests;

public class WorkspaceTests
{
    private static readonly string Root = Path.Combine(Path.GetTempPath(), "patogramer-root");

    [Theory]
    [InlineData("src/Calc.cs")]
    [InlineData("My Project/Ñandú.cs")]
    [InlineData("a\\b\\c.cs")]
    public void Relative_paths_inside_the_project_are_accepted(string path)
    {
        Assert.StartsWith(Root, Workspace.ToFull(Root, path));
    }

    [Theory]
    [InlineData("../x.cs")]
    [InlineData("a/../../x.cs")]
    [InlineData("C:/Windows/x.cs")]
    [InlineData("C:x.cs")]
    [InlineData("\\\\server\\share\\x.cs")]
    [InlineData(".git/config")]
    [InlineData("a/.GIT/hooks/pre-commit")]
    [InlineData("")]
    [InlineData(".git./config")]
    public void Paths_outside_the_project_or_in_git_are_refused(string path)
    {
        Assert.Throws<InvalidOperationException>(() => Workspace.ToFull(Root, path));
    }

    [Fact]
    public void Relative_paths_use_forward_slashes_and_stay_inside()
    {
        Assert.Equal("src/A.cs", Workspace.ToRelative(Root, Path.Combine(Root, "src", "A.cs")));
        Assert.Throws<InvalidOperationException>(() => Workspace.ToRelative(Root, Path.Combine(Path.GetTempPath(), "other.cs")));
    }

    [Fact]
    public void Line_endings_follow_the_original_file()
    {
        Assert.Equal("a\r\nb\r\n", Workspace.MatchLineEndings("a\nb\n", "x\r\ny"));
        Assert.Equal("a\nb\n", Workspace.MatchLineEndings("a\r\nb\n", "x\ny"));
    }

    [Theory]
    [InlineData(".github/workflows/ci.yml", true)]
    [InlineData("src/.env.local", true)]
    [InlineData("appsettings.Production.json", true)]
    [InlineData("src/Calc.cs", false)]
    public void Sensitive_files_are_flagged(string path, bool sensitive) => Assert.Equal(sensitive, Workspace.IsSensitive(path));

    [Fact]
    public void Root_is_the_git_folder()
    {
        using var temp = new TempFolder();
        Directory.CreateDirectory(Path.Combine(temp.Path, ".git"));
        temp.Write("src/App/App.sln", "");
        Assert.Equal(temp.Path, Workspace.FindRoot(Path.Combine(temp.Path, "src", "App", "Program.cs")));
    }

    [Fact]
    public async Task Git_diff_includes_new_files()
    {
        using var temp = new TempFolder();
        await temp.CommitAsync(("a.txt", "one\n"));
        temp.Write("a.txt", "two\n");
        temp.Write("b.txt", "new\n");
        var diff = await Git.DiffAsync(temp.Path, default);
        Assert.Contains("-one", diff);
        Assert.Contains("+two", diff);
        Assert.Contains("+++ b/b.txt", diff);
    }

    [Fact]
    public void Files_are_listed_without_build_output()
    {
        using var temp = new TempFolder();
        temp.Write("src/a.cs", "");
        temp.Write("bin/b.dll", "");
        temp.Write("node_modules/x/c.js", "");
        Assert.Equal(["a.cs"], Workspace.ListFiles(temp.Path).Select(Path.GetFileName));
    }

    [Fact]
    public void Diff_shows_changes_with_context()
    {
        var before = string.Join("\n", Enumerable.Range(1, 20).Select(i => $"line {i}")) + "\n";
        var after = before.Replace("line 10\n", "line ten\n");
        Assert.Equal((1, 1), LineDiff.Count(LineDiff.Compute(before, after)));
        Assert.Equal(
            "diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -7,7 +7,7 @@\n line 7\n line 8\n line 9\n-line 10\n+line ten\n line 11\n line 12\n line 13\n",
            LineDiff.Unified("a.txt", before, after));
    }
}

public class ProposalTests
{
    private static Proposal Proposal(params Change[] changes) => new("summary", changes, 1);

    [Fact]
    public void Refining_builds_on_the_proposal_but_measures_against_the_disk()
    {
        var conversation = new ProposalConversation("edit", [new SourceFile("A.cs", "v1\n"), new SourceFile("B.cs", "b\n")], null);
        conversation.Accept("first", Proposal(new Change("A.cs", "modify", "v2\n", "")));
        Assert.Equal("v2\n", conversation.Files.Single(f => f.Path == "A.cs").Content);

        // The second round only touches B: A keeps its first proposal, still measured against v1.
        conversation.Accept("second", Proposal(new Change("B.cs", "modify", "b2\n", ""), new Change("C.cs", "create", "c\n", "")));
        var changes = conversation.Changes.ToDictionary(c => c.Path);
        Assert.Equal(("modify", "v1\n", "v2\n"), (changes["A.cs"].Action, changes["A.cs"].Baseline, changes["A.cs"].After));
        Assert.Equal("create", changes["C.cs"].Action);
        Assert.Equal(["first", "second"], conversation.History.Select(r => r.Instruction));
        Assert.Equal(["first", "second"], conversation.Request("third").History.Select(r => r.Instruction));
    }

    [Fact]
    public void Discarding_and_applying_move_the_baseline()
    {
        var conversation = new ProposalConversation("fix", [new SourceFile("A.cs", "a\n"), new SourceFile("B.cs", "b\n")], null);
        conversation.Accept("fix", Proposal(new Change("A.cs", "modify", "a2\n", ""), new Change("B.cs", "delete", "", "")));
        var a = conversation.Changes.Single(c => c.Path == "A.cs");
        var b = conversation.Changes.Single(c => c.Path == "B.cs");

        conversation.MarkApplied(a);
        conversation.Discard(b);
        conversation.Accept("more", Proposal());

        Assert.Empty(conversation.Changes); // A is applied, B was put back
        Assert.Equal(["A.cs", "B.cs"], conversation.Files.Select(f => f.Path).OrderBy(p => p));
    }

    [Fact]
    public void Conflicts_are_detected()
    {
        var modify = new PendingChange(new Change("A.cs", "modify", "new\n", ""), "old\n");
        Assert.False(modify.Conflicts("old\r\n"));
        Assert.True(modify.Conflicts("edited by hand\n"));
        Assert.True(modify.Conflicts(null));
        var create = new PendingChange(new Change("N.cs", "create", "n\n", ""), null);
        Assert.False(create.Conflicts(null));
        Assert.True(create.Conflicts("someone made it\n"));
    }
}
