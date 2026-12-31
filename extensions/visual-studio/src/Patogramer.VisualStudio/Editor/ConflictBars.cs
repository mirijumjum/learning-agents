using System.ComponentModel.Composition;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Threading;
using Patogramer.Core;
using Microsoft.VisualStudio.Text;
using Microsoft.VisualStudio.Text.Editor;
using Microsoft.VisualStudio.Text.Tagging;
using Microsoft.VisualStudio.Utilities;

namespace Patogramer.VisualStudio;

/// <summary>"Resolve with Patogramer" above each conflict that Git left in a file, of any language.</summary>
[Export(typeof(IViewTaggerProvider))]
[ContentType("text")]
[TagType(typeof(InterLineAdornmentTag))]
[TextViewRole(PredefinedTextViewRoles.PrimaryDocument)]
internal sealed class ConflictBarsProvider : IViewTaggerProvider
{
    public ITagger<T>? CreateTagger<T>(ITextView view, ITextBuffer buffer) where T : ITag =>
        buffer == view.TextDataModel.DocumentBuffer && view is IWpfTextView wpf && EditorViews.PathOf(buffer) is not null
            ? wpf.Properties.GetOrCreateSingletonProperty(() => new ConflictBars(wpf, buffer)) as ITagger<T>
            : null;
}

internal sealed class ConflictBars : ITagger<InterLineAdornmentTag>
{
    private static readonly TimeSpan Pause = TimeSpan.FromMilliseconds(400);
    private readonly IWpfTextView view;
    private readonly ITextBuffer buffer;
    private readonly DispatcherTimer timer;

    /// <summary>The lines with a button, and the text where they were read.</summary>
    private IReadOnlyList<int> lines = [];
    private ITextSnapshot read;

    public ConflictBars(IWpfTextView view, ITextBuffer buffer)
    {
        this.view = view;
        this.buffer = buffer;
        read = buffer.CurrentSnapshot;
        timer = new DispatcherTimer(DispatcherPriority.Background) { Interval = Pause };
        timer.Tick += (_, _) => Look();
        Proposals.Follow(view, Look); // also calls it when the package is ready
        buffer.Changed += OnChanged;
        view.Closed += OnClosed;
    }

    public event EventHandler<SnapshotSpanEventArgs>? TagsChanged;

    private void OnChanged(object sender, EventArgs e)
    {
        timer.Stop();
        timer.Start();
    }

    private void OnClosed(object sender, EventArgs e)
    {
        timer.Stop();
        buffer.Changed -= OnChanged;
        view.Closed -= OnClosed;
    }

    private void Look()
    {
        timer.Stop();
        if (view.IsClosed)
        {
            return;
        }
        var had = lines.Count > 0;
        read = buffer.CurrentSnapshot;
        // While there are changes to decide, those buttons are the ones that matter.
        lines = Proposals.Of(EditorViews.PathOf(buffer)).Count > 0 ? [] : Conflicts.In(read.GetText());
        if (had || lines.Count > 0)
        {
            TagsChanged?.Invoke(this, new SnapshotSpanEventArgs(new SnapshotSpan(read, 0, read.Length)));
        }
    }

    public IEnumerable<ITagSpan<InterLineAdornmentTag>> GetTags(NormalizedSnapshotSpanCollection spans)
    {
        if (spans.Count == 0 || lines.Count == 0 || EditorViews.PathOf(buffer) is not { } path)
        {
            yield break;
        }
        var height = Math.Max(18, Math.Ceiling(view.LineHeight) + 2);
        foreach (var line in lines)
        {
            var start = read.GetLineFromLineNumber(line).Start.TranslateTo(spans[0].Snapshot, PointTrackingMode.Positive);
            var span = new SnapshotSpan(start, 0);
            if (spans.Any(s => s.IntersectsWith(span)))
            {
                yield return new TagSpan<InterLineAdornmentTag>(
                    span, new InterLineAdornmentTag((_, _, _) => Bar(path, height), isAboveLine: true, height, HorizontalPositioningMode.ViewRelative, 0, null));
            }
        }
    }

    private static UIElement Bar(string path, double height)
    {
        var button = Buttons.Small(T("Resolve with Patogramer"), T("Proposes how to join both sides of every conflict of this file, and says what each one wanted"));
        button.Click += (_, _) =>
        {
            if (PatogramerPackage.Current is { } package)
            {
                package.Run(async () =>
                {
                    await package.ShowPanelAsync();
                    await package.Controller.Shortcuts.ResolveConflictsAsync([path]);
                });
            }
        };
        var row = new StackPanel { Orientation = Orientation.Horizontal, Height = height, Cursor = Cursors.Arrow };
        row.Children.Add(button);
        return row;
    }
}
