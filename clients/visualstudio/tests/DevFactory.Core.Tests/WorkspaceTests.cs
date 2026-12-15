namespace DevFactory.Core.Tests;

public class WorkspaceTests
{
    private static readonly string Root = Path.Combine(Path.GetTempPath(), "devfactory-root");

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
        var root = Directory.CreateTempSubdirectory("devfactory-git").FullName;
        try
        {
            Directory.CreateDirectory(Path.Combine(root, ".git"));
            var nested = Directory.CreateDirectory(Path.Combine(root, "src", "App")).FullName;
            File.WriteAllText(Path.Combine(nested, "App.sln"), "");
            Assert.Equal(root, Workspace.FindRoot(Path.Combine(nested, "Program.cs")));
        }
        finally
        {
            Directory.Delete(root, true);
        }
    }

    [Fact]
    public async Task Git_diff_includes_new_files()
    {
        var root = Directory.CreateTempSubdirectory("devfactory-diff").FullName;
        try
        {
            await Workspace.GitAsync(root, ["init", "-q"], default);
            File.WriteAllText(Path.Combine(root, "a.txt"), "one\n");
            await Workspace.GitAsync(root, ["add", "."], default);
            await Workspace.GitAsync(root, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "x"], default);
            File.WriteAllText(Path.Combine(root, "a.txt"), "two\n");
            File.WriteAllText(Path.Combine(root, "b.txt"), "new\n");

            var diff = await Workspace.GitDiffAsync(root, 100_000, default);

            Assert.Contains("-one", diff);
            Assert.Contains("+two", diff);
            Assert.Contains("+++ b/b.txt", diff);
        }
        finally
        {
            foreach (var file in Directory.EnumerateFiles(root, "*", SearchOption.AllDirectories))
            {
                File.SetAttributes(file, FileAttributes.Normal);
            }
            Directory.Delete(root, true);
        }
    }

    [Fact]
    public void Diff_shows_changes_with_context()
    {
        var before = string.Join("\n", Enumerable.Range(1, 20).Select(i => $"line {i}")) + "\n";
        var after = before.Replace("line 10\n", "line ten\n");
        var lines = DiffText.Compute("a.txt", before, after);
        Assert.Equal((1, 1), DiffText.Count(lines));
        Assert.Contains(lines, l => l is { Kind: DiffLineKind.Removed, Text: "-line 10" });
        Assert.Contains(lines, l => l is { Kind: DiffLineKind.Added, Text: "+line ten" });
        Assert.DoesNotContain(lines, l => l.Text == " line 1");
        Assert.Equal(2, lines.Count(l => l.Kind == DiffLineKind.Context && l.Text.StartsWith(" line ", StringComparison.Ordinal)) / 3);
    }
}

public class ProposalTests
{
    private static Proposal Proposal(params Change[] changes) => new("summary", changes, 1);

    [Fact]
    public void Refining_builds_on_the_proposal_but_measures_against_the_disk()
    {
        var conversation = new ProposalConversation(Kinds.Edit, [new SourceFile("A.cs", "v1\n"), new SourceFile("B.cs", "b\n")], null);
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
        var conversation = new ProposalConversation(Kinds.Fix, [new SourceFile("A.cs", "a\n"), new SourceFile("B.cs", "b\n")], null);
        conversation.Accept("fix", Proposal(new Change("A.cs", "modify", "a2\n", ""), new Change("B.cs", "delete", "", "")));
        var a = conversation.Changes.Single(c => c.Path == "A.cs");
        var b = conversation.Changes.Single(c => c.Path == "B.cs");

        conversation.MarkApplied(a);
        conversation.Discard(b);
        conversation.Accept("more", Proposal());

        Assert.Empty(conversation.Changes); // A is applied, B was put back
        Assert.Equal(["A.cs", "B.cs"], conversation.Files.Select(f => f.Path).Order());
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
