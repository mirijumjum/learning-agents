using System.Windows;
using System.Windows.Controls;
using Microsoft.VisualStudio.Text.Editor;
using Microsoft.VisualStudio.Text.Formatting;

namespace Patogramer.VisualStudio;

/// <summary>What is written in the editor beside the code, without being part of it.</summary>
internal static class Notes
{
    private const double Gap = 24;

    /// <summary>A note after a line, in the letters of the editor.</summary>
    public static void AddAfter(IAdornmentLayer layer, IWpfTextView view, ITextViewLine row, string note)
    {
        var text = view.FormattedLineSource.DefaultTextProperties;
        Add(layer, new TextBlock
        {
            Text = note,
            FontFamily = text.Typeface.FontFamily,
            FontSize = text.FontRenderingEmSize,
            FontStyle = FontStyles.Italic,
            Foreground = text.ForegroundBrush,
            Opacity = 0.65,
            IsHitTestVisible = false,
        }, row.TextRight + Gap, row.TextTop);
    }

    public static void Add(IAdornmentLayer layer, UIElement element, double left, double top)
    {
        Canvas.SetLeft(element, left);
        Canvas.SetTop(element, top);
        layer.AddAdornment(AdornmentPositioningBehavior.OwnerControlled, null, null, element, null);
    }
}
