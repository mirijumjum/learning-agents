using System.ComponentModel.Composition;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using DevFactory.Core;
using Microsoft.VisualStudio.PlatformUI;
using Microsoft.VisualStudio.Text;
using Microsoft.VisualStudio.Text.Classification;
using Microsoft.VisualStudio.Text.Editor;
using Microsoft.VisualStudio.Text.Formatting;
using Microsoft.VisualStudio.Text.Tagging;
using Microsoft.VisualStudio.Utilities;

namespace DevFactory.VisualStudio;

/// <summary>The buttons of each proposed block, and with the first one those for the whole file.</summary>
[Export(typeof(IViewTaggerProvider))]
[ContentType("text")]
[TagType(typeof(InterLineAdornmentTag))]
[TextViewRole(PredefinedTextViewRoles.Document)]
internal sealed class ChangeBarsProvider : IViewTaggerProvider
{
    [Import]
    internal IEditorFormatMapService Formats { get; set; } = null!;

    public ITagger<T>? CreateTagger<T>(ITextView view, ITextBuffer buffer) where T : ITag =>
        buffer == view.TextDataModel.DocumentBuffer && view is IWpfTextView wpf
            ? wpf.Properties.GetOrCreateSingletonProperty(() => new ChangeBars(wpf, buffer, Formats.GetEditorFormatMap(view))) as ITagger<T>
            : null;
}

internal sealed class ChangeBars : ITagger<InterLineAdornmentTag>
{
    private readonly IWpfTextView view;
    private readonly ITextBuffer buffer;
    private readonly IEditorFormatMap formats;

    /// <summary>The same tag while its text is the same: a new one would blink and lose the focus.</summary>
    private Dictionary<string, InterLineAdornmentTag> tags = [];

    public ChangeBars(IWpfTextView view, ITextBuffer buffer, IEditorFormatMap formats)
    {
        this.view = view;
        this.buffer = buffer;
        this.formats = formats;
        Proposals.Follow(view, () => TagsChanged?.Invoke(this, new SnapshotSpanEventArgs(new SnapshotSpan(buffer.CurrentSnapshot, 0, buffer.CurrentSnapshot.Length))));
    }

    public event EventHandler<SnapshotSpanEventArgs>? TagsChanged;

    public IEnumerable<ITagSpan<InterLineAdornmentTag>> GetTags(NormalizedSnapshotSpanCollection spans)
    {
        if (spans.Count == 0 || EditorViews.PathOf(buffer) is not { } path)
        {
            return [];
        }
        var snapshot = spans[0].Snapshot;
        var hunks = Proposals.Of(path);
        var result = new List<ITagSpan<InterLineAdornmentTag>>();
        var used = new Dictionary<string, InterLineAdornmentTag>();
        var rowHeight = Math.Max(20, Math.Ceiling(view.LineHeight) + 6);
        for (var i = 0; i < hunks.Count; i++)
        {
            var hunk = hunks[i];
            if (hunk.Start >= snapshot.LineCount)
            {
                continue;
            }
            var header = i == 0;
            var key = header ? $"{hunk.Id} {InlinePreviews.Summary(hunks)} {Proposals.Previews?.Progress()}" : hunk.Id;
            if (!tags.TryGetValue(key, out var tag))
            {
                tag = new InterLineAdornmentTag((_, _, _) => Bar(path, hunk, header, rowHeight), isAboveLine: false, rowHeight * (header ? 2 : 1), HorizontalPositioningMode.ViewRelative, 8, null);
            }
            used[key] = tag;
            // Under the line before, not over its own: "N references" (CodeLens) goes there. The first line has none
            // before, and the editor hides what goes over it, so its buttons go under the block.
            var line = snapshot.GetLineFromLineNumber(hunk.Start > 0 ? hunk.Start - 1 : Math.Min(Math.Max(1, hunk.Length), snapshot.LineCount) - 1);
            var span = new SnapshotSpan(line.Start, 0);
            if (spans.Any(s => s.IntersectsWith(span)))
            {
                result.Add(new TagSpan<InterLineAdornmentTag>(span, tag));
            }
        }
        tags = used;
        return result;
    }

    private UIElement Bar(string path, Hunk hunk, bool header, double rowHeight)
    {
        var bar = new StackPanel { Cursor = Cursors.Arrow };
        if (header)
        {
            var hunks = Proposals.Of(path);
            var top = Row(rowHeight);
            top.Children.Add(Label($"{T("Patogramer: {0} change(s) to review", hunks.Count)} ({InlinePreviews.Summary(hunks)})", null));
            top.Children.Add(Button($"✓ {T("Keep all")}", T("Keep every proposed change in this file"), p => p.DecideAllAsync(path, true)));
            top.Children.Add(Button($"✕ {T("Discard all")}", T("Leave this file as it was"), p => p.DecideAllAsync(path, false)));
            top.Children.Add(Button("↑", T("Go to the previous proposed change"), p => p.MoveAsync(-1)));
            top.Children.Add(Button("↓", T("Go to the next proposed change"), p => p.MoveAsync(1)));
            if (Proposals.Previews is { FilesShown: > 1 } previews)
            {
                var (decided, total) = previews.Progress();
                top.Children.Add(Button($"→ {T("Next file")} ({T("{0} of {1} files decided", decided, total)})", T("Go to the next file with changes to decide"), p => p.NextFileAsync(path)));
            }
            if (Proposals.Previews?.IsSensitive(path) == true)
            {
                top.Children.Add(Label($"⚠ {T("Sensitive file (CI, settings, dependencies or secrets): check it before keeping it")}", null));
            }
            bar.Children.Add(top);
        }
        var row = Row(rowHeight);
        row.Children.Add(Label(InlinePreviews.Describe(hunk), MarkColors.Of(formats, hunk.Kind).Bar));
        row.Children.Add(Button($"✓ {T("Keep")} (Alt+Y)", T("Keep this change"), p => p.DecideAsync(path, hunk.Id, true)));
        row.Children.Add(Button($"✕ {T("Discard")} (Alt+N)", T("Leave these lines as they were"), p => p.DecideAsync(path, hunk.Id, false)));
        bar.Children.Add(row);
        return bar;
    }

    private static StackPanel Row(double height) => new() { Orientation = Orientation.Horizontal, Height = height };

    private TextBlock Label(string text, Brush? color)
    {
        var label = new TextBlock { Text = text, FontWeight = FontWeights.SemiBold, VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(0, 0, 8, 0) };
        if (color is null)
        {
            label.Foreground = view.FormattedLineSource.DefaultTextProperties.ForegroundBrush;
        }
        else
        {
            label.Foreground = color;
        }
        return label;
    }

    private static Button Button(string text, string about, Func<InlinePreviews, System.Threading.Tasks.Task> press)
    {
        var button = Buttons.Small(text, about);
        button.Click += (_, _) => Proposals.Run(press);
        return button;
    }
}

internal static class Buttons
{
    private static readonly ControlTemplate Template = MakeTemplate();

    /// <summary>A small button for inside the editor, with Visual Studio's button colors. It does not take the caret away.</summary>
    public static Button Small(string text, string about)
    {
        var button = new Button
        {
            Content = text, ToolTip = about, Focusable = false, Template = Template, Cursor = Cursors.Hand, FontSize = 11.5,
            Padding = new Thickness(6, 0, 6, 1), Margin = new Thickness(0, 1, 5, 1), BorderThickness = new Thickness(1), VerticalAlignment = VerticalAlignment.Center,
        };
        AutomationProperties.SetName(button, about);
        Color(button, false);
        button.MouseEnter += (_, _) => Color(button, true);
        button.MouseLeave += (_, _) => Color(button, false);
        return button;
    }

    private static void Color(Button button, bool hover)
    {
        button.SetResourceReference(Control.BackgroundProperty, hover ? CommonControlsColors.ButtonHoverBrushKey : CommonControlsColors.ButtonBrushKey);
        button.SetResourceReference(Control.ForegroundProperty, hover ? CommonControlsColors.ButtonHoverTextBrushKey : CommonControlsColors.ButtonTextBrushKey);
        button.SetResourceReference(Control.BorderBrushProperty, hover ? CommonControlsColors.ButtonBorderHoverBrushKey : CommonControlsColors.ButtonBorderBrushKey);
    }

    private static ControlTemplate MakeTemplate()
    {
        var border = new FrameworkElementFactory(typeof(Border));
        border.SetValue(Border.CornerRadiusProperty, new CornerRadius(3));
        foreach (var (property, source) in new[] { (Border.BackgroundProperty, Control.BackgroundProperty), (Border.BorderBrushProperty, Control.BorderBrushProperty), (Border.BorderThicknessProperty, Control.BorderThicknessProperty), (Border.PaddingProperty, Control.PaddingProperty) })
        {
            border.SetValue(property, new TemplateBindingExtension(source));
        }
        border.AppendChild(new FrameworkElementFactory(typeof(ContentPresenter)));
        return new ControlTemplate(typeof(Button)) { VisualTree = border };
    }
}
