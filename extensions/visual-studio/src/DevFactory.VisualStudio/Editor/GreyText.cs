using System.ComponentModel.Composition;
using Microsoft.VisualStudio.Language.Proposals;
using Microsoft.VisualStudio.Shell;
using Microsoft.VisualStudio.Text;
using Microsoft.VisualStudio.Text.Editor;
using Microsoft.VisualStudio.Utilities;

namespace DevFactory.VisualStudio;

/// <summary>Code in grey at the caret while the developer types: Visual Studio draws it, and Tab accepts it.</summary>
[Export(typeof(ProposalSourceProviderBase))]
[Name(SourceName)]
[ContentType("text")]
internal sealed class GreyTextProvider : ProposalSourceProviderBase
{
    private const string SourceName = "Patogramer";

    public override Task<ProposalSourceBase?> GetProposalSourceAsync(ITextView view, CancellationToken cancel) =>
        Task.FromResult<ProposalSourceBase?>(EditorViews.PathOf(view) is null ? null : view.Properties.GetOrCreateSingletonProperty(() => new Source(view)));

    private sealed class Source : ProposalSourceBase
    {
        private readonly ITextView view;

        /// <summary>What is in grey: if it goes into the file at once, it was accepted.</summary>
        private string offered = "";

        public Source(ITextView view)
        {
            this.view = view;
            view.TextBuffer.Changed += OnChanged;
            view.Closed += (_, _) => view.TextBuffer.Changed -= OnChanged;
        }

        private void OnChanged(object sender, TextContentChangedEventArgs e)
        {
            if (offered.Length > 1 && e.Changes.Count == 1 && e.Changes[0].NewText.EndsWith(offered, StringComparison.Ordinal))
            {
                offered = "";
                DevFactoryPackage.Current?.Controller.Completions.Accepted();
            }
        }

        public override async Task<ProposalCollectionBase?> RequestProposalsAsync(
            VirtualSnapshotPoint caret, CompletionState? completionState, ProposalScenario scenario, char triggeringCharacter, CancellationToken cancel)
        {
            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync(cancel);
            if (DevFactoryPackage.Current?.Controller is not { Typing.On: true, Completions: { } completions } || EditorViews.PathOf(view) is not { } path || caret.IsInVirtualSpace)
            {
                return null;
            }
            var snapshot = caret.Position.Snapshot;
            var text = snapshot.GetText();
            var position = caret.Position.Position;
            if (completionState is not null)
            {
                // The list of names is open: what goes after the one that is chosen there.
                var word = completionState.ApplicableToSpan;
                if (word.End != caret.Position || string.IsNullOrEmpty(completionState.SelectedItem))
                {
                    return null;
                }
                text = text.Substring(0, word.Start) + completionState.SelectedItem + text.Substring(word.End);
                position = word.Start + completionState.SelectedItem.Length;
            }
            var suggested = await completions.SuggestAsync(path, text, position, scenario == ProposalScenario.ExplicitInvocation, cancel);
            if (suggested.Length == 0)
            {
                return null;
            }
            if (snapshot.GetLineFromLineNumber(0).GetLineBreakText() == "\r\n")
            {
                suggested = suggested.Replace("\n", "\r\n");
            }
            var proposal = Proposal.TryCreateProposal(
                SourceName, [new ProposedEdit(new SnapshotSpan(caret.Position, 0), suggested)], caret, completionState, ProposalFlags.SingleTabToAccept);
            offered = proposal is null ? "" : suggested;
            return proposal is null ? null : new ProposalCollection(SourceName, [proposal]);
        }
    }
}
