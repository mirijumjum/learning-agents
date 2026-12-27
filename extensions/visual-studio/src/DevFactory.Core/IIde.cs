namespace DevFactory.Core;

/// <summary>The file open in the editor. Lines and columns are 0-based; without a selection, start and end are the caret.</summary>
public sealed record ActiveEditor(string Path, int CaretLine, int StartLine, int StartColumn, int EndLine, int EndColumn, string SelectedText)
{
    public bool HasSelection => StartLine != EndLine || StartColumn != EndColumn;
}

/// <summary>One suggestion for an @mention: a file, or a symbol (its file is what is added).</summary>
public sealed record Mention(string Kind, string Label, string Detail, string Full, int? Line = null);

/// <summary>One row of a list to choose from.</summary>
/// <param name="Section">A heading above the first row that has it.</param>
/// <param name="CanEdit">It has the buttons to rename and delete it.</param>
public sealed record PickItem(string Id, string Label, string Description = "", string Section = "", bool Picked = false, bool CanEdit = false);

public enum PickAction { Open, Rename, Delete }

/// <summary>
/// What the panel needs from Visual Studio. Everything is called on its main thread. Paths are absolute.
/// Tests have their own (FakeIde).
/// </summary>
public interface IIde
{
    /// <summary>The last file that had the focus, while it is open.</summary>
    ActiveEditor? Active { get; }

    /// <summary>The folder of the solution (or the open folder).</summary>
    string? WorkspaceFolder { get; }

    /// <summary>The solution file, if there is one.</summary>
    string? Solution { get; }

    IReadOnlyList<string> OpenFiles();

    /// <summary>The characters of a file open in an editor (unsaved edits included); null if it is not open.</summary>
    int? OpenLength(string path);

    /// <summary>The text as the editor has it, or the file on disk; null if it does not exist.</summary>
    Task<string?> ReadAsync(string path);

    // --- Changing files (undoable, unsaved) ---------------------------------------------------------
    /// <summary>Creates an empty file.</summary>
    Task CreateAsync(string path);

    /// <summary>Closes it and sends it to the Recycle Bin.</summary>
    Task DeleteAsync(string path);

    Task SetTextAsync(string path, string text);

    Task ReplaceLinesAsync(string path, LineEdit edit);

    /// <summary>Saves it if it has unsaved edits; false if there was nothing to save.</summary>
    Task<bool> SaveAsync(string path);

    /// <summary>Shows a file, with the caret at a line (0-based).</summary>
    Task ShowAsync(string path, int? line, bool focus);

    Task SelectLinesAsync(string path, int first, int last);

    /// <summary>A document changed (by anyone, DevFactory too).</summary>
    event Action<string, IReadOnlyList<TextEdit>>? DocumentChanged;

    event Action<string>? DocumentClosed;

    // --- What Visual Studio knows about the code ------------------------------------------------------
    /// <summary>The errors and warnings of the Error List in these files.</summary>
    Task<IReadOnlyList<Problem>> ProblemsAsync(IReadOnlyList<string> paths);

    /// <summary>The files where the names the code near the caret uses are defined, one for each use.</summary>
    Task<IReadOnlyList<string>> DefinitionsAsync(ActiveEditor editor, CancellationToken ct);

    Task<IReadOnlyList<Mention>> SymbolsAsync(string query, int max, CancellationToken ct);

    // --- Talking to the developer -----------------------------------------------------------------------
    /// <summary>A question with one button that says yes (<paramref name="action"/>) and Cancel.</summary>
    Task<bool> ConfirmAsync(string message, string detail, string action);

    /// <summary>A notice that does not interrupt, with an optional button; true if it was pressed.</summary>
    Task<bool> NoticeAsync(string message, string? action = null, bool warning = false);

    /// <summary>A line in the status bar (screen readers read it).</summary>
    void Announce(string message);

    /// <summary>Null if it was cancelled.</summary>
    Task<string?> InputAsync(string title, string prompt, string value, bool password = false);

    Task<IReadOnlyList<string>?> PickManyAsync(string title, string hint, IReadOnlyList<PickItem> items);

    /// <param name="search">The rows for what is typed in the search box.</param>
    Task<(PickItem Item, PickAction Action)?> PickOneAsync(string title, string hint, Func<string, IReadOnlyList<PickItem>> search);

    Task<string?> SaveAsAsync(string suggestedPath, string title);

    void ShowInFolder(string path);

    void Copy(string text);

    void OpenBrowser(string url);

    /// <summary>Side by side; null: that side does not exist.</summary>
    Task ShowDiffAsync(string relative, string? before, string? after, string title);

    /// <summary>A new document, not saved anywhere the developer has to clean up.</summary>
    Task OpenMarkdownAsync(string name, string text);

    void ShowGitChanges();

    void OpenSettings();

    void ShowPanel();
}
