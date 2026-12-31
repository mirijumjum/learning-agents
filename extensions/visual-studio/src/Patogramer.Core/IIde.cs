namespace Patogramer.Core;

/// <summary>The file open in the editor. Lines and columns are 0-based; without a selection, start and end are the caret.</summary>
public sealed record ActiveEditor(string Path, int CaretLine, int StartLine, int StartColumn, int EndLine, int EndColumn, string SelectedText)
{
    public bool HasSelection => StartLine != EndLine || StartColumn != EndColumn;
}

/// <summary>One suggestion for an @mention: a file, a folder, a symbol (its file is what is added) or something special, such as the uncommitted changes.</summary>
/// <param name="Full">The file or folder, absolute; empty for the special ones.</param>
public sealed record Mention(string Kind, string Label, string Detail, string Full, int? Line = null);

/// <summary>One row of a list to choose from.</summary>
/// <param name="Section">A heading above the first row that has it.</param>
/// <param name="CanEdit">It has the buttons to rename and delete it.</param>
public sealed record PickItem(string Id, string Label, string Description = "", string Section = "", bool Picked = false, bool CanEdit = false);

/// <summary>A place in the code. <paramref name="Line"/> is 1-based; <paramref name="Path"/>, absolute.</summary>
/// <param name="Inside">The function it is in, when that is what matters.</param>
public sealed record CodePlace(string Path, int Line, string? Inside = null);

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

    /// <summary>The text of a file open in an editor (unsaved edits included); null if it is not open.</summary>
    string? OpenText(string path);

    /// <summary>The text as the editor has it, or the file on disk; null if it does not exist.</summary>
    Task<string?> ReadAsync(string path);

    /// <summary>The open files with unsaved changes (absolute paths).</summary>
    IReadOnlyList<SourceFile> Unsaved();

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

    /// <summary>A document changed (by anyone, Patogramer too).</summary>
    event Action<string, IReadOnlyList<TextEdit>>? DocumentChanged;

    event Action<string>? DocumentClosed;

    event Action<string>? DocumentSaved;

    // --- What Visual Studio knows about the code ------------------------------------------------------
    /// <summary>The errors and warnings of the Error List in these files (null: all of them).</summary>
    Task<IReadOnlyList<Problem>> ProblemsAsync(IReadOnlyList<string>? paths);

    /// <summary>Where a name is defined in the solution.</summary>
    Task<IReadOnlyList<CodePlace>> FindDefinitionAsync(string name, CancellationToken ct);

    /// <summary>Where the name at this line (1-based) of a file is used.</summary>
    Task<IReadOnlyList<CodePlace>> FindReferencesAsync(string path, int line, string name, CancellationToken ct);

    /// <summary>What implements or extends the name at this line (1-based) of a file.</summary>
    Task<IReadOnlyList<CodePlace>> FindImplementationsAsync(string path, int line, string name, CancellationToken ct);

    /// <summary>Where the function at this line (1-based) of a file is called or, with <paramref name="callees"/>, the functions of the solution that it calls.</summary>
    Task<IReadOnlyList<CodePlace>> FindCallsAsync(string path, int line, string name, bool callees, CancellationToken ct);

    /// <summary>What a file has inside, if it had this content. Empty if Visual Studio does not know its language.</summary>
    Task<IReadOnlyList<OutlineItem>> OutlineAsync(WantedFile file, CancellationToken ct);

    /// <summary>
    /// The errors and warnings the solution's files would have with these contents, without touching them (null
    /// content: deleted); null if Visual Studio does not analyse any of them.
    /// </summary>
    Task<IReadOnlyList<Problem>?> ProblemsWithAsync(IReadOnlyList<WantedFile> changed, CancellationToken ct);

    /// <summary>
    /// The files a rename changes, and their new content, with these files changed first; nothing is written. Null
    /// if Visual Studio cannot rename there.
    /// </summary>
    Task<IReadOnlyList<SourceFile>?> RenameAsync(IReadOnlyList<WantedFile> changed, string path, int line, string name, string newName, CancellationToken ct);

    /// <summary>The files where the names the code near the caret uses are defined, one for each use.</summary>
    Task<IReadOnlyList<string>> DefinitionsAsync(ActiveEditor editor, CancellationToken ct);

    Task<IReadOnlyList<Mention>> SymbolsAsync(string query, int max, CancellationToken ct);

    // --- Talking to the developer -----------------------------------------------------------------------
    /// <summary>A question with one button that says yes (<paramref name="action"/>) and Cancel.</summary>
    Task<bool> ConfirmAsync(string message, string detail, string action);

    /// <summary>A question with several answers and Cancel: the position of the one chosen, or null.</summary>
    Task<int?> ChooseAsync(string message, string detail, params string[] actions);

    /// <summary>Runs something long that does not stop the developer, showing how far it is and with a way to cancel it.</summary>
    /// <param name="action">Is given how to report: what it is doing and how much is done (0 to 1).</param>
    Task WithProgressAsync(string title, Func<Action<string, double>, CancellationToken, Task> action);

    /// <summary>A notice that does not interrupt, with an optional button; true if it was pressed.</summary>
    Task<bool> NoticeAsync(string message, string? action = null, bool warning = false);

    /// <summary>Whether Visual Studio is the window in use.</summary>
    bool InFront { get; }

    /// <summary>A notice of the system, seen from any other window. Pressing it brings Visual Studio and does <paramref name="open"/>.</summary>
    void SystemNotice(string message, Action open);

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

    /// <summary>Opens a document or a picture with the program that this computer has for it.</summary>
    void OpenWithItsProgram(string path);

    /// <summary>Side by side; null: that side does not exist.</summary>
    Task ShowDiffAsync(string relative, string? before, string? after, string title);

    /// <summary>A new document, not saved anywhere the developer has to clean up.</summary>
    Task OpenMarkdownAsync(string name, string text);

    void ShowGitChanges();

    void OpenSettings();

    void ShowPanel();

    bool PanelVisible { get; }
}
