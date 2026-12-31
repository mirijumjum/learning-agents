using System.ComponentModel.Composition;
using Patogramer.Core;
using Microsoft.VisualStudio.Imaging.Interop;
using Microsoft.VisualStudio.Language.Intellisense;
using Microsoft.VisualStudio.Shell;
using Microsoft.VisualStudio.Text;
using Microsoft.VisualStudio.Text.Editor;
using Microsoft.VisualStudio.Utilities;

namespace Patogramer.VisualStudio;

/// <summary>"Patogramer: fix …" and "explain …" in the lightbulb of every line with an error or a warning.</summary>
[Export(typeof(ISuggestedActionsSourceProvider))]
[Name("Patogramer.Lightbulb")]
[ContentType("text")]
internal sealed class LightbulbProvider : ISuggestedActionsSourceProvider
{
    public ISuggestedActionsSource? CreateSuggestedActionsSource(ITextView view, ITextBuffer buffer) =>
        buffer == view.TextDataModel.DocumentBuffer && EditorViews.PathOf(buffer) is not null ? new Source(buffer) : null;

    private sealed class Source(ITextBuffer buffer) : ISuggestedActionsSource
    {
        public event EventHandler<EventArgs>? SuggestedActionsChanged
        {
            add { }
            remove { }
        }

        private List<Problem> Problems(SnapshotSpan range)
        {
            if (PatogramerPackage.Current is not { } package || EditorViews.PathOf(buffer) is not { } path)
            {
                return [];
            }
            int first = range.Start.GetContainingLine().LineNumber + 1, last = range.End.GetContainingLine().LineNumber + 1;
            return package.Ide.ProblemsOf([path]).Where(p => p.Line >= first && p.Line <= last).Take(2).ToList();
        }

        public async Task<bool> HasSuggestedActionsAsync(ISuggestedActionCategorySet categories, SnapshotSpan range, CancellationToken cancellationToken)
        {
            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync(cancellationToken);
            return Problems(range).Count > 0;
        }

        public IEnumerable<SuggestedActionSet> GetSuggestedActions(ISuggestedActionCategorySet categories, SnapshotSpan range, CancellationToken cancellationToken)
        {
            var actions = Problems(range).SelectMany(p => new[] { new Action(p, explain: false), new Action(p, explain: true) }).ToList();
            return actions.Count == 0 ? [] : [new SuggestedActionSet(PredefinedSuggestedActionCategoryNames.ErrorFix, actions, "Patogramer", SuggestedActionSetPriority.Low)];
        }

        public bool TryGetTelemetryId(out Guid telemetryId)
        {
            telemetryId = Guid.Empty;
            return false;
        }

        public void Dispose()
        {
        }
    }

    private sealed class Action(Problem problem, bool explain) : ISuggestedAction
    {
        public string DisplayText => explain ? T("Patogramer: explain “{0}”", Short(problem.Message)) : T("Patogramer: fix “{0}”", Short(problem.Message));

        public bool HasActionSets => false;

        public bool HasPreview => false;

        public string? IconAutomationText => null;

        public ImageMoniker IconMoniker => default;

        public string? InputGestureText => null;

        public Task<IEnumerable<SuggestedActionSet>?> GetActionSetsAsync(CancellationToken cancellationToken) => System.Threading.Tasks.Task.FromResult<IEnumerable<SuggestedActionSet>?>(null);

        public Task<object?> GetPreviewAsync(CancellationToken cancellationToken) => System.Threading.Tasks.Task.FromResult<object?>(null);

        /// <summary>Visual Studio waits for this behind a dialog: only start the work here.</summary>
        public void Invoke(CancellationToken cancellationToken)
        {
            if (PatogramerPackage.Current is { } package)
            {
                package.Run(async () =>
                {
                    await package.ShowPanelAsync();
                    await package.Controller.Shortcuts.FixProblemAsync(problem, explain);
                });
            }
        }

        public bool TryGetTelemetryId(out Guid telemetryId)
        {
            telemetryId = Guid.Empty;
            return false;
        }

        public void Dispose()
        {
        }

        private static string Short(string text)
        {
            var line = text.Split('\n')[0].Trim();
            return line.Length > 60 ? line.Substring(0, 59) + "…" : line;
        }
    }
}
