namespace DevFactory.Core.Tests;

public class PreviewModelTests
{
    private const string Original = "using System;\n\nclass Calc\n{\n    int Add(int a, int b) => a - b;\n    // keep\n    int Old() => 0;\n}\n";
    private const string Proposed = "using System;\nusing System.Linq;\n\nclass Calc\n{\n    int Add(int a, int b) => a + b;\n    // keep\n}\n";

    /// <summary>Edits the lines the way the extension edits the document.</summary>
    private static void Edit(List<string> lines, LineEdit? edit)
    {
        if (edit is not null)
        {
            lines.RemoveRange(edit.Start, edit.End - edit.Start);
            lines.InsertRange(edit.Start, edit.Lines);
        }
    }

    [Fact]
    public void Splits_the_proposal_into_added_deleted_and_modified_blocks()
    {
        var together = Assert.Single(new PreviewModel("a\nb\nc\n", "a\nB\n").Hunks);
        Assert.Equal((HunkKind.Modify, 2, 1), (together.Kind, together.OldLines.Count, together.NewLines.Count));
        var model = new PreviewModel(Original, Proposed);
        Assert.Equal([(HunkKind.Add, 1, 1), (HunkKind.Modify, 5, 1), (HunkKind.Delete, 7, 1)], model.Hunks.Select(h => (h.Kind, h.Start, h.Length)));
        foreach (var hunk in model.Hunks)
        {
            Assert.Equal(hunk.Kind == HunkKind.Delete ? hunk.OldLines : hunk.NewLines, model.PreviewLines.Skip(hunk.Start).Take(hunk.Length));
        }
    }

    [Theory]
    [InlineData(true, Proposed)]
    [InlineData(false, Original)]
    public void Accepting_everything_gives_the_proposal_and_rejecting_it_the_original(bool accept, string expected)
    {
        var model = new PreviewModel(Original, Proposed);
        var lines = model.PreviewLines.ToList();
        foreach (var hunk in model.Hunks.ToList())
        {
            Edit(lines, accept ? model.Accept(hunk.Id) : model.Reject(hunk.Id));
        }
        Assert.Equal(expected, string.Join("\n", lines) + "\n");
        Assert.True(model.Done);
    }

    [Fact]
    public void Mixed_decisions_keep_the_other_blocks_in_place()
    {
        var model = new PreviewModel(Original, Proposed);
        var lines = model.PreviewLines.ToList();
        var (add, modify, delete) = (model.Hunks[0], model.Hunks[1], model.Hunks[2]);
        Edit(lines, model.Accept(delete.Id));
        Edit(lines, model.Reject(add.Id));
        Assert.Equal(4, modify.Start);
        Assert.Equal(modify.NewLines[0], lines[modify.Start]);
        Edit(lines, model.Accept(modify.Id));
        Assert.Equal((2, 1), (model.Accepted, model.Rejected));
        Assert.Equal(Original.Replace("a - b", "a + b").Replace("    int Old() => 0;\n", ""), string.Join("\n", lines) + "\n");
    }

    [Fact]
    public void Follows_the_developers_own_edits()
    {
        var model = new PreviewModel(Original, Proposed);
        var (add, modify, delete) = (model.Hunks[0], model.Hunks[1], model.Hunks[2]);
        Assert.Empty(model.ExternalChange(new TextEdit(0, 0, 0, 0, 2)));
        Assert.Equal((3, 7, 9), (add.Start, modify.Start, delete.Start));
        Assert.Equal([modify], model.ExternalChange(new TextEdit(7, 10, 7, 12, 0)));
        model.ExternalChange(new TextEdit(5, 0, 6, 0, 0));
        Assert.Equal(8, delete.Start);
        model.ExternalChange(new TextEdit(8, 0, 8, 4, 0));
        Assert.Equal((1, 1), (model.Accepted, model.Rejected));
    }

    [Fact]
    public void Handles_new_and_emptied_files()
    {
        Assert.Equal([(HunkKind.Add, 0, 2)], new PreviewModel("", "a\nb\n").Hunks.Select(h => (h.Kind, h.Start, h.Length)));
        Assert.Equal([(HunkKind.Delete, 0, 2)], new PreviewModel("a\nb\n", "").Hunks.Select(h => (h.Kind, h.Start, h.Length)));
        Assert.Empty(new PreviewModel("same\n", "same\r\n").Hunks);
    }

    [Fact]
    public void A_settled_file_is_the_new_starting_point_and_the_open_file_goes_first()
    {
        static Proposal Of(params Change[] changes) => new("s", changes, 1);
        var conversation = new ProposalConversation("edit", [new SourceFile("Calc.cs", Original)], new Selection("Calc.cs", "a", 1, 1));
        conversation.Accept("go", Of(new Change("Calc.cs", "modify", Proposed, "")));
        // Undecided: it is still part of the proposal, after the file that is open now.
        conversation.Follow([new SourceFile("Other.cs", "x\n")], null, "Other.cs");
        var request = conversation.Request("now this one");
        Assert.Equal(["Other.cs", "Calc.cs"], request.Files.Select(f => f.Path));
        Assert.Equal(Proposed, request.Files[1].Content);
        Assert.Null(request.Selection);

        var partial = Original.Replace("a - b", "a + b");
        conversation.Settle(conversation.Changes[0], partial, true);
        conversation.Accept("next", Of());
        Assert.Empty(conversation.Changes);
        conversation.Follow([new SourceFile("Other.cs", "x\n")], null, "Other.cs");
        Assert.Equal(["Other.cs"], conversation.Request("again").Files.Select(f => f.Path));
    }
}
