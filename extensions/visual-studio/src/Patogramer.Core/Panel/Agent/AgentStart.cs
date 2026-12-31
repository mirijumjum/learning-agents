namespace Patogramer.Core;

/// <summary>What the agent starts from: a new message, or a run that stopped.</summary>
/// <param name="Proposed">Changes it goes on from: of this chat, still to be decided, or its own of an earlier time.</param>
internal sealed record AgentStart(SavedRun Run, IReadOnlyList<SourceFile> Files, IReadOnlyList<WantedFile> Proposed)
{
    /// <summary>From a new message.</summary>
    /// <param name="proposed">Changes of this chat still to be decided: the agent goes on from them.</param>
    public static AgentStart From(Question question, IReadOnlyList<WantedFile> proposed)
    {
        var context = question.Context;
        var run = new SavedRun(
            context.Root, question.Text, question.Full, context.Files.Select(f => f.Path).ToList(), context.Selection, question.Guide, context.Active, [], [], [], false);
        return new AgentStart(run, context.Files, proposed);
    }

    /// <summary>
    /// A task that stopped goes on, or goes back to one of its steps if <paramref name="instead"/> says what to do now.
    /// <paramref name="undecided"/> are its changes still to be decided in the chat; null if the chat no longer has them
    /// (Visual Studio was closed), and then those it had saved are used.
    /// </summary>
    public static async Task<AgentStart> AgainAsync(InlinePreviews previews, SavedRun saved, IReadOnlyList<WantedFile>? undecided, string? instead)
    {
        Task<string?> CurrentAsync(string path) => previews.ReadProjectAsync(Workspace.ToFull(saved.Root, path));
        var files = new List<SourceFile>();
        foreach (var name in saved.Files)
        {
            if (await CurrentAsync(name) is { } content)
            {
                files.Add(new SourceFile(name, content));
            }
        }
        var proposed = undecided?.ToList() ?? [];
        foreach (var change in undecided is null ? saved.Changes : [])
        {
            proposed.Add(new WantedFile(change.Path, (await AgentChanges.MergeAsync(await CurrentAsync(change.Path), change)).Content));
        }
        var question = AgentPrompts.GoesOnWith(saved.Question, instead);
        if (undecided is null && saved.Documents is { Count: > 0 } lost)
        {
            question += $"\n\n{AgentPrompts.MadeAgain(lost)}";
        }
        return new AgentStart(saved with { Question = question }, files, proposed);
    }
}
