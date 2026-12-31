using System.ComponentModel.Composition;
using System.Windows.Media;
using Patogramer.Core;
using Microsoft.VisualStudio.PlatformUI;
using Microsoft.VisualStudio.Text;
using Microsoft.VisualStudio.Text.Classification;
using Microsoft.VisualStudio.Text.Editor;
using Microsoft.VisualStudio.Text.Tagging;
using Microsoft.VisualStudio.Utilities;

namespace Patogramer.VisualStudio;

/// <summary>
/// The colors of the proposed lines: the background, and the bar and scroll bar mark (Foreground). They can be
/// changed in Tools > Options > Environment > Fonts and Colors.
/// </summary>
internal static class MarkColors
{
    public const string Added = "Patogramer.Added", Deleted = "Patogramer.Deleted", Modified = "Patogramer.Modified";

    public static string NameOf(HunkKind kind) => kind switch { HunkKind.Add => Added, HunkKind.Delete => Deleted, _ => Modified };

    public static string SignOf(HunkKind kind) => kind switch { HunkKind.Add => "+", HunkKind.Delete => "−", _ => "~" };

    /// <summary>The bar's color (opaque) and the background (translucent, so the text stays readable over it).</summary>
    public static (Brush Bar, Brush Background) Of(IEditorFormatMap map, HunkKind kind)
    {
        var properties = map.GetProperties(NameOf(kind));
        Color Read(string key, Color fallback) => properties[key] switch { Color color => color, SolidColorBrush brush => brush.Color, _ => fallback };
        var bar = Read(EditorFormatDefinition.ForegroundColorId, Default(kind, Theme.Dark));
        var background = Read(EditorFormatDefinition.BackgroundColorId, bar);
        background.A = 0x47;
        return (Frozen(bar), Frozen(background));
    }

    public static Color Default(HunkKind kind, bool dark) => (Color)ColorConverter.ConvertFromString(kind switch
    {
        HunkKind.Add => dark ? "#2ea043" : "#1a7f37",
        HunkKind.Delete => dark ? "#f85149" : "#cf222e",
        _ => dark ? "#d29922" : "#9a6700",
    });

    private static Brush Frozen(Color color)
    {
        var brush = new SolidColorBrush(color);
        brush.Freeze();
        return brush;
    }

    internal abstract class Definition : EditorFormatDefinition
    {
        protected Definition(HunkKind kind, string name)
        {
            DisplayName = name;
            ForegroundColor = Default(kind, Theme.Dark);
            BackgroundColor = ForegroundColor;
            ForegroundCustomizable = true;
            BackgroundCustomizable = true;
        }
    }

    [Export(typeof(EditorFormatDefinition))]
    [Name(Added)]
    [UserVisible(true)]
    internal sealed class AddedDefinition() : Definition(HunkKind.Add, "Patogramer: added lines");

    [Export(typeof(EditorFormatDefinition))]
    [Name(Deleted)]
    [UserVisible(true)]
    internal sealed class DeletedDefinition() : Definition(HunkKind.Delete, "Patogramer: removed lines");

    [Export(typeof(EditorFormatDefinition))]
    [Name(Modified)]
    [UserVisible(true)]
    internal sealed class ModifiedDefinition() : Definition(HunkKind.Modify, "Patogramer: changed lines");
}

/// <summary>The marks in the scroll bar.</summary>
[Export(typeof(IViewTaggerProvider))]
[ContentType("text")]
[TagType(typeof(IOverviewMarkTag))]
[TextViewRole(PredefinedTextViewRoles.Document)]
internal sealed class OverviewProvider : IViewTaggerProvider
{
    public ITagger<T>? CreateTagger<T>(ITextView view, ITextBuffer buffer) where T : ITag =>
        buffer == view.TextDataModel.DocumentBuffer
            ? new HunkTagger<IOverviewMarkTag>(view, buffer, (hunk, _) => new OverviewMarkTag(MarkColors.NameOf(hunk.Kind)), eachLine: false) as ITagger<T>
            : null;
}

/// <summary>Gives a tag for each block (or each of its lines), and says when they change.</summary>
internal sealed class HunkTagger<TTag> : ITagger<TTag> where TTag : ITag
{
    private readonly ITextBuffer buffer;
    private readonly Func<Hunk, int, TTag> tag;
    private readonly bool eachLine;

    public HunkTagger(ITextView view, ITextBuffer buffer, Func<Hunk, int, TTag> tag, bool eachLine)
    {
        this.buffer = buffer;
        this.tag = tag;
        this.eachLine = eachLine;
        Proposals.Follow(view, () => TagsChanged?.Invoke(this, new SnapshotSpanEventArgs(new SnapshotSpan(buffer.CurrentSnapshot, 0, buffer.CurrentSnapshot.Length))));
    }

    public event EventHandler<SnapshotSpanEventArgs>? TagsChanged;

    public IEnumerable<ITagSpan<TTag>> GetTags(NormalizedSnapshotSpanCollection spans)
    {
        if (spans.Count == 0)
        {
            yield break;
        }
        var snapshot = spans[0].Snapshot;
        foreach (var hunk in Proposals.Of(EditorViews.PathOf(buffer)))
        {
            var last = Math.Min(hunk.Start + Math.Max(1, hunk.Length), snapshot.LineCount) - 1;
            for (var number = hunk.Start; number <= last; number++)
            {
                var line = snapshot.GetLineFromLineNumber(number);
                var span = eachLine ? line.Extent : new SnapshotSpan(line.Start, snapshot.GetLineFromLineNumber(last).End);
                if (spans.IntersectsWith(new NormalizedSnapshotSpanCollection(span)))
                {
                    yield return new TagSpan<TTag>(span, tag(hunk, number));
                }
                if (!eachLine)
                {
                    break;
                }
            }
        }
    }
}

/// <summary>The proposed blocks of the open files, for everything that draws in the editor.</summary>
internal static class Proposals
{
    public static InlinePreviews? Previews => PatogramerPackage.Current?.Controller.Previews;

    public static IReadOnlyList<Hunk> Of(string? path) => path is null ? [] : Previews?.HunksOf(path) ?? [];

    /// <summary>Calls <paramref name="changed"/> when the blocks of the view's file change, until it is closed.</summary>
    public static void Follow(ITextView view, Action changed)
    {
        void OnChanged(string path)
        {
            if (!view.IsClosed && EditorViews.PathOf(view) is { } mine && Workspace.SamePath(mine, path))
            {
                changed();
            }
        }
        void Start()
        {
            PatogramerPackage.Started -= Start;
            if (Previews is { } previews && !view.IsClosed)
            {
                previews.Changed += OnChanged;
                view.Closed += (_, _) => previews.Changed -= OnChanged;
                changed();
            }
        }
        if (Previews is null)
        {
            PatogramerPackage.Started += Start; // the editor was here before the package
        }
        else
        {
            Start();
        }
    }

    /// <summary>Runs something on the proposal; errors go to the status bar.</summary>
    public static void Run(Func<InlinePreviews, System.Threading.Tasks.Task> action)
    {
        if (PatogramerPackage.Current is { } package)
        {
            package.Run(() => action(package.Controller.Previews));
        }
    }
}
