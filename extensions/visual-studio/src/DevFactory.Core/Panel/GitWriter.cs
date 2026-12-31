namespace DevFactory.Core;

/// <summary>Commit messages and pull request descriptions, written from the changes.</summary>
public sealed class GitWriter(Controller host)
{
    private string RepositoryRoot() =>
        (host.Context.ActiveFile()?.Root ?? host.Context.AnyRoot) is { } root && Workspace.IsRepository(root)
            ? root
            : throw new InvalidOperationException(T("Open a file of a Git repository first."));

    /// <summary>
    /// Writes the commit message for the staged changes (or all of them) and copies it: Visual Studio does not
    /// let extensions write in the box of Git Changes.
    /// </summary>
    public async Task CommitMessageAsync()
    {
        if (!host.Tasks.CanStart())
        {
            return;
        }
        host.History.Add(Entry.User("commit", T("Write the commit message")));
        await host.Tasks.RunAsync(T("Writing the commit message…"), async task =>
        {
            var root = RepositoryRoot();
            var (diff, staged) = await Git.CommitDiffAsync(root, task.Ct);
            if (diff.Trim().Length == 0)
            {
                throw new InvalidOperationException(T("There are no changes to describe."));
            }
            var client = await host.Connection.EnsureAsync();
            var (message, tokens) = await WriteAsync(client, task, root, "commit", new AskRequest(Git.CommitPrompt, [new SourceFile(Git.DiffFile, diff)]));
            Answer(task, $"{(staged ? T("For the staged changes:") : T("For all the uncommitted changes:"))}\n\n```\n{message}\n```", tokens);
            host.Ide.Copy(message);
            host.Ide.ShowGitChanges();
            task.Say(T("The message is copied: paste it in Git Changes, review it and commit."));
        });
    }

    /// <summary>Writes the pull request description of the current branch against its base, as a new document.</summary>
    public async Task PullRequestAsync()
    {
        if (!host.Tasks.CanStart())
        {
            return;
        }
        host.History.Add(Entry.User("pr", T("Write the pull request description")));
        await host.Tasks.RunAsync(T("Writing the pull request description…"), async task =>
        {
            var root = RepositoryRoot();
            var (target, files) = await Git.BranchAsync(root, task.Ct);
            if (files[0].Content.Trim().Length == 0)
            {
                throw new InvalidOperationException(T("This branch has no changes against {0}.", target));
            }
            var client = await host.Connection.EnsureAsync();
            var (description, tokens) = await WriteAsync(client, task, root, "pr", new AskRequest(Git.PullRequestPrompt, files));
            Answer(task, description, tokens);
            await host.Ide.OpenMarkdownAsync("pull-request", description + "\n");
            task.Say(T("Description against {0}, in a new document: copy it into the pull request.", target));
        });
    }

    /// <param name="activity">What it is for: the server counts its tokens as that.</param>
    private static async Task<(string Text, int Tokens)> WriteAsync(IDevFactoryApi client, ChatTask task, string root, string activity, AskRequest request)
    {
        var reply = await client.AskAsync(request with { Activity = activity, Project = await Git.ProjectNameAsync(root) }, task.Ct);
        task.Spent(reply.Tokens);
        return (Git.CleanAnswer(reply.Answer), reply.Tokens);
    }

    private static void Answer(ChatTask task, string text, int tokens)
    {
        var entry = Entry.Assistant("answer", text);
        entry.Tokens = tokens > 0 ? tokens : null;
        task.Reply(entry);
    }
}
