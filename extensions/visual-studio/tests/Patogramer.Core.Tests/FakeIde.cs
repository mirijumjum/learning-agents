namespace Patogramer.Core.Tests;

/// <summary>An editor in memory over a real folder.</summary>
public sealed class FakeIde(string folder) : IIde
{
    public Dictionary<string, string> Open { get; } = new(StringComparer.OrdinalIgnoreCase);

    public List<string> Said { get; } = [];

    public List<string> Asked { get; } = [];

    public Func<string, bool> Answer { get; set; } = _ => true;

    public Func<IReadOnlyList<PickItem>, (PickItem, PickAction)?> Pick { get; set; } = _ => null;

    public string? Clipboard { get; private set; }

    public string? Document { get; private set; }

    public string? OpenedOutside { get; private set; }

    public void OpenWithItsProgram(string path) => OpenedOutside = path;

    public int Shown { get; private set; } = -1;

    public ActiveEditor? Active { get; set; }

    public string? WorkspaceFolder { get; set; } = folder;

    public string? Solution => null;

    public event Action<string, IReadOnlyList<TextEdit>>? DocumentChanged;

    public event Action<string>? DocumentClosed;

    public event Action<string>? DocumentSaved;

    public bool PanelVisible => true;

    public int? Choice { get; set; }

    public List<CodePlace> Places { get; } = [];

    /// <summary>What Visual Studio finds in the copy of the agent.</summary>
    public Func<IReadOnlyList<WantedFile>, IReadOnlyList<Problem>?> Analyse { get; set; } = _ => null;

    public Func<IReadOnlyList<WantedFile>, string, string, IReadOnlyList<SourceFile>?> Rename { get; set; } = (_, _, _) => null;

    public IReadOnlyList<SourceFile> Unsaved() =>
        Open.Where(o => !File.Exists(o.Key) || File.ReadAllText(o.Key) != o.Value).Select(o => new SourceFile(o.Key, o.Value)).ToList();

    public Task<IReadOnlyList<CodePlace>> FindDefinitionAsync(string name, CancellationToken ct) => Task.FromResult<IReadOnlyList<CodePlace>>(Places);

    public Task<IReadOnlyList<CodePlace>> FindReferencesAsync(string path, int line, string name, CancellationToken ct) => Task.FromResult<IReadOnlyList<CodePlace>>(Places);

    public Task<IReadOnlyList<CodePlace>> FindImplementationsAsync(string path, int line, string name, CancellationToken ct) => Task.FromResult<IReadOnlyList<CodePlace>>(Places);

    public Task<IReadOnlyList<CodePlace>> FindCallsAsync(string path, int line, string name, bool callees, CancellationToken ct) =>
        Task.FromResult<IReadOnlyList<CodePlace>>(Places.Select(p => p with { Inside = callees ? null : "Caller" }).ToList());

    /// <summary>What it says that a file has inside.</summary>
    public Func<WantedFile, IReadOnlyList<OutlineItem>> Has { get; set; } = _ => [];

    public Task<IReadOnlyList<OutlineItem>> OutlineAsync(WantedFile file, CancellationToken ct) => Task.FromResult(Has(file));

    public Task<IReadOnlyList<Problem>?> ProblemsWithAsync(IReadOnlyList<WantedFile> changed, CancellationToken ct) => Task.FromResult(Analyse(changed));

    public Task<IReadOnlyList<SourceFile>?> RenameAsync(IReadOnlyList<WantedFile> changed, string path, int line, string name, string newName, CancellationToken ct) =>
        Task.FromResult(Rename(changed, name, newName));

    public Task<int?> ChooseAsync(string message, string detail, params string[] actions)
    {
        Asked.Add(message);
        return Task.FromResult(Choice);
    }

    public Task WithProgressAsync(string title, Func<Action<string, double>, CancellationToken, Task> action) => action((text, _) => Said.Add(text), CancellationToken.None);

    public void OpenFile(string path, int line = 0, int? lastLine = null)
    {
        Open[path] = File.ReadAllText(path);
        Active = new ActiveEditor(path, line, line, 0, lastLine ?? line, 0, "");
    }

    public void Type(string path, string text, params TextEdit[] edits)
    {
        Open[path] = text;
        DocumentChanged?.Invoke(path, edits);
    }

    public void Close(string path)
    {
        Open.Remove(path);
        DocumentClosed?.Invoke(path);
    }

    public IReadOnlyList<string> OpenFiles() => Open.Keys.ToList();

    public int? OpenLength(string path) => Open.TryGetValue(path, out var text) ? text.Length : null;

    public string? OpenText(string path) => Open.TryGetValue(path, out var text) ? text : null;

    public Task<string?> ReadAsync(string path) => Task.FromResult(Open.TryGetValue(path, out var text) ? text : File.Exists(path) ? File.ReadAllText(path) : null);

    public Task CreateAsync(string path)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        File.WriteAllText(path, "");
        return Task.CompletedTask;
    }

    public Task DeleteAsync(string path)
    {
        Open.Remove(path);
        File.Delete(path);
        return Task.CompletedTask;
    }

    public Task SetTextAsync(string path, string text)
    {
        Open[path] = text;
        DocumentChanged?.Invoke(path, [new TextEdit(0, 0, 0, 0, 0)]);
        return Task.CompletedTask;
    }

    public Task ReplaceLinesAsync(string path, LineEdit edit)
    {
        var eol = Open[path].Contains("\r\n") ? "\r\n" : "\n";
        var lines = Workspace.Normalize(Open[path]).Split('\n').ToList();
        lines.RemoveRange(edit.Start, edit.End - edit.Start);
        lines.InsertRange(edit.Start, edit.Lines);
        return SetTextAsync(path, string.Join(eol, lines));
    }

    public Task<bool> SaveAsync(string path)
    {
        if (!Open.TryGetValue(path, out var text) || (File.Exists(path) && File.ReadAllText(path) == text))
        {
            return Task.FromResult(false);
        }
        File.WriteAllText(path, text);
        DocumentSaved?.Invoke(path);
        return Task.FromResult(true);
    }

    public Task ShowAsync(string path, int? line, bool focus)
    {
        Shown = line ?? 0;
        if (!Open.ContainsKey(path))
        {
            Open[path] = File.ReadAllText(path);
        }
        Active = new ActiveEditor(path, Shown, Shown, 0, Shown, 0, "");
        return Task.CompletedTask;
    }

    public Task SelectLinesAsync(string path, int first, int last)
    {
        var text = string.Join("\n", Workspace.Normalize(Open[path]).Split('\n').Skip(first).Take(last - first + 1));
        Active = new ActiveEditor(path, last, first, 0, last, text.Split('\n').Last().Length, text);
        return Task.CompletedTask;
    }

    public List<Problem> Problems { get; } = [];

    public Task<IReadOnlyList<Problem>> ProblemsAsync(IReadOnlyList<string>? paths) =>
        Task.FromResult<IReadOnlyList<Problem>>(Problems.Where(p => paths is null || paths.Contains(p.Path, StringComparer.OrdinalIgnoreCase)).ToList());

    public List<string> Definitions { get; } = [];

    public Task<IReadOnlyList<string>> DefinitionsAsync(ActiveEditor editor, CancellationToken ct) => Task.FromResult<IReadOnlyList<string>>(Definitions);

    public Task<IReadOnlyList<Mention>> SymbolsAsync(string query, int max, CancellationToken ct) => Task.FromResult<IReadOnlyList<Mention>>([]);

    public Task<bool> ConfirmAsync(string message, string detail, string action)
    {
        Asked.Add(message);
        return Task.FromResult(Answer(message));
    }

    public Task<bool> NoticeAsync(string message, string? action = null, bool warning = false)
    {
        Said.Add(message);
        return Task.FromResult(action is not null && Answer(message));
    }

    public bool InFront { get; set; } = true;

    public List<string> SystemNotices { get; } = [];

    public void SystemNotice(string message, Action open) => SystemNotices.Add(message);

    public void Announce(string message) => Said.Add(message);

    public Task<string?> InputAsync(string title, string prompt, string value, bool password = false) => Task.FromResult<string?>("Named");

    public Task<IReadOnlyList<string>?> PickManyAsync(string title, string hint, IReadOnlyList<PickItem> items) =>
        Task.FromResult<IReadOnlyList<string>?>(items.Where(i => i.Label.EndsWith(".md", StringComparison.Ordinal)).Select(i => i.Id).ToList());

    public Task<(PickItem Item, PickAction Action)?> PickOneAsync(string title, string hint, Func<string, IReadOnlyList<PickItem>> search) => Task.FromResult(Pick(search("")));

    public Task<string?> SaveAsAsync(string suggestedPath, string title) => Task.FromResult<string?>(suggestedPath);

    public void ShowInFolder(string path) => Said.Add(path);

    public void Copy(string text) => Clipboard = text;

    public void OpenBrowser(string url) => Said.Add(url);

    public Task ShowDiffAsync(string relative, string? before, string? after, string title)
    {
        Document = $"{before}|{after}";
        return Task.CompletedTask;
    }

    public Task OpenMarkdownAsync(string name, string text)
    {
        Document = text;
        return Task.CompletedTask;
    }

    public void ShowGitChanges()
    {
    }

    public void OpenSettings()
    {
    }

    public void ShowPanel()
    {
    }
}
