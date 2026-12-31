using System.ComponentModel.Composition;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Threading;
using DevFactory.Core;
using Microsoft.VisualStudio.Text;
using Microsoft.VisualStudio.Text.Editor;
using Microsoft.VisualStudio.Text.Tagging;
using Microsoft.VisualStudio.Utilities;

namespace DevFactory.VisualStudio;

/// <summary>"Explain · Tests · Fix · More…" above the functions of C# and Visual Basic.</summary>
[Export(typeof(IViewTaggerProvider))]
[ContentType("Roslyn Languages")]
[TagType(typeof(InterLineAdornmentTag))]
[TextViewRole(PredefinedTextViewRoles.PrimaryDocument)]
internal sealed class FunctionBarsProvider : IViewTaggerProvider
{
    public ITagger<T>? CreateTagger<T>(ITextView view, ITextBuffer buffer) where T : ITag =>
        buffer == view.TextDataModel.DocumentBuffer && view is IWpfTextView wpf
            ? wpf.Properties.GetOrCreateSingletonProperty(() => new FunctionBars(wpf, buffer)) as ITagger<T>
            : null;
}

internal sealed class FunctionBars : ITagger<InterLineAdornmentTag>
{
    /// <summary>The developer has stopped typing or moving.</summary>
    private static readonly TimeSpan Pause = TimeSpan.FromMilliseconds(300);

    /// <summary>The solution takes a while to load: a file with no functions is looked at again, a few times.</summary>
    private static readonly TimeSpan Again = TimeSpan.FromSeconds(3);
    private const int Times = 10;
    private readonly IWpfTextView view;
    private readonly ITextBuffer buffer;
    private readonly DispatcherTimer timer;

    /// <summary>The functions, and the text where they were read.</summary>
    private IReadOnlyList<CodeBlock> blocks = [];
    private ITextSnapshot read;
    private int tries;
    private bool reading;

    /// <summary>What is drawn now, to draw again only when it changes.</summary>
    private string shown = "";

    /// <summary>The same tag while its function is the same: a new one would blink.</summary>
    private Dictionary<string, InterLineAdornmentTag> tags = [];

    public FunctionBars(IWpfTextView view, ITextBuffer buffer)
    {
        this.view = view;
        this.buffer = buffer;
        read = buffer.CurrentSnapshot;
        timer = new DispatcherTimer(DispatcherPriority.Background) { Interval = Pause };
        timer.Tick += (_, _) => Look();
        Proposals.Follow(view, Start); // also calls it when the package is ready
        view.Caret.PositionChanged += OnMoved;
        buffer.Changed += OnChanged;
        view.Closed += OnClosed;
    }

    public event EventHandler<SnapshotSpanEventArgs>? TagsChanged;

    private static ClientSettings? Settings => DevFactoryPackage.Current?.Settings;

    private void OnMoved(object sender, EventArgs e) => Wait(Pause);

    private void OnChanged(object sender, EventArgs e) => Wait(Pause);

    private void OnClosed(object sender, EventArgs e)
    {
        timer.Stop();
        view.Caret.PositionChanged -= OnMoved;
        buffer.Changed -= OnChanged;
        view.Closed -= OnClosed;
        if (Settings is { } settings)
        {
            settings.Saved -= Look;
        }
    }

    private void Start()
    {
        if (Settings is { } settings)
        {
            settings.Saved -= Look; // once, however many times it is called
            settings.Saved += Look;
        }
        Look();
    }

    private void Wait(TimeSpan time)
    {
        timer.Stop();
        timer.Interval = time;
        timer.Start();
    }

    /// <summary>Reads the functions if the text is another, and draws if what is to be seen is another.</summary>
    private void Look()
    {
        timer.Stop();
        if (view.IsClosed || DevFactoryPackage.Current is not { } package || EditorViews.PathOf(buffer) is not { } path)
        {
            return;
        }
        var now = buffer.CurrentSnapshot;
        if (package.Settings.FunctionButtons != "off" && !reading && (read != now || (blocks.Count == 0 && tries < Times)))
        {
            reading = true;
            package.Run(async () =>
            {
                try
                {
                    var found = await package.Ide.BlocksAsync(path, CancellationToken.None);
                    (blocks, read) = (found, now);
                    tries = found.Count == 0 ? tries + 1 : 0;
                }
                finally
                {
                    reading = false;
                }
                Draw();
                if (buffer.CurrentSnapshot != now)
                {
                    Wait(Pause);
                }
                else if (blocks.Count == 0 && tries < Times)
                {
                    Wait(Again);
                }
            });
        }
        Draw();
    }

    private void Draw()
    {
        var what = string.Join("\n", Visible().Select(KeyOf));
        if (what != shown && !view.IsClosed)
        {
            shown = what;
            var snapshot = buffer.CurrentSnapshot;
            TagsChanged?.Invoke(this, new SnapshotSpanEventArgs(new SnapshotSpan(snapshot, 0, snapshot.Length)));
        }
    }

    private static string KeyOf(CodeBlock block) => $"{block.Line} {block.Name}";

    /// <summary>The functions with buttons. None while there are changes to decide: those buttons are the ones that matter.</summary>
    private IEnumerable<CodeBlock> Visible()
    {
        if (Settings is not { } settings || settings.FunctionButtons == "off" || Proposals.Of(EditorViews.PathOf(buffer)).Count > 0)
        {
            return [];
        }
        // The first line has no line before to put them under.
        var possible = blocks.Where(b => b.Line > 0 && b.Line < read.LineCount);
        if (settings.FunctionButtons == "all")
        {
            return possible;
        }
        if (view.BufferGraph.MapDownToBuffer(view.Caret.Position.BufferPosition, PointTrackingMode.Positive, buffer, PositionAffinity.Successor) is not { } caret)
        {
            return [];
        }
        return CodeBlock.At(possible, caret.TranslateTo(read, PointTrackingMode.Positive).GetContainingLine().LineNumber) is { } block ? [block] : [];
    }

    public IEnumerable<ITagSpan<InterLineAdornmentTag>> GetTags(NormalizedSnapshotSpanCollection spans)
    {
        if (spans.Count == 0 || EditorViews.PathOf(buffer) is not { } path)
        {
            return [];
        }
        var snapshot = spans[0].Snapshot;
        var result = new List<ITagSpan<InterLineAdornmentTag>>();
        var used = new Dictionary<string, InterLineAdornmentTag>();
        var height = Math.Max(18, Math.Ceiling(view.LineHeight) + 2);
        foreach (var block in Visible())
        {
            // Under the line before: "N references" (CodeLens) goes over its own.
            var before = read.GetLineFromLineNumber(block.Line - 1).Start.TranslateTo(snapshot, PointTrackingMode.Negative).GetContainingLine();
            var key = KeyOf(block);
            if (used.ContainsKey(key))
            {
                continue;
            }
            if (!tags.TryGetValue(key, out var tag))
            {
                tag = new InterLineAdornmentTag((_, _, _) => Bar(path, block, height), isAboveLine: false, height, HorizontalPositioningMode.ViewRelative, IndentOf(block), null);
            }
            used[key] = tag;
            var span = new SnapshotSpan(before.Start, 0);
            if (spans.Any(s => s.IntersectsWith(span)))
            {
                result.Add(new TagSpan<InterLineAdornmentTag>(span, tag));
            }
        }
        tags = used;
        return result;
    }

    /// <summary>Where the code of the function starts, in pixels.</summary>
    private double IndentOf(CodeBlock block)
    {
        var columns = 0;
        var tab = view.Options.GetOptionValue(DefaultOptions.TabSizeOptionId);
        foreach (var letter in read.GetLineFromLineNumber(block.Line).GetText().TakeWhile(char.IsWhiteSpace))
        {
            columns += letter == '\t' ? tab - (columns % tab) : 1;
        }
        return columns * view.FormattedLineSource.ColumnWidth;
    }

    private static UIElement Bar(string path, CodeBlock block, double height)
    {
        Button Action(string text, string about, string action)
        {
            var button = Buttons.Small(text, about);
            button.Click += (_, _) => Run(path, block, action);
            return button;
        }
        string Label(string mode) => Mode.All.First(m => m.Id == mode).Texts.Label;
        var row = new StackPanel { Orientation = Orientation.Horizontal, Height = height, Cursor = Cursors.Arrow, Opacity = 0.85 };
        row.Children.Add(Action(T("Explain"), T("Patogramer: explain {0}", block.Name), "ask"));
        row.Children.Add(Action(Label("tests"), T("Patogramer: write tests for {0}", block.Name), "tests"));
        row.Children.Add(Action(Label("fix"), T("Patogramer: look for bugs in {0}", block.Name), "fix"));
        var more = Buttons.Small(T("More…"), T("Refactor, document or give it to the agent"));
        more.Click += (_, _) =>
        {
            row.Children.Remove(more);
            foreach (var mode in new[] { "refactor", "document" })
            {
                row.Children.Add(Action(Label(mode), $"Patogramer: {Label(mode)}", mode));
            }
            row.Children.Add(Action(T("Why is it like this? (Git)"), T("Why is it like this? (Git)"), "why"));
            row.Children.Add(Action(T("Give it to the agent"), T("Give it to the agent"), "agent"));
        };
        row.Children.Add(more);
        return row;
    }

    private static void Run(string path, CodeBlock block, string action)
    {
        if (DevFactoryPackage.Current is not { } package)
        {
            return;
        }
        package.Run(async () =>
        {
            if (action == "agent")
            {
                await package.Ide.SelectLinesAsync(path, block.Start, block.End);
                await package.ShowPanelAsync("agent", $"{T("In {0}:", block.Name)} "); // the task is for the developer to write
                return;
            }
            await package.ShowPanelAsync();
            if (action == "why")
            {
                await package.Controller.Shortcuts.WhyAsync(path, block.Start, block.End);
                return;
            }
            await package.Controller.Shortcuts.RunOnFunctionAsync(path, block, action);
        });
    }
}
