using DevFactory.Core;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.FindSymbols;
using Microsoft.VisualStudio.LanguageServices;
using Microsoft.VisualStudio.Shell;
using Microsoft.VisualStudio.Shell.Interop;
using Microsoft.VisualStudio.Shell.TableControl;
using Microsoft.VisualStudio.Shell.TableManager;

using Workspace = DevFactory.Core.Workspace;

namespace DevFactory.VisualStudio;

/// <summary>What Visual Studio knows about the code: the Error List, the build and (C#, Visual Basic) the names.</summary>
internal sealed partial class Ide
{
    private IReadOnlyCollection<ITableEntryHandle> entries = [];

    // --- Error List -------------------------------------------------------------------------------------
    private void WatchErrorList()
    {
        ThreadHelper.ThrowIfNotOnUIThread();
        if (Package.GetGlobalService(typeof(SVsErrorList)) is IErrorList { TableControl: { } table })
        {
            // Everything it has, whatever the developer filters.
            table.EntriesChanged += (_, e) => entries = e.AllEntries;
        }
    }

    /// <summary>The errors and warnings of a file now.</summary>
    public List<Problem> ProblemsOf(IReadOnlyList<string> paths)
    {
        var problems = new List<Problem>();
        foreach (var entry in entries)
        {
            if (entry.TryGetValue(StandardTableKeyNames.DocumentName, out string? path) && path is not null && paths.Any(p => Workspace.SamePath(p, path))
                && entry.TryGetValue(StandardTableKeyNames.ErrorSeverity, out __VSERRORCATEGORY severity) && severity != __VSERRORCATEGORY.EC_MESSAGE
                && entry.TryGetValue(StandardTableKeyNames.Text, out string? text) && text is not null)
            {
                entry.TryGetValue(StandardTableKeyNames.Line, out int line);
                entry.TryGetValue(StandardTableKeyNames.ErrorCode, out string? code);
                entry.TryGetValue(StandardTableKeyNames.BuildTool, out string? tool);
                problems.Add(new Problem(path, line + 1, severity == __VSERRORCATEGORY.EC_ERROR, text, tool, code));
            }
        }
        // The build and the live analysis report the same error twice.
        return problems.GroupBy(p => (p.Path.ToLowerInvariant(), p.Line, p.Code, p.Message)).Select(g => g.First()).OrderBy(p => p.IsError ? 0 : 1).ToList();
    }

    public Task<IReadOnlyList<Problem>> ProblemsAsync(IReadOnlyList<string> paths) => System.Threading.Tasks.Task.FromResult<IReadOnlyList<Problem>>(ProblemsOf(paths));

    /// <summary>The text of the Output window's Build pane.</summary>
    public static string BuildOutput()
    {
        ThreadHelper.ThrowIfNotOnUIThread();
        try
        {
            var dte = (EnvDTE80.DTE2)Package.GetGlobalService(typeof(EnvDTE.DTE));
            var build = Microsoft.VisualStudio.VSConstants.OutputWindowPaneGuid.BuildOutputPane_guid;
            foreach (EnvDTE.OutputWindowPane pane in dte.ToolWindows.OutputWindow.OutputWindowPanes)
            {
                if (Guid.TryParse(pane.Guid, out var guid) && guid == build)
                {
                    var text = pane.TextDocument;
                    return text.StartPoint.CreateEditPoint().GetText(text.EndPoint);
                }
            }
        }
        catch (System.Runtime.InteropServices.COMException)
        {
            // no output window
        }
        return "";
    }

    // --- Names ------------------------------------------------------------------------------------------
    public Task<IReadOnlyList<string>> DefinitionsAsync(ActiveEditor editor, CancellationToken ct) => RoslynAsync<string>(workspace => System.Threading.Tasks.Task.Run<IReadOnlyList<string>>(async () =>
    {
        var solution = workspace.CurrentSolution;
        if (solution.GetDocumentIdsWithFilePath(editor.Path).FirstOrDefault() is not { } id || solution.GetDocument(id) is not { SupportsSemanticModel: true } document)
        {
            return [];
        }
        var text = await document.GetTextAsync(ct);
        var model = await document.GetSemanticModelAsync(ct);
        var root = await document.GetSyntaxRootAsync(ct);
        if (model is null || root is null || text.Lines.Count == 0)
        {
            return [];
        }
        var (first, last) = editor.HasSelection ? (editor.StartLine, editor.EndLine) : (editor.CaretLine - 15, editor.CaretLine + 15);
        int Limit(int line) => Math.Max(0, Math.Min(line, text.Lines.Count - 1));
        var span = Microsoft.CodeAnalysis.Text.TextSpan.FromBounds(text.Lines[Limit(first)].Start, text.Lines[Limit(last)].End);
        var names = ContextText.Identifiers(text.ToString(span));
        var files = new List<string>();
        foreach (var token in root.DescendantTokens(span).Where(t => names.Contains(t.ValueText)))
        {
            ct.ThrowIfCancellationRequested();
            if (token.Parent is { } node && model.GetSymbolInfo(node, ct).Symbol is { } symbol and not INamespaceSymbol)
            {
                files.AddRange(symbol.DeclaringSyntaxReferences.Select(r => r.SyntaxTree.FilePath).Where(p => !string.IsNullOrEmpty(p)).Distinct());
            }
        }
        return files;
    }, ct));

    public Task<IReadOnlyList<Mention>> SymbolsAsync(string query, int max, CancellationToken ct) => RoslynAsync<Mention>(workspace => System.Threading.Tasks.Task.Run<IReadOnlyList<Mention>>(async () =>
    {
        var symbols = await SymbolFinder.FindSourceDeclarationsWithPatternAsync(workspace.CurrentSolution, query, SymbolFilter.TypeAndMember, ct);
        return symbols
            .Select(s => (Symbol: s, Place: s.Locations.FirstOrDefault(l => l.IsInSource)))
            .Where(s => s.Place is not null && File.Exists(s.Place.SourceTree!.FilePath))
            .Take(max)
            .Select(s => new Mention("symbol", s.Symbol.ToDisplayString(SymbolDisplayFormat.CSharpShortErrorMessageFormat), "", s.Place!.SourceTree!.FilePath, s.Place.GetLineSpan().StartLinePosition.Line + 1))
            .ToList();
    }, ct));

    /// <summary>Nothing if this Visual Studio has no C# or Visual Basic.</summary>
    private async Task<IReadOnlyList<TResult>> RoslynAsync<TResult>(Func<VisualStudioWorkspace, Task<IReadOnlyList<TResult>>> ask)
    {
        try
        {
            return await AskAsync(ask);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            ActivityLog.TryLogWarning("DevFactory", ex.ToString());
            return [];
        }
    }

    [System.Runtime.CompilerServices.MethodImpl(System.Runtime.CompilerServices.MethodImplOptions.NoInlining)]
    private Task<IReadOnlyList<TResult>> AskAsync<TResult>(Func<VisualStudioWorkspace, Task<IReadOnlyList<TResult>>> ask) => ask(components.GetService<VisualStudioWorkspace>());
}
