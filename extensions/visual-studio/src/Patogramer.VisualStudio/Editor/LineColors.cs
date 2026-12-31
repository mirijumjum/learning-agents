using System.ComponentModel.Composition;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Shapes;
using Patogramer.Core;
using Microsoft.VisualStudio.Text;
using Microsoft.VisualStudio.Text.Classification;
using Microsoft.VisualStudio.Text.Editor;
using Microsoft.VisualStudio.Text.Formatting;
using Microsoft.VisualStudio.Utilities;

namespace Patogramer.VisualStudio;

[Export(typeof(IWpfTextViewCreationListener))]
[ContentType("text")]
[ContentType("projection")]
[TextViewRole(PredefinedTextViewRoles.Document)]
internal sealed class LineColorsProvider : IWpfTextViewCreationListener
{
    public const string Behind = "Patogramer.Lines", Over = "Patogramer.Text";

    [Import]
    internal IEditorFormatMapService Formats { get; set; } = null!;

#pragma warning disable CS0649 // the editor reads these
    [Export(typeof(AdornmentLayerDefinition))]
    [Name(Behind)]
    [Order(Before = PredefinedAdornmentLayers.Selection)]
    internal AdornmentLayerDefinition? BehindLayer;

    [Export(typeof(AdornmentLayerDefinition))]
    [Name(Over)]
    [Order(After = PredefinedAdornmentLayers.Text)]
    internal AdornmentLayerDefinition? OverLayer;
#pragma warning restore CS0649

    public void TextViewCreated(IWpfTextView view)
    {
        if (EditorViews.PathOf(view) is not null)
        {
            _ = new LineColors(view, Formats.GetEditorFormatMap(view));
        }
    }
}

/// <summary>
/// Colors the proposed lines: a bar and a background; the removed ones are struck through, and next to a
/// changed line it says what it was.
/// </summary>
internal sealed class LineColors
{
    private readonly IWpfTextView view;
    private readonly IEditorFormatMap formats;

    /// <summary>What changes inside each block: its lines never change, so it is worked out once.</summary>
    private readonly System.Runtime.CompilerServices.ConditionalWeakTable<Hunk, IReadOnlyList<LineChange>> inside = new();

    public LineColors(IWpfTextView view, IEditorFormatMap formats)
    {
        this.view = view;
        this.formats = formats;
        view.LayoutChanged += (_, _) => Draw();
        view.ViewportWidthChanged += (_, _) => Draw();
        view.ViewportLeftChanged += (_, _) => Draw();
        void OnFormat(object sender, FormatItemsEventArgs e) => Draw();
        formats.FormatMappingChanged += OnFormat;
        view.Closed += (_, _) => formats.FormatMappingChanged -= OnFormat;
        Proposals.Follow(view, Draw);
    }

    private void Draw()
    {
        if (view.IsClosed || view.InLayout || view.TextViewLines is not { IsValid: true } lines)
        {
            return;
        }
        var behind = view.GetAdornmentLayer(LineColorsProvider.Behind);
        var over = view.GetAdornmentLayer(LineColorsProvider.Over);
        behind.RemoveAllAdornments();
        over.RemoveAllAdornments();
        var document = view.TextDataModel.DocumentBuffer.CurrentSnapshot;
        foreach (var hunk in Proposals.Of(EditorViews.PathOf(view)))
        {
            var (bar, background) = MarkColors.Of(formats, hunk.Kind);
            var changes = hunk.Kind == HunkKind.Modify ? inside.GetValue(hunk, h => WordDiff.Compute(h.OldLines, h.NewLines)) : [];
            for (var number = hunk.Start; number < hunk.Start + hunk.Length && number < document.LineCount; number++)
            {
                var line = document.GetLineFromLineNumber(number);
                foreach (var span in view.BufferGraph.MapUpToSnapshot(line.Extent, SpanTrackingMode.EdgeInclusive, view.TextSnapshot))
                {
                    var shown = lines.GetTextViewLinesIntersectingSpan(span);
                    foreach (var row in shown)
                    {
                        Rectangle(behind, view.ViewportLeft, row.TextTop, Math.Max(0, view.ViewportWidth), row.TextHeight, background);
                        Rectangle(behind, view.ViewportLeft, row.TextTop, 4, row.TextHeight, bar);
                        if (hunk.Kind == HunkKind.Delete && row.TextWidth > 0)
                        {
                            Rectangle(over, row.TextLeft, row.TextTop + (row.TextHeight / 2), row.TextWidth, 1, bar);
                        }
                    }
                    if (number - hunk.Start < changes.Count && shown.Count > 0 && WasText(hunk, changes, number - hunk.Start) is { Length: > 0 } was)
                    {
                        Was(over, shown[shown.Count - 1], was);
                    }
                }
                if (number - hunk.Start < changes.Count && changes[number - hunk.Start] is { Old: not null } change)
                {
                    foreach (var (start, end) in change.Pieces.Where(p => p.End <= line.Length))
                    {
                        Words(behind, new SnapshotSpan(line.Start + start, end - start), background);
                    }
                }
            }
        }
    }

    /// <summary>The words that change, with a stronger background.</summary>
    private void Words(IAdornmentLayer layer, SnapshotSpan words, Brush background)
    {
        foreach (var span in view.BufferGraph.MapUpToSnapshot(words, SpanTrackingMode.EdgeExclusive, view.TextSnapshot))
        {
            foreach (var bounds in view.TextViewLines.GetNormalizedTextBounds(span))
            {
                Rectangle(layer, bounds.Left, bounds.TextTop, bounds.Width, bounds.TextHeight, background);
            }
        }
    }

    /// <summary>What a line was; the first one also tells of the old lines that no new one replaces.</summary>
    private static string WasText(Hunk hunk, IReadOnlyList<LineChange> changes, int index)
    {
        var own = changes[index] is { Old: { } old } change ? T("was: {0}", WordDiff.Around(old, change.OldAt)) : "";
        var replaced = changes.Count(c => c.Old is not null);
        var gone = hunk.OldLines.Count - replaced;
        if (index > 0 || gone <= 0)
        {
            return own;
        }
        var more = replaced > 0 ? T("{0} more line(s) before", gone) : T("was: {0}", WordDiff.Around(hunk.OldLines[0], 0)) + (gone > 1 ? $" (+{gone - 1})" : "");
        return own.Length > 0 ? $"{own} · {more}" : more;
    }

    private static void Rectangle(IAdornmentLayer layer, double left, double top, double width, double height, Brush brush)
    {
        var rectangle = new Rectangle { Width = width, Height = height, Fill = brush, IsHitTestVisible = false };
        Canvas.SetLeft(rectangle, left);
        Canvas.SetTop(rectangle, top);
        layer.AddAdornment(AdornmentPositioningBehavior.OwnerControlled, null, null, rectangle, null);
    }

    /// <summary>A note after a changed line.</summary>
    private void Was(IAdornmentLayer layer, ITextViewLine row, string note)
    {
        var text = view.FormattedLineSource.DefaultTextProperties;
        var block = new TextBlock
        {
            Text = note,
            FontFamily = text.Typeface.FontFamily,
            FontSize = text.FontRenderingEmSize,
            FontStyle = FontStyles.Italic,
            Foreground = text.ForegroundBrush,
            Opacity = 0.65,
            IsHitTestVisible = false,
        };
        Canvas.SetLeft(block, row.TextRight + 24);
        Canvas.SetTop(block, row.TextTop);
        layer.AddAdornment(AdornmentPositioningBehavior.OwnerControlled, null, null, block, null);
    }
}
