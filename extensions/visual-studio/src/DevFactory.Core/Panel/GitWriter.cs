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
        host.History.Add(Entry.User("commit", T("Write the commit message")));
        await host.WithBusyAsync(T("Writing the commit message…"), async ct =>
        {
            var (diff, staged) = await Git.CommitDiffAsync(RepositoryRoot(), ct);
            if (diff.Trim().Length == 0)
            {
                throw new InvalidOperationException(T("There are no changes to describe."));
            }
            var client = await host.Connection.EnsureAsync();
            var message = Git.CleanAnswer((await client.AskAsync(new AskRequest(Git.CommitPrompt, [new SourceFile(Git.DiffFile, diff)]), ct)).Answer);
            host.History.Add(Entry.Assistant("answer", $"{(staged ? T("For the staged changes:") : T("For all the uncommitted changes:"))}\n\n```\n{message}\n```"));
            host.Ide.Copy(message);
            host.Ide.ShowGitChanges();
            host.Say(T("The message is copied: paste it in Git Changes, review it and commit."));
        });
    }

    /// <summary>Writes the pull request description of the current branch against its base, as a new document.</summary>
    public async Task PullRequestAsync()
    {
        host.History.Add(Entry.User("pr", T("Write the pull request description")));
        await host.WithBusyAsync(T("Writing the pull request description…"), async ct =>
        {
            var (target, files) = await Git.BranchAsync(RepositoryRoot(), ct);
            if (files[0].Content.Trim().Length == 0)
            {
                throw new InvalidOperationException(T("This branch has no changes against {0}.", target));
            }
            var client = await host.Connection.EnsureAsync();
            var description = Git.CleanAnswer((await client.AskAsync(new AskRequest(Git.PullRequestPrompt, files), ct)).Answer);
            host.History.Add(Entry.Assistant("answer", description));
            await host.Ide.OpenMarkdownAsync("pull-request", description + "\n");
            host.Say(T("Description against {0}, in a new document: copy it into the pull request.", target));
        });
    }
}
