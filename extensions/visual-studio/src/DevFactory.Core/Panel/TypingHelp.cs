namespace DevFactory.Core;

/// <summary>
/// What the suggestions while typing share (the code in grey and the next edit): when they may ask, what they tell the
/// model about the project, and what they have used.
/// </summary>
public sealed class TypingHelp : IDisposable
{
    private const int AroundLines = 30;
    private const int MaxOpenFiles = 6;
    private const int MaxHelpChars = 100_000;

    /// <summary>The files that the open one uses are looked for again after this.</summary>
    private static readonly TimeSpan RelatedLife = TimeSpan.FromSeconds(30);
    private readonly Controller host;
    private readonly RecentEdits edits = new();
    private DateTime restUntil;

    /// <summary>How many times in a row the server has failed.</summary>
    private int failures;

    /// <summary>The files that a document uses, looked for without making anybody wait.</summary>
    private (string Path, DateTime At, IReadOnlyList<SourceFile> Files) related = ("", default, []);

    public TypingHelp(Controller host)
    {
        this.host = host;
        Log = new SuggestionLog(host.Memory);
        host.Ide.DocumentChanged += OnChanged;
        host.Ide.DocumentClosed += edits.Forget;
    }

    public SuggestionLog Log { get; }

    public bool Available => host.Connection.Info?.Can("complete") == true;

    public bool On => host.Settings.Completions && Available && host.Connection.Client is not null && host.Connection.Who is not null;

    public void Dispose()
    {
        host.Ide.DocumentChanged -= OnChanged;
        host.Ide.DocumentClosed -= edits.Forget;
    }

    /// <summary>Who to ask about a file, or null if nothing should be suggested there now.</summary>
    /// <param name="asked">The developer asked for it, instead of just typing.</param>
    public IDevFactoryApi? ClientFor(string path, string feature, bool asked = false) =>
        On && host.Connection.Info!.Can(feature) && (asked || (DateTime.UtcNow >= restUntil && Log.Paused() is null && !host.Settings.CompletionsOffIn(path)))
            && !Workspace.MayHoldSecrets(NameOf(path)) ? host.Connection.Client : null;

    /// <summary>The path that is sent.</summary>
    public string NameOf(string path) => Workspace.ToRelative(host.Context.RootFor(path), path);

    // --- What the model is told ------------------------------------------------------------------------------
    /// <summary>The open file as it is before the developer changes it.</summary>
    public void Look()
    {
        if (On && host.Ide.Active is { } active && !edits.Knows(active.Path) && host.Ide.OpenText(active.Path) is { Length: <= Workspace.MaxFileBytes } text)
        {
            edits.Look(active.Path, text, DateTime.UtcNow);
        }
    }

    /// <summary>What the developer has just changed in the project, the latest last. Nothing of files that may hold secrets.</summary>
    public IReadOnlyList<RecentEdit> EditsAt(string path, int line)
    {
        var root = host.Context.RootFor(path);
        return edits.List(path, line, DateTime.UtcNow).Where(e => Workspace.IsInside(root, e.Path) && !Workspace.MayHoldSecrets(Workspace.ToRelative(root, e.Path)))
            .Select(e => e with { Path = Workspace.ToRelative(root, e.Path) }).ToList();
    }

    /// <summary>What helps to complete the code at a place: pieces of other files, and the latest edits.</summary>
    public (IReadOnlyList<Snippet>? Context, IReadOnlyList<RecentEdit>? Edits) ContextAt(string path, string text, int position)
    {
        if (!host.Settings.CompletionsContext)
        {
            return (null, null);
        }
        var root = host.Context.RootFor(path);
        var line = text.Take(position).Count(c => c == '\n');
        var around = string.Join("\n", text.Split('\n').Skip(line - AroundLines).Take(2 * AroundLines));
        var files = host.Ide.OpenFiles()
            .Where(f => !Workspace.SamePath(f, path) && Workspace.IsInside(root, f) && string.Equals(Path.GetExtension(f), Path.GetExtension(path), StringComparison.OrdinalIgnoreCase)
                && host.Ide.OpenLength(f) is <= MaxHelpChars)
            .Take(MaxOpenFiles).Select(f => new SourceFile(Workspace.ToRelative(root, f), host.Ide.OpenText(f) ?? "")).ToList();
        files.AddRange(RelatedTo(path, root).Where(f => !files.Any(open => Workspace.SamePath(open.Path, f.Path))).ToList());
        return (Snippets.Best(around, files.Where(f => !Workspace.MayHoldSecrets(f.Path))), EditsAt(path, line));
    }

    /// <summary>The files a document uses, as far as they are known; they are looked for again for the next time.</summary>
    private IReadOnlyList<SourceFile> RelatedTo(string path, string root)
    {
        var known = Workspace.SamePath(related.Path, path) ? related.Files : [];
        if (host.Ide.Active is { } active && Workspace.SamePath(active.Path, path) && (!Workspace.SamePath(related.Path, path) || DateTime.UtcNow - related.At > RelatedLife))
        {
            related = (path, DateTime.UtcNow, known);
            _ = FindRelatedAsync(active, root);
        }
        return known;
    }

    private async Task FindRelatedAsync(ActiveEditor editor, string root)
    {
        try
        {
            var files = new List<SourceFile>();
            foreach (var name in await host.Context.RelatedAsync(editor, new ContextFile(editor.Path, Workspace.ToRelative(root, editor.Path), root), CancellationToken.None))
            {
                if (await host.Ide.ReadAsync(Path.Combine(root, name)) is { Length: <= MaxHelpChars } text)
                {
                    files.Add(new SourceFile(name, text));
                }
            }
            if (Workspace.SamePath(related.Path, editor.Path))
            {
                related = (related.Path, related.At, files);
            }
        }
        catch (Exception)
        {
            // it goes without them
        }
    }

    private void OnChanged(string path, IReadOnlyList<TextEdit> _)
    {
        // Only what the developer types counts: not what a proposal or another tool writes.
        if (!On || host.Previews.HunksOf(path).Count > 0 || host.Ide.Active is not { } active || !Workspace.SamePath(active.Path, path)
            || host.Ide.OpenText(path) is not { Length: <= Workspace.MaxFileBytes } text)
        {
            edits.Forget(path);
            return;
        }
        edits.Changed(path, text, DateTime.UtcNow);
    }

    // --- What it uses -------------------------------------------------------------------------------------------
    /// <summary>The server has answered.</summary>
    public void Spent(int tokens)
    {
        failures = 0;
        host.Connection.Spent(tokens);
        if (tokens > 0)
        {
            Log.Count(new SuggestionCounts(Tokens: tokens));
        }
    }

    /// <summary>The server cannot, or this month's tokens are used up: no more questions for a while. A request that only got lost is not worth telling.</summary>
    public void Failed(Exception error)
    {
        var rest = Rest.After(++failures, (error as ApiException)?.Status is { } status && status != 0 ? (int)status : null);
        restUntil = DateTime.UtcNow + rest;
        if (rest >= Rest.WorthTelling)
        {
            host.Ide.Announce(T("Patogramer could not suggest code: {0}", error.Message));
        }
    }

    // --- What the developer chooses --------------------------------------------------------------------------------
    /// <summary>No suggestions for an hour, or again now.</summary>
    public void Pause(bool on)
    {
        Log.Pause(on);
        restUntil = default;
        failures = 0;
        host.Notify();
    }

    /// <summary>What the page of the panel shows. Here a language is an extension (".cs").</summary>
    public object View() => new
    {
        on = host.Settings.Completions,
        next = host.Settings.NextEdits,
        nextAvailable = host.Connection.Info?.Can("next_edit") == true,
        context = host.Settings.CompletionsContext,
        pausedUntil = Log.Paused() is { } until ? new DateTimeOffset(until).ToUnixTimeMilliseconds() : (long?)null,
        language = host.Ide.Active is { } active ? Path.GetExtension(active.Path).ToLowerInvariant() : "",
        off = host.Settings.CompletionsOffList(),
        week = Log.Week(),
    };
}
