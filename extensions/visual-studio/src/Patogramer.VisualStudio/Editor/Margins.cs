using System.ComponentModel.Composition;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using Patogramer.Core;
using Microsoft.VisualStudio.Language.Intellisense;
using Microsoft.VisualStudio.Language.StandardClassification;
using Microsoft.VisualStudio.Text;
using Microsoft.VisualStudio.Text.Adornments;
using Microsoft.VisualStudio.Text.Classification;
using Microsoft.VisualStudio.Text.Editor;
using Microsoft.VisualStudio.Text.Formatting;
using Microsoft.VisualStudio.Text.Tagging;
using Microsoft.VisualStudio.Utilities;

namespace Patogramer.VisualStudio;

internal sealed class SignTag(HunkKind kind) : IGlyphTag
{
    public HunkKind Kind { get; } = kind;
}

/// <summary>+, − and ~ in the margin of the proposed lines (not only colors).</summary>
[Export(typeof(IViewTaggerProvider))]
[ContentType("text")]
[TagType(typeof(SignTag))]
[TextViewRole(PredefinedTextViewRoles.Document)]
internal sealed class SignProvider : IViewTaggerProvider
{
    public ITagger<T>? CreateTagger<T>(ITextView view, ITextBuffer buffer) where T : ITag =>
        buffer == view.TextDataModel.DocumentBuffer ? new HunkTagger<SignTag>(view, buffer, (hunk, _) => new SignTag(hunk.Kind), eachLine: true) as ITagger<T> : null;
}

[Export(typeof(IGlyphFactoryProvider))]
[Name("Patogramer.Signs")]
[Order(Before = "VsTextMarker")]
[ContentType("text")]
[TagType(typeof(SignTag))]
internal sealed class SignGlyphProvider : IGlyphFactoryProvider, IGlyphFactory
{
    [Import]
    internal IEditorFormatMapService Formats { get; set; } = null!;

    public IGlyphFactory GetGlyphFactory(IWpfTextView view, IWpfTextViewMargin margin) => this;

    public UIElement? GenerateGlyph(IWpfTextViewLine line, IGlyphTag tag) => tag is not SignTag sign ? null : new TextBlock
    {
        Text = MarkColors.SignOf(sign.Kind),
        Foreground = MarkColors.Of(Formats.GetEditorFormatMap("text"), sign.Kind).Bar,
        FontWeight = FontWeights.Bold,
        FontSize = 14,
        Width = 16,
        TextAlignment = TextAlignment.Center,
        IsHitTestVisible = false,
    };
}

/// <summary>With the mouse over a proposed block: what was there before.</summary>
[Export(typeof(IAsyncQuickInfoSourceProvider))]
[Name("Patogramer.Before")]
[ContentType("text")]
[Order(Before = "default")]
internal sealed class BeforeProvider : IAsyncQuickInfoSourceProvider
{
    public IAsyncQuickInfoSource TryCreateQuickInfoSource(ITextBuffer buffer) => new Source(buffer);

    private sealed class Source(ITextBuffer buffer) : IAsyncQuickInfoSource
    {
        public Task<QuickInfoItem?> GetQuickInfoItemAsync(IAsyncQuickInfoSession session, CancellationToken cancellationToken)
        {
            QuickInfoItem? item = null;
            var snapshot = buffer.CurrentSnapshot;
            if (session.GetTriggerPoint(snapshot) is { } point && EditorViews.PathOf(buffer) is { } path)
            {
                var number = point.GetContainingLine().LineNumber;
                if (Proposals.Of(path).FirstOrDefault(h => h.Contains(number)) is { Kind: not HunkKind.Add } hunk)
                {
                    var last = Math.Min(hunk.Start + hunk.Length, snapshot.LineCount) - 1;
                    var span = snapshot.CreateTrackingSpan(Span.FromBounds(snapshot.GetLineFromLineNumber(hunk.Start).Start, snapshot.GetLineFromLineNumber(last).End), SpanTrackingMode.EdgeInclusive);
                    object content = hunk.Kind == HunkKind.Delete
                        ? $"Patogramer: {T("Keep removes these lines; Discard leaves them.")}"
                        : new ContainerElement(ContainerElementStyle.Stacked, $"Patogramer: {T("Before the change:")}",
                            new ClassifiedTextElement(new ClassifiedTextRun(PredefinedClassificationTypeNames.Other, string.Join("\n", hunk.OldLines.Take(20)), ClassifiedTextRunStyle.UseClassificationFont)));
                    item = new QuickInfoItem(span, content);
                }
            }
            return Task.FromResult(item);
        }

        public void Dispose()
        {
        }
    }
}

/// <summary>Alt+Y keeps, Alt+N discards, Alt+] and Alt+[ move. Only in files with proposed changes.</summary>
[Export(typeof(IKeyProcessorProvider))]
[Name("Patogramer.Keys")]
[ContentType("text")]
[TextViewRole(PredefinedTextViewRoles.Document)]
internal sealed class ProposalKeysProvider : IKeyProcessorProvider
{
    public KeyProcessor GetAssociatedProcessor(IWpfTextView view) => new ProposalKeys(view);

    private sealed class ProposalKeys(IWpfTextView view) : KeyProcessor
    {
        public override void PreviewKeyDown(KeyEventArgs args)
        {
            if (Keyboard.Modifiers != ModifierKeys.Alt || Proposals.Of(EditorViews.PathOf(view)).Count == 0)
            {
                return;
            }
            Func<InlinePreviews, System.Threading.Tasks.Task>? action = args.SystemKey switch
            {
                Key.Y => p => p.DecideAtCaretAsync(true),
                Key.N => p => p.DecideAtCaretAsync(false),
                Key.OemCloseBrackets => p => p.MoveAsync(1),
                Key.OemOpenBrackets => p => p.MoveAsync(-1),
                _ => null,
            };
            if (action is not null)
            {
                args.Handled = true;
                Proposals.Run(action);
            }
        }
    }
}
