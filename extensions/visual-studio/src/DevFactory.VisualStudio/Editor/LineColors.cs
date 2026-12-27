using System.ComponentModel.Composition;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Shapes;
using DevFactory.Core;
using Microsoft.VisualStudio.Text;
using Microsoft.VisualStudio.Text.Classification;
using Microsoft.VisualStudio.Text.Editor;
using Microsoft.VisualStudio.Text.Formatting;
using Microsoft.VisualStudio.Utilities;

namespace DevFactory.VisualStudio;

[Export(typeof(IWpfTextViewCreationListener))]
[ContentType("text")]
[ContentType("projection")]
[TextViewRole(PredefinedTextViewRoles.Document)]
internal sealed class LineColorsProvider : IWpfTextViewCreationListener
{
    public const string Behind = "DevFactory.Lines", Over = "DevFactory.Text";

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
                    if (hunk.Kind == HunkKind.Modify && number == hunk.Start && shown.Count > 0)
                    {
                        Was(over, shown[shown.Count - 1], hunk);
                    }
                }
            }
        }
    }

    private static void Rectangle(IAdornmentLayer layer, double left, double top, double width, double height, Brush brush)
    {
        var rectangle = new Rectangle { Width = width, Height = height, Fill = brush, IsHitTestVisible = false };
        Canvas.SetLeft(rectangle, left);
        Canvas.SetTop(rectangle, top);
        layer.AddAdornment(AdornmentPositioningBehavior.OwnerControlled, null, null, rectangle, null);
    }

    /// <summary>"was: …", after the first changed line.</summary>
    private void Was(IAdornmentLayer layer, ITextViewLine row, Hunk hunk)
    {
        var first = hunk.OldLines[0].Trim();
        var text = view.FormattedLineSource.DefaultTextProperties;
        var block = new TextBlock
        {
            Text = T("was: {0}", first.Length > 60 ? first.Substring(0, 60) + "…" : first) + (hunk.OldLines.Count > 1 ? $" (+{hunk.OldLines.Count - 1})" : ""),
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
