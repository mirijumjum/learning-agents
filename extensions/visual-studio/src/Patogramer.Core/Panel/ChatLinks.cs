namespace Patogramer.Core;

/// <summary>The files named in the messages of the chat: which ones exist, and opening them with a click.</summary>
public sealed class ChatLinks(Controller host)
{
    /// <summary>The names found in each message, looked for once per message sent (it reads the disk).</summary>
    private readonly Dictionary<string, IReadOnlyList<string>> found = [];

    /// <summary>Files may have come and gone.</summary>
    public void Forget() => found.Clear();

    /// <summary>The repository and the attached files of the message an entry belongs to, to look up the files it names.</summary>
    private (string Root, IReadOnlyList<string> Known, Func<string, bool> Exists)? FilesOf(Entry entry)
    {
        var question = host.History.All.TakeWhile(e => e != entry).Append(entry).LastOrDefault(e => e.IsUser);
        if (((entry.Kind == "review" ? entry.Root : null) ?? question?.Root ?? host.Context.AnyRoot) is not { } root)
        {
            return null;
        }
        return (root, question?.FileNames ?? [], relative =>
        {
            try
            {
                return File.Exists(Workspace.ToFull(root, relative));
            }
            catch (Exception ex) when (ex is InvalidOperationException or ArgumentException or NotSupportedException or IOException or UnauthorizedAccessException)
            {
                return false; // not a file of the repository
            }
        });
    }

    /// <summary>The names in a message that open a file.</summary>
    public IReadOnlyList<string> Of(Entry entry)
    {
        if (found.TryGetValue(entry.Id, out var known))
        {
            return known;
        }
        var text = entry.Kind is "answer" or "agent" ? entry.Text : entry.Kind is "proposal" or "review" ? entry.Summary : null;
        var names = entry.FileNames;
        IReadOnlyList<string> links = [];
        if ((names.Count > 0 || !string.IsNullOrEmpty(text)) && FilesOf(entry) is var (_, sent, exists))
        {
            links = names.Count > 0 ? names.Where(exists).ToList() : Links.Find(text!, sent, exists);
        }
        return found[entry.Id] = links;
    }

    /// <summary>Opens a file named in a message, at its line.</summary>
    public async Task OpenAsync(string entryId, string text)
    {
        if (host.History.All.FirstOrDefault(e => e.Id == entryId) is { } entry && FilesOf(entry) is var (root, known, exists))
        {
            var link = Links.Resolve(text, known, exists) ?? throw new InvalidOperationException(T("{0} is no longer there.", text));
            await host.Ide.ShowAsync(Workspace.ToFull(root, link.Path), link.Line - 1, focus: true);
        }
    }

    /// <summary>Goes back to the file a question was about, if another one is open now.</summary>
    public async Task OpenAskedAsync(Entry question)
    {
        // It may be gone, or not be a file (the output of a command).
        if (question.FileNames.FirstOrDefault() is { } asked && host.Context.ActiveFile()?.Relative != asked && FilesOf(question) is var (root, _, exists) && exists(asked))
        {
            await host.Ide.ShowAsync(Workspace.ToFull(root, asked), null, focus: false);
            host.Context.IncludeActive = true;
        }
    }
}
