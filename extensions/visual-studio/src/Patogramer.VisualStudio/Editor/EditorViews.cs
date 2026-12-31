using System.ComponentModel.Composition;
using Patogramer.Core;
using Microsoft.VisualStudio.Text;
using Microsoft.VisualStudio.Text.Editor;
using Microsoft.VisualStudio.Utilities;

namespace Patogramer.VisualStudio;

/// <summary>Follows the code editors: which one had the focus last, and every edit in their files.</summary>
[Export(typeof(IWpfTextViewCreationListener))]
[ContentType("text")]
[ContentType("projection")]
[TextViewRole(PredefinedTextViewRoles.Document)]
internal sealed class EditorViews : IWpfTextViewCreationListener
{
    private static readonly List<IWpfTextView> open = [];
    private static IWpfTextView? last;

    [Import]
    internal ITextDocumentFactoryService Documents { get; set; } = null!;

    /// <summary>The caret, the selection or the open file changed.</summary>
    public static event Action? Moved;

    public static event Action<string, IReadOnlyList<TextEdit>>? Edited;

    public static event Action<string>? Closed;

    public static event Action<string>? Saved;

    /// <summary>The open files with changes that are not saved.</summary>
    public static IReadOnlyList<SourceFile> Unsaved() => open
        .Select(v => v.TextDataModel.DocumentBuffer).Distinct()
        .Where(b => PathOf(b) is not null && b.Properties.GetProperty<ITextDocument>(typeof(ITextDocument)).IsDirty)
        .Select(b => new SourceFile(PathOf(b)!, b.CurrentSnapshot.GetText())).ToList();

    public static IWpfTextView? Last => last;

    public void TextViewCreated(IWpfTextView view)
    {
        if (view.Roles.Contains("DIFF") || PathOf(view) is null)
        {
            return;
        }
        open.Add(view);
        view.GotAggregateFocus += OnFocus;
        view.Closed += OnClosed;
        view.Caret.PositionChanged += OnMoved;
        view.Selection.SelectionChanged += OnMoved;
        if (last is null)
        {
            Focused(view);
        }
        Follow(view.TextDataModel.DocumentBuffer);
    }

    public static void Focused(IWpfTextView view)
    {
        if (last != view && open.Contains(view))
        {
            last = view;
            Moved?.Invoke();
        }
    }

    /// <summary>The file of an editor, or null (a window that is not a file).</summary>
    public static string? PathOf(ITextView view) => PathOf(view.TextDataModel.DocumentBuffer);

    public static string? PathOf(ITextBuffer buffer) =>
        buffer.Properties.TryGetProperty(typeof(ITextDocument), out ITextDocument document) && Path.IsPathRooted(document.FilePath) ? document.FilePath : null;

    public static ActiveEditor? Active()
    {
        if (last is not { IsClosed: false } view || PathOf(view) is not { } path)
        {
            return null;
        }
        var document = view.TextDataModel.DocumentBuffer;
        (int Line, int Column)? Place(SnapshotPoint point)
        {
            if (view.BufferGraph.MapDownToBuffer(point, PointTrackingMode.Positive, document, PositionAffinity.Successor) is not { } mapped)
            {
                return null;
            }
            var line = mapped.GetContainingLine();
            return (line.LineNumber, mapped - line.Start);
        }
        var span = view.Selection.StreamSelectionSpan.SnapshotSpan;
        var caret = Place(view.Caret.Position.BufferPosition)?.Line ?? 0;
        return Place(span.Start) is { } start && Place(span.End) is { } end
            ? new ActiveEditor(path, caret, start.Line, start.Column, end.Line, end.Column, span.GetText())
            : new ActiveEditor(path, caret, caret, 0, caret, 0, "");
    }

    /// <summary>Tells the edits of a file, once however many editors it has.</summary>
    private void Follow(ITextBuffer buffer)
    {
        if (buffer.Properties.ContainsProperty(typeof(EditorViews)))
        {
            return;
        }
        buffer.Properties.AddProperty(typeof(EditorViews), this);
        buffer.Changed += (_, e) =>
        {
            if (e.Changes.Count > 0 && PathOf(buffer) is { } path)
            {
                Edited?.Invoke(path, e.Changes.Select(c => EditOf(e.Before, c)).ToList());
            }
        };
        if (Documents.TryGetTextDocument(buffer, out var document))
        {
            document.FileActionOccurred += (_, e) =>
            {
                if ((e.FileActionType & FileActionTypes.ContentSavedToDisk) != 0)
                {
                    Saved?.Invoke(e.FilePath);
                }
            };
            void OnDisposed(object sender, TextDocumentEventArgs e)
            {
                if (e.TextDocument == document)
                {
                    Documents.TextDocumentDisposed -= OnDisposed;
                    Closed?.Invoke(document.FilePath);
                }
            }
            Documents.TextDocumentDisposed += OnDisposed;
        }
    }

    private static TextEdit EditOf(ITextSnapshot before, ITextChange change)
    {
        var start = before.GetLineFromPosition(change.OldPosition);
        var end = before.GetLineFromPosition(change.OldEnd);
        return new TextEdit(start.LineNumber, change.OldPosition - start.Start, end.LineNumber, change.OldEnd - end.Start, change.NewText.Count(c => c == '\n'));
    }

    private static void OnMoved(object sender, EventArgs e) => Moved?.Invoke();

    private static void OnFocus(object sender, EventArgs e) => Focused((IWpfTextView)sender);

    private static void OnClosed(object sender, EventArgs e)
    {
        var view = (IWpfTextView)sender;
        view.GotAggregateFocus -= OnFocus;
        view.Closed -= OnClosed;
        view.Caret.PositionChanged -= OnMoved;
        view.Selection.SelectionChanged -= OnMoved;
        open.Remove(view);
        if (last == view)
        {
            last = null;
            Moved?.Invoke();
        }
    }
}
