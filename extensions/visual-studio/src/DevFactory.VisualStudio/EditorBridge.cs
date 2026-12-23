using DevFactory.Core;
using Microsoft.VisualStudio.Extensibility;
using Microsoft.VisualStudio.Extensibility.Editor;
using Microsoft.VisualStudio.Extensibility.Shell;
using Microsoft.VisualStudio.RpcContracts.Documents;
using Microsoft.VisualStudio.RpcContracts.OpenDocument;
using Range = Microsoft.VisualStudio.RpcContracts.Utilities.Range;

namespace DevFactory.VisualStudio;

/// <summary>What the editor had when a command ran: the file and, if any, the selected text.</summary>
internal sealed record EditorContext(string FullPath, string Text, string? SelectedText, int StartLine, int EndLine);

/// <summary>Everything that reads or changes documents in Visual Studio.</summary>
internal sealed class EditorBridge(VisualStudioExtensibility extensibility)
{
    public async Task<EditorContext?> ActiveAsync(IClientContext context, CancellationToken ct)
    {
        var view = await context.GetActiveTextViewAsync(ct);
        if (view?.FilePath is not { Length: > 0 } path)
        {
            return null;
        }
        var document = view.Document;
        var selection = view.Selection.Extent;
        string? selected = null;
        int start = 0, end = 0;
        if (!selection.IsEmpty)
        {
            selected = selection.CopyToString();
            start = document.GetLineNumberFromPosition(selection.Start) + 1;
            end = document.GetLineNumberFromPosition(Math.Max(selection.Start, selection.End - 1)) + 1;
        }
        return new EditorContext(path, document.Text.CopyToString(), selected, start, end);
    }

    /// <summary>The text of a file: from the editor if it is open (with unsaved edits), else from disk; null if missing.</summary>
    public async Task<string?> ReadAsync(string fullPath, CancellationToken ct)
    {
        var open = await OpenSnapshotAsync(fullPath, ct);
        if (open is not null)
        {
            return open.Text.CopyToString();
        }
        return File.Exists(fullPath) ? await File.ReadAllTextAsync(fullPath, ct) : null;
    }

    /// <summary>Replaces the whole text in the editor: unsaved, and Ctrl+Z undoes it.</summary>
    public async Task ReplaceAsync(string fullPath, string content, CancellationToken ct)
    {
        var document = await extensibility.Documents().OpenTextDocumentAsync(new Uri(fullPath), ct);
        var text = Workspace.MatchLineEndings(content, document.Text.CopyToString());
        await extensibility.Editor().EditAsync(
            batch => document.AsEditable(batch).Replace(new TextRange(document, 0, document.Length), text), ct);
    }

    public async Task CreateAsync(string fullPath, string content, CancellationToken ct)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(fullPath)!);
        await File.WriteAllTextAsync(fullPath, Workspace.MatchLineEndings(content, null), ct);
        await extensibility.Documents().OpenDocumentAsync(new Uri(fullPath), ct);
    }

    /// <summary>Closes it without saving and sends it to the Recycle Bin, so it can be recovered.</summary>
    public async Task DeleteAsync(string fullPath, CancellationToken ct)
    {
        var uri = new Uri(fullPath);
        if (await extensibility.Documents().GetOpenDocumentAsync(uri, ct) is not null)
        {
            await extensibility.Documents().CloseDocumentAsync(uri, SaveDocumentOption.NoSave, ct);
        }
        if (File.Exists(fullPath))
        {
            Microsoft.VisualBasic.FileIO.FileSystem.DeleteFile(
                fullPath, Microsoft.VisualBasic.FileIO.UIOption.OnlyErrorDialogs, Microsoft.VisualBasic.FileIO.RecycleOption.SendToRecycleBin);
        }
    }

    public async Task OpenAtLineAsync(string fullPath, int line, CancellationToken ct)
    {
        var zeroBased = Math.Max(0, line - 1);
        var range = new Range(zeroBased, 0, zeroBased, 0);
        await extensibility.Documents().OpenDocumentAsync(new Uri(fullPath), new OpenDocumentOptions(selection: range, ensureVisible: range), ct);
    }

    public async Task<bool> ConfirmAsync(string message, CancellationToken ct) =>
        await extensibility.Shell().ShowPromptAsync(message, PromptOptions.OKCancel, ct);

    public async Task InformAsync(string message, CancellationToken ct) =>
        await extensibility.Shell().ShowPromptAsync(message, PromptOptions.OK, ct);

    public async Task<IReadOnlyList<string>> PickFilesAsync(string? folder, CancellationToken ct)
    {
        var files = await extensibility.Shell().ShowOpenMultipleFilesDialogAsync(
            folder is null
                ? new Microsoft.VisualStudio.Extensibility.Shell.FileDialog.FileDialogOptions { Title = "Archivos para el contexto de DevFactory" }
                : new Microsoft.VisualStudio.Extensibility.Shell.FileDialog.FileDialogOptions { Title = "Archivos para el contexto de DevFactory", InitialDirectory = folder }, ct);
        return files ?? [];
    }

    public async Task ShowPanelAsync(CancellationToken ct) =>
        await extensibility.Shell().ShowToolWindowAsync<DevFactoryToolWindow>(activate: true, ct);

    private async Task<ITextDocumentSnapshot?> OpenSnapshotAsync(string fullPath, CancellationToken ct)
    {
        var open = await extensibility.Documents().GetOpenDocumentAsync(new Uri(fullPath), ct);
        return open is null ? null : await extensibility.Documents().GetTextDocumentSnapshotAsync(open, ct);
    }
}
