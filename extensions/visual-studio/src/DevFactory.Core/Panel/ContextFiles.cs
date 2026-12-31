using System.Text.RegularExpressions;

namespace DevFactory.Core;

public sealed record ContextFile(string Full, string Relative, string Root);

/// <param name="Active">The open file, if it is sent (relative).</param>
public sealed record ReadContext(string Root, string? Active, IReadOnlyList<SourceFile> Files, Selection? Selection, IReadOnlyList<Problem> Problems);

/// <summary>
/// What goes with a message: the open file and its selection, the files added to the context, related files,
/// the errors of the Error List and the last build that failed.
/// </summary>
public sealed class ContextFiles(Controller host)
{
    private const int MaxRelated = 4;
    private static readonly TimeSpan FailureLife = TimeSpan.FromMinutes(30);
    private static readonly TimeSpan ListLife = TimeSpan.FromSeconds(20);
    private readonly HashSet<string> secretsAllowed = new(StringComparer.OrdinalIgnoreCase);
    private List<ContextFile> files = [];
    private FailedCommand? failure;

    /// <summary>The last build, whether it failed or not.</summary>
    private FailedCommand? latest;
    private (string Folder, DateTime Time, List<string> Files)? listed;

    private IIde Ide => host.Ide;

    public IReadOnlyList<ContextFile> Added => files;

    public bool IncludeActive { get; set; } = true;

    public bool IncludeRelated { get; set; } = host.Settings.IncludeRelatedFiles;

    /// <summary>Send the last failed build with the next message (until it is sent once).</summary>
    public bool IncludeFailure { get; set; } = true;

    /// <summary>The open file, if there is one.</summary>
    public ContextFile? ActiveFile()
    {
        if (Ide.Active is not { } editor)
        {
            return null;
        }
        var root = RootFor(editor.Path);
        return new ContextFile(editor.Path, Workspace.ToRelative(root, editor.Path), root);
    }

    /// <summary>The repository the next message is about: the open file's, else the one of the added files.</summary>
    public string? Root => (IncludeActive ? ActiveFile()?.Root : null) ?? files.FirstOrDefault()?.Root;

    public string RootFor(string full) => Workspace.FindRoot(full, Ide.WorkspaceFolder);

    /// <summary>The repository to work on when no message says it: also the open file left out, or the solution.</summary>
    public string? AnyRoot => Root ?? ActiveFile()?.Root ?? (Ide.WorkspaceFolder is { } folder ? Workspace.FindRoot(folder) : null);

    /// <summary>The files to send, the open one first. Added files of another repository are left out.</summary>
    private List<ContextFile> Items()
    {
        var active = IncludeActive ? ActiveFile() : null;
        var root = active?.Root ?? files.FirstOrDefault()?.Root;
        var added = files.Where(f => Workspace.SamePath(f.Root, root!) && !(active is not null && Workspace.SamePath(f.Full, active.Full)));
        return active is null ? added.ToList() : [active, .. added];
    }

    /// <summary>What the user message shows as attached.</summary>
    public List<string> Names() => Items().Select(f => f.Relative).ToList();

    public void Reset()
    {
        files = [];
        listed = null;
        failure = null;
        latest = null;
        IncludeActive = true;
    }

    // --- What a message can bring by naming it ----------------------------------------------------------
    /// <summary>The names, in the panel's language and in English: "@changes". They are read when the message is sent.</summary>
    private static IReadOnlyList<(string Id, string Label, string Detail)> Specials() =>
    [
        ("changes", T("changes"), T("What you have not committed yet")),
        ("build", T("build"), T("The last build and its output")),
        ("errors", T("errors"), T("The errors and warnings of the whole project")),
    ];

    private static List<string> NamedIn(string text)
    {
        var words = new HashSet<string>(
            Regex.Matches(text, @"(?:^|\s)@(\p{L}+)(?![\p{L}\p{N}_./\\-])").Cast<Match>().Select(m => m.Groups[1].Value), StringComparer.CurrentCultureIgnoreCase);
        return Specials().Where(s => words.Contains(s.Id) || words.Contains(s.Label)).Select(s => s.Id).ToList();
    }

    /// <summary>The message brings something of its own, so it needs no file.</summary>
    public static bool NamesSomething(string text) => NamedIn(text).Count > 0;

    /// <summary>What the message brings by naming it.</summary>
    public async Task<IReadOnlyList<string>> NamedAsync(string text, string root, CancellationToken ct)
    {
        var found = new List<string>();
        foreach (var id in NamedIn(text))
        {
            found.Add(id switch
            {
                not "build" when root.Length == 0 => "The developer has no project open.",
                "changes" => await ChangesAsync(root, ct),
                "build" => latest is null ? "Nothing is known of the build: there has been none since Visual Studio was opened." : ContextText.LastBuild(latest),
                _ => await AllProblemsAsync(root),
            });
        }
        return found;
    }

    private static async Task<string> ChangesAsync(string root, CancellationToken ct)
    {
        try
        {
            return ContextText.Changes(await Git.DiffAsync(root, ct, int.MaxValue));
        }
        catch (Exception ex) when (!ct.IsCancellationRequested)
        {
            return $"The changes not committed yet could not be read: {ex.Message}"; // no commits, or not a repository
        }
    }

    private async Task<string> AllProblemsAsync(string root)
    {
        var problems = (await Ide.ProblemsAsync(null)).Where(p => Workspace.IsInside(root, p.Path))
            .Select(p => p with { Path = Workspace.ToRelative(root, p.Path) }).OrderByDescending(p => p.IsError).ToList();
        return problems.Count > 0 ? ContextText.Problems(problems, "in the project") : "The IDE shows no errors or warnings.";
    }

    // --- Adding files -------------------------------------------------------------------------------------
    /// <summary>Adds files, and all those of the folders.</summary>
    public async Task AddAsync(IReadOnlyList<string> paths)
    {
        var all = paths.Any(Directory.Exists) ? await ListAsync() : [];
        Add(paths.SelectMany(p => Directory.Exists(p) ? all.Where(f => Workspace.IsInside(p, f) && Workspace.IsText(f)) : [p]).ToList());
    }

    /// <summary>Adds files to the context; <paramref name="replace"/> makes them the whole context (the file picker).</summary>
    public void Add(IEnumerable<string> paths, bool replace = false)
    {
        if (replace)
        {
            files = [];
        }
        var added = 0;
        var status = "";
        foreach (var path in paths)
        {
            if (!File.Exists(path))
            {
                continue; // what is not a file
            }
            var full = Path.GetFullPath(path);
            var root = RootFor(full);
            if (Root is { } current && !Workspace.SamePath(root, current))
            {
                status = T("{0} is in another repository: it was not added.", Path.GetFileName(full));
                continue;
            }
            if (files.Any(f => Workspace.SamePath(f.Full, full)))
            {
                continue;
            }
            if (files.Count >= Workspace.MaxFiles)
            {
                status = T("At most {0} files in the context.", Workspace.MaxFiles);
                break;
            }
            var relative = Workspace.ToRelative(root, full);
            if (!Workspace.IsText(full))
            {
                status = T("{0} does not look like a text file, or it is too large.", relative);
                continue;
            }
            files.Add(new ContextFile(full, relative, root));
            added++;
        }
        if (added > 0 && status.Length == 0)
        {
            status = T("{0} file(s) in the context.", files.Count);
        }
        if (status.Length > 0)
        {
            host.Tasks.Say(status);
        }
        host.Notify();
    }

    public void Remove(string relative)
    {
        files = files.Where(f => f.Relative != relative).ToList();
        host.Notify();
    }

    public void BuildFailed(FailedCommand failed)
    {
        failure = latest = failed;
        IncludeFailure = true;
        host.Notify();
        _ = host.Shortcuts.BuildFailedAsync();
    }

    public void BuildPassed(FailedCommand? passed = null)
    {
        latest = passed ?? latest;
        if (failure is not null)
        {
            failure = null;
            host.Notify();
        }
    }

    /// <summary>The failed build, to ask about it or to forget it: it does not go with the next message.</summary>
    public FailedCommand? TakeFailure()
    {
        var pending = PendingFailure();
        failure = null;
        return pending;
    }

    public FailedCommand? PendingFailure() => failure is not null && DateTime.UtcNow - failure.Time < FailureLife ? failure : null;

    /// <summary>The extra context for a message: problems and the last failed build (sent once).</summary>
    public IEnumerable<string> Extras(IReadOnlyList<Problem> problems)
    {
        var extras = new List<string> { ContextText.Problems(problems) };
        if (IncludeFailure && PendingFailure() is { } failed)
        {
            extras.Add(ContextText.BuildFailed(failed));
            failure = null;
        }
        return extras;
    }

    private string? ListFolder => Ide.WorkspaceFolder ?? AnyRoot;

    private async Task<List<string>> ListAsync()
    {
        if (ListFolder is not { } folder)
        {
            return [];
        }
        if (listed is not { } known || known.Folder != folder || DateTime.UtcNow - known.Time > ListLife)
        {
            listed = known = (folder, DateTime.UtcNow, await Task.Run(() => Workspace.ListFiles(folder)));
        }
        return known.Files;
    }

    private string ShortFolder(string full)
    {
        var folder = Path.GetDirectoryName(full)!;
        return ListFolder is { } root && Workspace.IsInside(root, full) && !Workspace.SamePath(root, folder) && !Workspace.SamePath(folder, root.TrimEnd('\\'))
            ? Workspace.ToRelative(root, folder)
            : ListFolder is { } same && Workspace.SamePath(same.TrimEnd('\\'), folder) ? "" : folder;
    }

    /// <summary>Picks several files at once, from the open ones and the solution's folder (what is ticked is the context).</summary>
    public async Task PickAsync()
    {
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        IEnumerable<PickItem> Section(string title, IEnumerable<string> paths, bool picked = false) =>
            paths.Where(seen.Add).Select(p => new PickItem(p, Path.GetFileName(p), ShortFolder(p), title, picked)).ToList();
        var found = await ListAsync();
        List<PickItem> items =
        [
            .. Section(T("In the context"), files.Select(f => f.Full), true),
            .. Section(T("Open files"), Ide.OpenFiles()),
            .. Section(T("Solution folder"), found),
        ];
        var picked = await Ide.PickManyAsync(T("Files for Patogramer"), T("Type to search; Space ticks a file. What is ticked is sent with your message."), items);
        if (picked is not null)
        {
            Add(picked, replace: true);
        }
    }

    /// <summary>The folders whose path has this text, the shortest first.</summary>
    private IEnumerable<Mention> Folders(IEnumerable<string> paths, string query, int max)
    {
        if (ListFolder?.TrimEnd('\\') is not { } root)
        {
            return [];
        }
        var found = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var path in paths)
        {
            for (var folder = Path.GetDirectoryName(path); folder is not null && folder.Length > root.Length && found.Add(folder); folder = Path.GetDirectoryName(folder))
            {
                // each folder above it, until one that was already seen
            }
        }
        return found.Select(full => (Full: full, Name: $"{Workspace.ToRelative(root, full)}/")).Where(f => f.Name.ToLowerInvariant().Contains(query))
            .OrderBy(f => f.Name.Length).Take(max).Select(f => new Mention("folder", f.Name, T("folder"), f.Full)).ToList();
    }

    /// <summary>What matches what follows an @ in the message box: changes, build and errors, files, folders and symbols.</summary>
    public async Task<IReadOnlyList<Mention>> SuggestAsync(string query, int max = 8)
    {
        var q = query.ToLowerInvariant();
        int Rank(string name) => name == q ? 0 : name.StartsWith(q, StringComparison.Ordinal) ? 1 : name.Contains(q) ? 2 : 3;
        bool Starts(string name) => name.StartsWith(query, StringComparison.CurrentCultureIgnoreCase);
        var special = Specials().Where(s => Starts(s.Id) || Starts(s.Label)).Select(s => new Mention("special", s.Label, s.Detail, ""));
        var listing = await ListAsync();
        var folders = q.Length > 0 ? Folders(listing, q, 3).ToList() : [];
        var files = listing
            .Select(path => (Path: path, Name: Path.GetFileName(path).ToLowerInvariant()))
            .Where(f => q.Length == 0 || Rank(f.Name) < 3)
            .OrderBy(f => Rank(f.Name)).ThenBy(f => f.Name.Length)
            .Take(max - folders.Count)
            .Select(f => new Mention("file", Path.GetFileName(f.Path), ShortFolder(f.Path), f.Path));
        List<Mention> mentions = [.. special, .. files, .. folders];
        if (q.Length < 2 || mentions.Count >= max)
        {
            return mentions;
        }
        using var limit = new CancellationTokenSource(1500);
        try
        {
            mentions.AddRange((await Ide.SymbolsAsync(query, max - mentions.Count, limit.Token))
                .Select(s => s with { Detail = $"{(ListFolder is { } root && Workspace.IsInside(root, s.Full) ? Workspace.ToRelative(root, s.Full) : s.Full)}:{s.Line}" }));
        }
        catch (OperationCanceledException)
        {
            // the files are enough
        }
        return mentions;
    }

    /// <summary>
    /// Files the code around the caret (or the selection) uses: where its names are defined (C# and Visual Basic),
    /// plus relative imports. Most used first.
    /// </summary>
    public async Task<List<string>> RelatedAsync(ActiveEditor editor, ContextFile active, CancellationToken ct)
    {
        var scores = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
        void Score(string full, int score)
        {
            if (!Workspace.SamePath(full, active.Full) && Workspace.IsInside(active.Root, full) && !Workspace.InSkippedFolder(full.Substring(active.Root.Length)))
            {
                var relative = Workspace.ToRelative(active.Root, full);
                scores[relative] = (scores.TryGetValue(relative, out var now) ? now : 0) + score;
            }
        }
        var text = await Ide.ReadAsync(active.Full) ?? "";
        foreach (var relative in ContextText.ImportedFiles(active.Relative, text, candidate => File.Exists(Path.Combine(active.Root, candidate))))
        {
            Score(Path.Combine(active.Root, relative), 2);
        }
        using (var limit = CancellationTokenSource.CreateLinkedTokenSource(ct))
        {
            limit.CancelAfter(2000);
            try
            {
                foreach (var full in await Ide.DefinitionsAsync(editor, limit.Token))
                {
                    Score(full, 1);
                }
            }
            catch (OperationCanceledException) when (!ct.IsCancellationRequested)
            {
                // too slow this time: without them
            }
        }
        return scores.OrderByDescending(s => s.Value).Select(s => s.Key)
            .Where(r => !Workspace.MayHoldSecrets(r) && Workspace.IsText(Path.Combine(active.Root, r))).Take(MaxRelated).ToList();
    }

    /// <summary>The files to send (open file first) and the selection, after asking about possible secrets.</summary>
    /// <param name="noneIsFine">The message can go without files: it is a question, or the model looks for them.</param>
    /// <param name="about">Only these files, whatever is open.</param>
    /// <param name="noProjectIsFine">With no files, there may be no project either: the root is then empty.</param>
    public async Task<ReadContext> ReadAsync(
        CancellationToken ct, bool noneIsFine = false, (string Root, IReadOnlyList<string> Files)? about = null, bool noProjectIsFine = false)
    {
        var editor = Ide.Active; // the developer may open another file while this is being read
        var active = IncludeActive && about is null ? ActiveFile() : null;
        var items = about is var (place0, wanted) ? wanted.Select(f => new ContextFile(Workspace.ToFull(place0, f), f, place0)).ToList() : Items();
        if (items.Count == 0 && noneIsFine && (AnyRoot ?? (noProjectIsFine ? "" : null)) is { } place)
        {
            return new ReadContext(place, null, [], null, []);
        }
        if (items.Count == 0)
        {
            throw new InvalidOperationException(T("Open a file or add some to the context (the + button, or right click → Patogramer)."));
        }
        var root = items[0].Root;
        var asked = items.Count;
        if (IncludeRelated && active is not null && editor is not null)
        {
            items.AddRange((await RelatedAsync(editor, active, ct)).Where(r => !items.Any(i => string.Equals(i.Relative, r, StringComparison.OrdinalIgnoreCase)))
                .Select(r => new ContextFile(Path.Combine(root, r), r, root)));
        }
        var read = new List<SourceFile>();
        var total = 0;
        for (var i = 0; i < Math.Min(items.Count, Workspace.MaxFiles); i++)
        {
            var item = items[i];
            if (!host.IsDemo && Workspace.MayHoldSecrets(item.Relative) && !secretsAllowed.Contains(item.Full))
            {
                if (!await Ide.ConfirmAsync(
                    T("{0} may hold secrets.", item.Relative), T("Its content would be sent to the DevFactory server and to its model."), T("Send anyway")))
                {
                    continue;
                }
                secretsAllowed.Add(item.Full);
            }
            if (await host.Previews.ReadProjectAsync(item.Full) is not { } text || (i >= asked && total + text.Length > Workspace.MaxContextChars))
            {
                continue; // gone, or a related file that does not fit
            }
            total += text.Length;
            read.Add(new SourceFile(item.Relative, text));
        }
        if (read.Count == 0)
        {
            throw new InvalidOperationException(T("There are no files left to send."));
        }
        if (total > Workspace.MaxContextChars)
        {
            throw new InvalidOperationException(T("The context has {0} characters and the limit is {1}: remove a file.", total, Workspace.MaxContextChars));
        }
        var sent = active is not null && read.Any(f => f.Path == active.Relative);
        Selection? selection = null;
        if (sent && editor is { HasSelection: true })
        {
            var last = editor.EndColumn == 0 && editor.EndLine > editor.StartLine ? editor.EndLine : editor.EndLine + 1;
            selection = new Selection(active!.Relative, Workspace.Normalize(editor.SelectedText), editor.StartLine + 1, last);
        }
        IReadOnlyList<Problem> problems = [];
        if (host.Settings.SendProblems)
        {
            problems = (await Ide.ProblemsAsync(read.Select(f => Path.Combine(root, f.Path.Replace('/', '\\'))).ToList()))
                .Select(p => p with { Path = Workspace.ToRelative(root, p.Path) }).ToList();
        }
        return new ReadContext(root, sent ? active!.Relative : null, read, selection, problems);
    }

    /// <summary>The same files as they are now (after taking a proposal out of them); those that are gone are left out.</summary>
    public async Task<List<SourceFile>> RereadAsync(string root, IReadOnlyList<SourceFile> earlier)
    {
        var now = new List<SourceFile>();
        foreach (var file in earlier)
        {
            if (await host.Previews.ReadProjectAsync(Path.Combine(root, file.Path.Replace('/', '\\'))) is { } text)
            {
                now.Add(file with { Content = text });
            }
        }
        return now;
    }

    /// <summary>The panel's view of the context.</summary>
    public object View()
    {
        var active = ActiveFile();
        var editor = Ide.Active;
        var sent = Items();
        return new
        {
            includeActive = IncludeActive,
            active = active is null ? null : new
            {
                path = active.Relative,
                selection = editor is { HasSelection: true } ? $"{editor.StartLine + 1}–{editor.EndLine + 1}" : "",
                conflicts = Conflicts.In(Ide.OpenText(active.Full) ?? "").Count,
            },
            files = files.Select(f => new
            {
                path = f.Relative,
                secret = Workspace.MayHoldSecrets(f.Relative),
                other = !sent.Any(s => Workspace.SamePath(s.Full, f.Full)), // of another repository than the open file
            }),
            size = new { chars = sent.Take(Workspace.MaxFiles).Sum(f => Ide.OpenLength(f.Full) ?? DiskLength(f.Full)), files = sent.Count, limit = Workspace.MaxContextChars },
        };
    }

    public object? FailureView() => PendingFailure() is { } failed ? new { command = failed.Command, exitCode = failed.ExitCode, include = IncludeFailure, help = host.Settings.FailureHelp != "off" } : null;

    private static int DiskLength(string path)
    {
        var info = new FileInfo(path);
        return info.Exists ? (int)Math.Min(info.Length, int.MaxValue / 100) : 0;
    }
}
