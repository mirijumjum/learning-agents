using System.ComponentModel.Composition;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Shapes;
using System.Windows.Threading;
using DevFactory.Core;
using Microsoft.VisualStudio.Commanding;
using Microsoft.VisualStudio.Language.Intellisense.AsyncCompletion;
using Microsoft.VisualStudio.Text;
using Microsoft.VisualStudio.Text.Classification;
using Microsoft.VisualStudio.Text.Editor;
using Microsoft.VisualStudio.Text.Editor.Commanding.Commands;
using Microsoft.VisualStudio.Text.Formatting;
using Microsoft.VisualStudio.Text.Operations;
using Microsoft.VisualStudio.Utilities;

namespace DevFactory.VisualStudio;

[Export(typeof(IWpfTextViewCreationListener))]
[ContentType("text")]
[ContentType("projection")]
[TextViewRole(PredefinedTextViewRoles.Document)]
internal sealed class NextEditProvider : IWpfTextViewCreationListener
{
    public const string Layer = "DevFactory.NextEdit";

    [Import]
    internal IEditorFormatMapService Formats { get; set; } = null!;

    [Import]
    internal ITextUndoHistoryRegistry Undo { get; set; } = null!;

#pragma warning disable CS0649 // the editor reads it
    [Export(typeof(AdornmentLayerDefinition))]
    [Name(Layer)]
    [Order(After = PredefinedAdornmentLayers.Text)]
    internal AdornmentLayerDefinition? Definition;
#pragma warning restore CS0649

    public void TextViewCreated(IWpfTextView view)
    {
        if (EditorViews.PathOf(view) is not null)
        {
            view.Properties.GetOrCreateSingletonProperty(() => new NextEditView(view, Formats.GetEditorFormatMap(view), Undo));
        }
    }
}

/// <summary>Tab goes to the next edit and then accepts it, and Esc takes it away: only while there is one, after the list of names.</summary>
[Export(typeof(ICommandHandler))]
[Name("Patogramer next edit")]
[ContentType("text")]
[TextViewRole(PredefinedTextViewRoles.Document)]
[Order(After = PredefinedCompletionNames.CompletionCommandHandler)]
internal sealed class NextEditKeys : ICommandHandler<TabKeyCommandArgs>, ICommandHandler<EscapeKeyCommandArgs>
{
    public string DisplayName => "Patogramer";

    public CommandState GetCommandState(TabKeyCommandArgs args) => CommandState.Unspecified;

    public CommandState GetCommandState(EscapeKeyCommandArgs args) => CommandState.Unspecified;

    public bool ExecuteCommand(TabKeyCommandArgs args, CommandExecutionContext context) => args.TextView.Selection.IsEmpty && Of(args.TextView)?.Next() == true;

    public bool ExecuteCommand(EscapeKeyCommandArgs args, CommandExecutionContext context) => Of(args.TextView)?.Dismiss() == true;

    private static NextEditView? Of(ITextView view) => view.Properties.TryGetProperty(typeof(NextEditView), out NextEditView found) ? found : null;
}

/// <summary>The next edit in an editor: it asks for it when the developer stops typing, and shows it in its place.</summary>
internal sealed class NextEditView
{
    private const int MaxShown = 100;
    private readonly IWpfTextView view;
    private readonly IEditorFormatMap formats;
    private readonly ITextUndoHistoryRegistry undo;
    private readonly ITextBuffer document;
    private readonly DispatcherTimer stopped = new(DispatcherPriority.Background) { Interval = TimeSpan.FromMilliseconds(700) };
    private CancellationTokenSource asking = new();
    private NextPlace? shown;

    public NextEditView(IWpfTextView view, IEditorFormatMap formats, ITextUndoHistoryRegistry undo)
    {
        this.view = view;
        this.formats = formats;
        this.undo = undo;
        document = view.TextDataModel.DocumentBuffer;
        stopped.Tick += (_, _) =>
        {
            stopped.Stop();
            DevFactoryPackage.Current?.Run(AskAsync);
        };
        document.Changed += OnChanged;
        view.LayoutChanged += OnLayout;
        view.Caret.PositionChanged += OnCaret;
        view.Closed += (_, _) =>
        {
            Clear();
            document.Changed -= OnChanged;
            view.LayoutChanged -= OnLayout;
            view.Caret.PositionChanged -= OnCaret;
        };
    }

    private static NextEdits? Edits => DevFactoryPackage.Current?.Controller.NextEdits;

    private int CaretLine => view.BufferGraph.MapDownToBuffer(view.Caret.Position.BufferPosition, PointTrackingMode.Positive, document, PositionAffinity.Successor)
        ?.GetContainingLine().LineNumber ?? 0;

    private bool IsThere(NextPlace place) => CaretLine >= place.Line && CaretLine < place.Line + place.Old.Count;

    /// <summary>Goes to the edit; if the caret is already there, accepts it. False if there is none.</summary>
    public bool Next()
    {
        if (shown is not { } place)
        {
            return false;
        }
        var snapshot = document.CurrentSnapshot;
        var first = snapshot.GetLineFromLineNumber(place.Line);
        if (!IsThere(place))
        {
            var text = first.GetText();
            var point = view.BufferGraph.MapUpToSnapshot(first.Start + (text.Length - text.TrimStart().Length), PointTrackingMode.Positive, PositionAffinity.Successor, view.TextSnapshot);
            if (point is not { } caret)
            {
                return false; // it is folded away or in another part of a projection
            }
            view.Caret.MoveTo(caret);
            view.ViewScroller.EnsureSpanVisible(new SnapshotSpan(caret, 0), EnsureSpanVisibleOptions.AlwaysCenter);
            return true;
        }
        var last = snapshot.GetLineFromLineNumber(place.Line + place.Old.Count - 1);
        var newLine = first.GetLineBreakText() is { Length: > 0 } used ? used : "\r\n";
        // Without anything in their place, the lines go whole.
        var end = place.New.Count > 0 ? last.End : last.EndIncludingLineBreak;
        Clear();
        document.Replace(Span.FromBounds(first.Start, end), string.Join(newLine, place.New));
        Edits?.Accepted();
        return true;
    }

    /// <summary>Takes it away for good. False if there is none.</summary>
    public bool Dismiss()
    {
        if (shown is not { } place)
        {
            return false;
        }
        Edits?.Dismiss(place);
        Clear();
        return true;
    }

    private void OnChanged(object sender, TextContentChangedEventArgs e)
    {
        Clear();
        var undoing = undo.TryGetHistory(document, out var history) && history.State != TextUndoHistoryState.Idle;
        if (!undoing && EditorViews.Last == view && EditorViews.PathOf(view) is { } path && Edits?.Ready(path) == true)
        {
            stopped.Start();
        }
    }

    private async Task AskAsync()
    {
        if (view.IsClosed || Edits is not { } edits || EditorViews.PathOf(view) is not { } path)
        {
            return;
        }
        var snapshot = document.CurrentSnapshot;
        var ct = asking.Token;
        var found = await edits.AskAsync(path, snapshot.GetText(), CaretLine, ct);
        if (found is not null && !ct.IsCancellationRequested && !view.IsClosed && document.CurrentSnapshot == snapshot && found.Line + found.Old.Count <= snapshot.LineCount)
        {
            shown = found;
            Draw();
        }
    }

    private void Clear()
    {
        stopped.Stop();
        asking.Cancel();
        asking = new CancellationTokenSource();
        shown = null;
        if (!view.IsClosed)
        {
            view.GetAdornmentLayer(NextEditProvider.Layer).RemoveAllAdornments();
        }
    }

    private void OnLayout(object sender, TextViewLayoutChangedEventArgs e) => Draw();

    private void OnCaret(object sender, CaretPositionChangedEventArgs e) => Draw();

    private void Draw()
    {
        if (shown is not { } place || view.IsClosed || view.InLayout || view.TextViewLines is not { IsValid: true })
        {
            return;
        }
        var layer = view.GetAdornmentLayer(NextEditProvider.Layer);
        layer.RemoveAllAdornments();
        var snapshot = document.CurrentSnapshot;
        if (place.Line + place.Old.Count > snapshot.LineCount)
        {
            return;
        }
        var (_, removed) = MarkColors.Of(formats, HunkKind.Delete);
        var there = IsThere(place);
        for (var number = place.Line; number < place.Line + place.Old.Count; number++)
        {
            foreach (var row in RowsOf(snapshot.GetLineFromLineNumber(number)))
            {
                var mark = new Rectangle { Width = Math.Max(row.TextWidth, 4), Height = row.TextHeight, Fill = removed, IsHitTestVisible = false };
                Add(layer, mark, row.TextLeft, row.TextTop);
            }
        }
        var first = place.New.FirstOrDefault(l => l.Trim().Length > 0)?.Trim() ?? "";
        var now = first.Length == 0 ? T("→ (deleted)") : $"→ {first.Substring(0, Math.Min(MaxShown, first.Length))}{(place.New.Count > 1 ? " …" : "")}";
        if (RowsOf(snapshot.GetLineFromLineNumber(place.Line + place.Old.Count - 1)).LastOrDefault() is { } end)
        {
            Add(layer, Note(there ? $"{now}   {T("Tab accepts it, Esc does not")}" : now), end.TextRight + 24, end.TextTop);
        }
        if (!there && RowsOf(snapshot.GetLineFromLineNumber(CaretLine)).LastOrDefault() is { } here)
        {
            Add(layer, Note(T("Tab: next edit, line {0}", place.Line + 1)), here.TextRight + 24, here.TextTop);
        }
    }

    /// <summary>The rows of a line that are on screen.</summary>
    private IEnumerable<ITextViewLine> RowsOf(ITextSnapshotLine line) =>
        view.BufferGraph.MapUpToSnapshot(line.Extent, SpanTrackingMode.EdgeInclusive, view.TextSnapshot).SelectMany(span => view.TextViewLines.GetTextViewLinesIntersectingSpan(span));

    private TextBlock Note(string note)
    {
        var text = view.FormattedLineSource.DefaultTextProperties;
        return new TextBlock
        {
            Text = note,
            FontFamily = text.Typeface.FontFamily,
            FontSize = text.FontRenderingEmSize,
            FontStyle = FontStyles.Italic,
            Foreground = text.ForegroundBrush,
            Opacity = 0.65,
            IsHitTestVisible = false,
        };
    }

    private static void Add(IAdornmentLayer layer, UIElement element, double left, double top)
    {
        Canvas.SetLeft(element, left);
        Canvas.SetTop(element, top);
        layer.AddAdornment(AdornmentPositioningBehavior.OwnerControlled, null, null, element, null);
    }
}
