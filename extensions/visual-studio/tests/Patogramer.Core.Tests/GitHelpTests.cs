namespace Patogramer.Core.Tests;

/// <summary>What Git knows, for the model: both sides of a conflict and the history of some lines.</summary>
public sealed class GitHelpTests : IDisposable
{
    private const string Marked = "a\n<<<<<<< HEAD\nours\n||||||| base\nwas\n=======\ntheirs\n>>>>>>> other\nb\n";
    private readonly TempFolder temp = new();

    public void Dispose() => temp.Dispose();

    private Task<string> GitAsync(params string[] arguments) => Git.RunAsync(temp.Path, default, arguments);

    private async Task CommitAsync(string message, string path, string text)
    {
        temp.Write(path, text);
        await GitAsync("add", "-A");
        await GitAsync("-c", "user.name=t", "-c", "user.email=private@example.com", "commit", "-qm", message);
    }

    [Fact]
    public void Finds_the_marks_of_a_conflict_and_only_those()
    {
        Assert.Equal([1], Conflicts.In(Marked));
        Assert.Equal([1, 10], Conflicts.In(Marked.Replace("\n", "\r\n") + Marked));
        Assert.Empty(Conflicts.In("Title\n=======\ntext\n"));
        Assert.Empty(Conflicts.In("<<<<<<< HEAD\nours\n"));
        Assert.True(Conflicts.HasMarks("ours\n>>>>>>> other\n"));
        Assert.False(Conflicts.HasMarks("Title\n=======\n"));
        Assert.Equal("a\nours\ntheirs\nb\n", Conflicts.KeepBoth(Marked));
        Assert.Equal("Title\n=======\n", Conflicts.KeepBoth("Title\n=======\n"));
    }

    [Fact]
    public async Task Tells_the_model_what_each_side_wanted()
    {
        const string file = "src/price año.cs";
        await temp.CommitAsync((file, "int vat = 21;\n"));
        var main = (await GitAsync("rev-parse", "--abbrev-ref", "HEAD")).Trim();
        await GitAsync("checkout", "-q", "-b", "other");
        await CommitAsync("Read the VAT from the settings", file, "int vat = Settings.Vat;\n");
        await GitAsync("checkout", "-q", main);
        await CommitAsync("The VAT goes down", file, "int vat = 10;\n");
        await Assert.ThrowsAsync<InvalidOperationException>(() => GitAsync("-c", "user.name=t", "-c", "user.email=t@t", "merge", "other"));
        Assert.Equal([file], await Conflicts.FilesAsync(temp.Path, default));
        var text = Workspace.Normalize(await Conflicts.TextAsync(temp.Path, [file], 13_000, default));
        Assert.Contains("(before >>>>>>>) is the branch that is being merged into it", text);
        Assert.Matches(@"the upper side\. Its commits:\n\w+ [\d-]+ The VAT goes down\nWhat it changed:\n@@[\s\S]*-int vat = 21;\n\+int vat = 10;", text);
        Assert.Matches(@"the lower side\. Its commits:\n\w+ [\d-]+ Read the VAT from the settings\nWhat it changed:\n@@[\s\S]*\+int vat = Settings\.Vat;", text);
        Assert.DoesNotContain("private@example", text);
        Assert.DoesNotContain("the lower side.", await Conflicts.TextAsync(temp.Path, [".env"], 13_000, default));
    }

    [Fact]
    public async Task Tells_the_history_of_some_lines()
    {
        Assert.Equal((2, 3, false), LineHistory.Before("a\nb\nc\nd\n", "new\nnew\na\nb\nc\nd\n", 4, 5));
        Assert.Equal((2, 4, true), LineHistory.Before("a\nb\nc\nd\n", "a\nb\nX\nd\n", 2, 4));
        Assert.Null(LineHistory.Before("a\nb\n", "a\nX\nY\nb\n", 2, 3));

        await temp.CommitAsync(("sub/a.cs", "// one\nint limit = 5;\n// end\n"));
        await CommitAsync("Raise the limit\n\nThe warehouse asked for it.", "sub/a.cs", "// one\nint limit = 50;\n// end\n");
        await CommitAsync("Another thing", "sub/a.cs", "// uno\nint limit = 50;\n// end\n");
        const string now = "// not committed\r\n// uno\r\nint limit = 50;\r\n// end\r\n";
        var text = await LineHistory.TextAsync(temp.Path, "sub/a.cs", now, 3, 3, 13_000, default);
        Assert.Matches(@"Commit \w+ [\d-]+\nRaise the limit\n\nThe warehouse asked for it\.\n@@[\s\S]*-int limit = 5;\n\+int limit = 50;[\s\S]*Commit \w+ [\d-]+\nx\n", Workspace.Normalize(text!));
        Assert.DoesNotContain("Another thing", text);
        Assert.DoesNotContain("private@example", text);
        Assert.Contains("not committed yet", await LineHistory.TextAsync(temp.Path, "sub/a.cs", now, 1, 3, 13_000, default));
        Assert.Null(await LineHistory.TextAsync(temp.Path, "sub/a.cs", now, 1, 1, 13_000, default));
        temp.Write("new.cs", "x\n");
        Assert.Null(await LineHistory.TextAsync(temp.Path, "new.cs", "x\n", 1, 1, 13_000, default));
    }
}
