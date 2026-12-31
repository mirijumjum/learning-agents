using Patogramer.Core;
using System.Text;
using Microsoft.VisualBasic.FileIO;
using Microsoft.VisualStudio;
using Microsoft.VisualStudio.ComponentModelHost;
using Microsoft.VisualStudio.Editor;
using Microsoft.VisualStudio.Shell;
using Microsoft.VisualStudio.Shell.Interop;
using Microsoft.VisualStudio.Text;
using Microsoft.VisualStudio.Text.Editor;
using Microsoft.VisualStudio.TextManager.Interop;
using Task = System.Threading.Tasks.Task;

namespace Patogramer.VisualStudio;

/// <summary>Visual Studio as the panel sees it: this part, its files and editors. Main thread only.</summary>
internal sealed partial class Ide : IIde
{
    private readonly PatogramerPackage package;
    private readonly IVsRunningDocumentTable documents;
    private readonly IComponentModel components;

    public Ide(PatogramerPackage package)
    {
        ThreadHelper.ThrowIfNotOnUIThread();
        this.package = package;
        documents = Service<IVsRunningDocumentTable>(typeof(SVsRunningDocumentTable));
        components = Service<IComponentModel>(typeof(SComponentModel));
        EditorViews.Edited += (path, edits) => DocumentChanged?.Invoke(path, edits);
        EditorViews.Closed += path => DocumentClosed?.Invoke(path);
        EditorViews.Saved += path => DocumentSaved?.Invoke(path);
        WatchErrorList();
    }

    public event Action<string, IReadOnlyList<TextEdit>>? DocumentChanged;

    public event Action<string>? DocumentClosed;

    public event Action<string>? DocumentSaved;

    public ActiveEditor? Active => EditorViews.Active();

    public string? WorkspaceFolder => SolutionInfo().Folder;

    public string? Solution => SolutionInfo().File;

    private static T Service<T>(Type type) where T : class => (T)Package.GetGlobalService(type) ?? throw new InvalidOperationException(type.Name);

    private static (string? Folder, string? File) SolutionInfo()
    {
        ThreadHelper.ThrowIfNotOnUIThread();
        Service<IVsSolution>(typeof(SVsSolution)).GetSolutionInfo(out var folder, out var file, out _);
        return (Directory.Exists(folder) ? folder : null, System.IO.File.Exists(file) ? file : null);
    }

    public IReadOnlyList<string> OpenFiles()
    {
        ThreadHelper.ThrowIfNotOnUIThread();
        var paths = new List<string>();
        Service<IVsUIShell>(typeof(SVsUIShell)).GetDocumentWindowEnum(out var windows);
        var frame = new IVsWindowFrame[1];
        while (windows.Next(1, frame, out var count) == VSConstants.S_OK && count == 1)
        {
            if (frame[0].GetProperty((int)__VSFPROPID.VSFPROPID_pszMkDocument, out var path) == VSConstants.S_OK && path is string full && System.IO.File.Exists(full))
            {
                paths.Add(full);
            }
        }
        return paths;
    }

    // --- Reading ------------------------------------------------------------------------------------------
    /// <summary>The text of a file open in an editor, or null.</summary>
    private ITextBuffer? Buffer(string path)
    {
        ThreadHelper.ThrowIfNotOnUIThread();
        if (documents.FindAndLockDocument((uint)_VSRDTFLAGS.RDT_NoLock, path, out _, out _, out var pointer, out var cookie) != VSConstants.S_OK || pointer == IntPtr.Zero)
        {
            return null;
        }
        try
        {
            // A tab restored with the solution and not opened yet: the file on disk is what it will have.
            if ((((IVsRunningDocumentTable4)documents).GetDocumentFlags(cookie) & (uint)_VSRDTFLAGS4.RDT_PendingInitialization) != 0)
            {
                return null;
            }
            var document = System.Runtime.InteropServices.Marshal.GetObjectForIUnknown(pointer);
            var lines = document as IVsTextBuffer;
            if (lines is null && document is IVsTextBufferProvider provider && provider.GetTextBuffer(out var inner) == VSConstants.S_OK)
            {
                lines = inner as IVsTextBuffer;
            }
            return lines is null ? null : components.GetService<IVsEditorAdaptersFactoryService>().GetDocumentBuffer(lines);
        }
        finally
        {
            System.Runtime.InteropServices.Marshal.Release(pointer);
        }
    }

    public IReadOnlyList<SourceFile> Unsaved() => EditorViews.Unsaved();

    public int? OpenLength(string path) => Buffer(path)?.CurrentSnapshot.Length;

    public string? OpenText(string path) => Buffer(path)?.CurrentSnapshot.GetText();

    public async Task<string?> ReadAsync(string path)
    {
        if (Buffer(path) is { } buffer)
        {
            return buffer.CurrentSnapshot.GetText();
        }
        if (!System.IO.File.Exists(path))
        {
            return null;
        }
        // The encoding Visual Studio would use: UTF-8, or the system's if it is not valid UTF-8.
        var factory = components.GetService<ITextDocumentFactoryService>();
        var type = components.GetService<Microsoft.VisualStudio.Utilities.IContentTypeRegistryService>().GetContentType("plaintext");
        return await Task.Run(() =>
        {
            using var document = factory.CreateAndLoadTextDocument(path, type, attemptUtf8Detection: true, out _);
            return document.TextBuffer.CurrentSnapshot.GetText();
        });
    }

    // --- Writing ------------------------------------------------------------------------------------------
    public Task CreateAsync(string path)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        using (new FileStream(path, FileMode.CreateNew))
        {
        }
        return Task.CompletedTask;
    }

    public Task DeleteAsync(string path)
    {
        ThreadHelper.ThrowIfNotOnUIThread();
        if (VsShellUtilities.IsDocumentOpen(package, path, Guid.Empty, out _, out _, out var frame))
        {
            frame?.CloseFrame((uint)__FRAMECLOSE.FRAMECLOSE_NoSave);
        }
        if (System.IO.File.Exists(path))
        {
            FileSystem.DeleteFile(path, UIOption.OnlyErrorDialogs, RecycleOption.SendToRecycleBin);
        }
        return Task.CompletedTask;
    }

    public async Task SetTextAsync(string path, string text)
    {
        if (await OpenBufferAsync(path) is not { } buffer)
        {
            System.IO.File.WriteAllText(path, text); // no text editor for it (a project that is loaded, for example)
            return;
        }
        // Only what differs, so the caret, the breakpoints and the marks of the other lines stay.
        Edit(path, buffer, EditOptions.DefaultMinimalChange, edit => edit.Replace(0, buffer.CurrentSnapshot.Length, text));
    }

    public async Task ReplaceLinesAsync(string path, LineEdit change)
    {
        var buffer = await OpenBufferAsync(path) ?? throw Failed(path);
        var snapshot = buffer.CurrentSnapshot;
        var end = snapshot.LineCount > 1 ? snapshot.GetLineFromLineNumber(0).GetLineBreakText() : "\r\n";
        int from, to;
        string text;
        if (change.End < snapshot.LineCount)
        {
            from = snapshot.GetLineFromLineNumber(change.Start).Start;
            to = snapshot.GetLineFromLineNumber(change.End).Start;
            text = string.Concat(change.Lines.Select(l => l + end));
        }
        else
        {
            // Up to the end of a file without a final line break.
            from = change.Start > 0 ? snapshot.GetLineFromLineNumber(change.Start - 1).End : 0;
            to = snapshot.Length;
            text = (change.Start > 0 && change.Lines.Count > 0 ? end : "") + string.Join(end, change.Lines);
        }
        Edit(path, buffer, EditOptions.None, edit => edit.Replace(from, to - from, text));
    }

    private static void Edit(string path, ITextBuffer buffer, EditOptions options, Action<ITextEdit> change)
    {
        KeepUtf8(buffer);
        using var edit = buffer.CreateEdit(options, null, null);
        change(edit);
        if (!edit.HasFailedChanges)
        {
            edit.Apply();
        }
        if (edit.HasFailedChanges || edit.Canceled)
        {
            throw Failed(path); // read only, or not checked out
        }
    }

    /// <summary>
    /// Visual Studio takes a file with only plain letters for one in the system's old encoding, and would save the first accent
    /// in it: git, the compilers of other languages and the agent could not read it. Such a file is just as valid as UTF-8.
    /// </summary>
    private static void KeepUtf8(ITextBuffer buffer)
    {
        if (buffer.Properties.TryGetProperty(typeof(ITextDocument), out ITextDocument document)
            && document.Encoding.IsSingleByte && buffer.CurrentSnapshot.GetText().All(c => c < 128))
        {
            document.Encoding = new UTF8Encoding(encoderShouldEmitUTF8Identifier: false);
        }
    }

    private static Exception Failed(string path) => new InvalidOperationException(T("Visual Studio could not apply the change to {0}.", Path.GetFileName(path)));

    /// <summary>The file's text buffer, opening it in a tab (without going to it) if it is not open.</summary>
    private async Task<ITextBuffer?> OpenBufferAsync(string path)
    {
        if (Buffer(path) is { } open)
        {
            return open;
        }
        await OpenAsync(path, focus: false);
        return Buffer(path);
    }

    private async Task<IVsWindowFrame?> OpenAsync(string path, bool focus)
    {
        await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
        var view = VSConstants.LOGVIEWID.TextView_guid;
        var shell = Service<IVsUIShellOpenDocument>(typeof(SVsUIShellOpenDocument));
        if (ErrorHandler.Failed(shell.OpenDocumentViaProject(path, ref view, out _, out _, out _, out var frame)) || frame is null)
        {
            return null;
        }
        if (focus)
        {
            frame.Show();
        }
        else
        {
            frame.ShowNoActivate();
        }
        return frame;
    }

    public Task<bool> SaveAsync(string path)
    {
        ThreadHelper.ThrowIfNotOnUIThread();
        if (Buffer(path) is not { } buffer || !buffer.Properties.TryGetProperty(typeof(ITextDocument), out ITextDocument document) || !document.IsDirty)
        {
            return Task.FromResult(false);
        }
        documents.FindAndLockDocument((uint)_VSRDTFLAGS.RDT_NoLock, path, out _, out _, out var pointer, out var cookie);
        if (pointer != IntPtr.Zero)
        {
            System.Runtime.InteropServices.Marshal.Release(pointer);
        }
        ErrorHandler.ThrowOnFailure(documents.SaveDocuments((uint)__VSRDTSAVEOPTIONS.RDTSAVEOPT_SaveIfDirty, null, VSConstants.VSITEMID_NIL, cookie));
        return Task.FromResult(true);
    }

    // --- Showing ------------------------------------------------------------------------------------------
    public async Task ShowAsync(string path, int? line, bool focus)
    {
        if (!System.IO.File.Exists(path))
        {
            throw new FileNotFoundException(T("{0} no longer exists.", path));
        }
        if (await OpenAsync(path, focus) is { } frame && line is { } number)
        {
            Select(frame, number, null);
        }
    }

    public async Task SelectLinesAsync(string path, int first, int last)
    {
        if (await OpenAsync(path, focus: true) is { } frame)
        {
            Select(frame, first, last);
        }
    }

    private void Select(IVsWindowFrame frame, int first, int? last)
    {
        ThreadHelper.ThrowIfNotOnUIThread();
        if (VsShellUtilities.GetTextView(frame) is not { } old || components.GetService<IVsEditorAdaptersFactoryService>().GetWpfTextView(old) is not { } view)
        {
            return;
        }
        var snapshot = view.TextSnapshot;
        ITextSnapshotLine Line(int number) => snapshot.GetLineFromLineNumber(Math.Max(0, Math.Min(number, snapshot.LineCount - 1)));
        var start = Line(first);
        view.Selection.Clear();
        if (last is { } end)
        {
            view.Selection.Select(new SnapshotSpan(start.Start, Line(end).End), isReversed: false);
            view.Caret.MoveTo(Line(end).End);
        }
        else
        {
            view.Caret.MoveTo(start.Start);
        }
        view.ViewScroller.EnsureSpanVisible(new SnapshotSpan(start.Start, start.End), EnsureSpanVisibleOptions.AlwaysCenter);
        EditorViews.Focused(view);
    }
}
