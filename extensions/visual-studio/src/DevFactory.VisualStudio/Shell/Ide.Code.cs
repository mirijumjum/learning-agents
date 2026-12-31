using DevFactory.Core;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.FindSymbols;
using Microsoft.CodeAnalysis.Rename;
using Microsoft.CodeAnalysis.Text;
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
    /// <summary>More projects than these take too long to compile for a question.</summary>
    private const int MaxProjects = 8;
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

    /// <summary>The errors and warnings of some files now (null: of all).</summary>
    public List<Problem> ProblemsOf(IReadOnlyList<string>? paths)
    {
        var problems = new List<Problem>();
        foreach (var entry in entries)
        {
            if (entry.TryGetValue(StandardTableKeyNames.DocumentName, out string? path) && !string.IsNullOrEmpty(path) && (paths is null ? Path.IsPathRooted(path) : paths.Any(p => Workspace.SamePath(p, path!)))
                && entry.TryGetValue(StandardTableKeyNames.ErrorSeverity, out __VSERRORCATEGORY severity) && severity != __VSERRORCATEGORY.EC_MESSAGE
                && entry.TryGetValue(StandardTableKeyNames.Text, out string? text) && text is not null)
            {
                entry.TryGetValue(StandardTableKeyNames.Line, out int line);
                entry.TryGetValue(StandardTableKeyNames.ErrorCode, out string? code);
                entry.TryGetValue(StandardTableKeyNames.BuildTool, out string? tool);
                problems.Add(new Problem(path!, line + 1, severity == __VSERRORCATEGORY.EC_ERROR, text, tool, code));
            }
        }
        // The build and the live analysis report the same error twice.
        return problems.GroupBy(p => (p.Path.ToLowerInvariant(), p.Line, p.Code, p.Message)).Select(g => g.First()).OrderBy(p => p.IsError ? 0 : 1).ToList();
    }

    public Task<IReadOnlyList<Problem>> ProblemsAsync(IReadOnlyList<string>? paths) => System.Threading.Tasks.Task.FromResult<IReadOnlyList<Problem>>(ProblemsOf(paths));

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

    /// <summary>The functions, methods and classes of a file, in the order they are written.</summary>
    public Task<IReadOnlyList<CodeBlock>> BlocksAsync(string path, CancellationToken ct) => RoslynAsync<CodeBlock>(workspace => System.Threading.Tasks.Task.Run<IReadOnlyList<CodeBlock>>(async () =>
    {
        var solution = workspace.CurrentSolution;
        if (solution.GetDocumentIdsWithFilePath(path).FirstOrDefault() is not { } id || solution.GetDocument(id) is not { SupportsSemanticModel: true } document
            || await document.GetSemanticModelAsync(ct) is not { } model || await document.GetSyntaxRootAsync(ct) is not { } root)
        {
            return [];
        }
        var lines = (await document.GetTextAsync(ct)).Lines;
        var blocks = new Dictionary<int, CodeBlock>();
        var inside = new HashSet<SyntaxNode>(); // functions: what they have inside is not looked at
        foreach (var node in root.DescendantNodes(n => !inside.Contains(n)))
        {
            ct.ThrowIfCancellationRequested();
            var symbol = model.GetDeclaredSymbol(node, ct);
            var isMethod = symbol is IMethodSymbol { MethodKind: MethodKind.Ordinary or MethodKind.Constructor or MethodKind.StaticConstructor or MethodKind.Destructor or MethodKind.UserDefinedOperator or MethodKind.Conversion };
            if (!isMethod && symbol is not INamedTypeSymbol { TypeKind: TypeKind.Class or TypeKind.Struct or TypeKind.Module })
            {
                continue;
            }
            if (isMethod)
            {
                inside.Add(node);
            }
            if (symbol!.Locations.FirstOrDefault(l => l.SourceTree == root.SyntaxTree && node.Span.Contains(l.SourceSpan)) is { } place)
            {
                int LineOf(int position) => lines.GetLineFromPosition(position).LineNumber;
                var block = new CodeBlock(symbol is IMethodSymbol { MethodKind: not MethodKind.Ordinary } ? symbol.ContainingType.Name : symbol.Name, LineOf(place.SourceSpan.Start), LineOf(node.SpanStart), LineOf(node.Span.End));
                // Visual Basic has a node for the first line and another for the whole of it, the outer one first.
                if (block.End > block.Start && !blocks.ContainsKey(block.Line))
                {
                    blocks[block.Line] = block;
                }
            }
        }
        return blocks.Values.ToList();
    }, ct));

    private static IReadOnlyList<CodePlace> Places(IEnumerable<Location> locations) => locations
        .Where(l => l.IsInSource && File.Exists(l.SourceTree!.FilePath))
        .Select(l => new CodePlace(l.SourceTree!.FilePath, l.GetLineSpan().StartLinePosition.Line + 1)).Distinct().ToList();

    /// <summary>What a name at a line (1-based) refers to.</summary>
    private static async Task<ISymbol?> SymbolAtAsync(Solution solution, string path, int line, string name, CancellationToken ct)
    {
        foreach (var id in solution.GetDocumentIdsWithFilePath(path))
        {
            if (solution.GetDocument(id) is not { SupportsSemanticModel: true } document || await document.GetSyntaxRootAsync(ct) is not { } root)
            {
                continue;
            }
            var text = await document.GetTextAsync(ct);
            if (line < 1 || line > text.Lines.Count)
            {
                continue;
            }
            foreach (var token in root.DescendantTokens(text.Lines[line - 1].Span).Where(t => t.ValueText == name))
            {
                if (await SymbolFinder.FindSymbolAtPositionAsync(document, token.SpanStart, ct) is { } symbol)
                {
                    return symbol;
                }
            }
        }
        return null;
    }

    public Task<IReadOnlyList<CodePlace>> FindDefinitionAsync(string name, CancellationToken ct) => RoslynAsync<CodePlace>(workspace => System.Threading.Tasks.Task.Run(async () =>
    {
        var symbols = await SymbolFinder.FindSourceDeclarationsAsync(workspace.CurrentSolution, name, ignoreCase: false, ct);
        return Places(symbols.SelectMany(s => s.Locations));
    }, ct));

    public Task<IReadOnlyList<CodePlace>> FindReferencesAsync(string path, int line, string name, CancellationToken ct) =>
        RoslynAsync<CodePlace>(workspace => System.Threading.Tasks.Task.Run<IReadOnlyList<CodePlace>>(async () =>
        {
            var solution = workspace.CurrentSolution;
            if (await SymbolAtAsync(solution, path, line, name, ct) is not { } symbol)
            {
                return [];
            }
            var found = await SymbolFinder.FindReferencesAsync(symbol, solution, ct);
            return Places(found.SelectMany(r => r.Definition.Locations.Concat(r.Locations.Select(l => l.Location))));
        }, ct));

    public Task<IReadOnlyList<CodePlace>> FindImplementationsAsync(string path, int line, string name, CancellationToken ct) =>
        RoslynAsync<CodePlace>(workspace => System.Threading.Tasks.Task.Run<IReadOnlyList<CodePlace>>(async () =>
        {
            var solution = workspace.CurrentSolution;
            var found = new List<ISymbol>();
            switch (await SymbolAtAsync(solution, path, line, name, ct))
            {
                case INamedTypeSymbol { TypeKind: TypeKind.Interface } type:
                    found.AddRange(await SymbolFinder.FindDerivedInterfacesAsync(type, solution, cancellationToken: ct));
                    found.AddRange(await SymbolFinder.FindImplementationsAsync(type, solution, cancellationToken: ct));
                    break;
                case INamedTypeSymbol type:
                    found.AddRange(await SymbolFinder.FindDerivedClassesAsync(type, solution, cancellationToken: ct));
                    break;
                case { } member:
                    found.AddRange(await SymbolFinder.FindImplementationsAsync(member, solution, cancellationToken: ct));
                    found.AddRange(await SymbolFinder.FindOverridesAsync(member, solution, cancellationToken: ct));
                    break;
            }
            return Places(found.SelectMany(s => s.Locations));
        }, ct));

    public Task<IReadOnlyList<CodePlace>> FindCallsAsync(string path, int line, string name, bool callees, CancellationToken ct) =>
        RoslynAsync<CodePlace>(workspace => System.Threading.Tasks.Task.Run<IReadOnlyList<CodePlace>>(async () =>
        {
            var solution = workspace.CurrentSolution;
            if (await SymbolAtAsync(solution, path, line, name, ct) is not { } symbol)
            {
                return [];
            }
            if (!callees)
            {
                var callers = await SymbolFinder.FindCallersAsync(symbol, solution, ct);
                return callers.SelectMany(c => Places(c.Locations).Select(p => p with { Inside = c.CallingSymbol.Name })).Distinct().ToList();
            }
            var called = new List<Location>();
            foreach (var declared in symbol.DeclaringSyntaxReferences)
            {
                var node = await declared.GetSyntaxAsync(ct);
                // In Visual Basic it is only the first line: the whole of it is around.
                node = node.Language == LanguageNames.VisualBasic && node.Parent is { } around ? around : node;
                if (solution.GetDocument(node.SyntaxTree) is { } document && await document.GetSemanticModelAsync(ct) is { } model)
                {
                    called.AddRange(node.DescendantNodes().Select(n => model.GetSymbolInfo(n, ct).Symbol).OfType<IMethodSymbol>()
                        .Where(m => m.MethodKind is not (MethodKind.PropertyGet or MethodKind.PropertySet) && !SymbolEqualityComparer.Default.Equals(m, symbol)).SelectMany(m => m.OriginalDefinition.Locations));
                }
            }
            return Places(called);
        }, ct));

    public Task<IReadOnlyList<OutlineItem>> OutlineAsync(WantedFile file, CancellationToken ct) => RoslynAsync<OutlineItem>(workspace => System.Threading.Tasks.Task.Run<IReadOnlyList<OutlineItem>>(async () =>
    {
        var (solution, ids) = With(workspace.CurrentSolution, [file]);
        if (ids.Select(solution.GetDocument).FirstOrDefault(d => d is { SupportsSemanticModel: true }) is not { } document
            || await document.GetSemanticModelAsync(ct) is not { } model || await document.GetSyntaxRootAsync(ct) is not { } root)
        {
            return [];
        }
        var lines = (await document.GetTextAsync(ct)).Lines;
        int LineOf(int position) => lines.GetLineFromPosition(position).LineNumber + 1;
        var items = new SortedDictionary<int, OutlineItem>(); // by where their name is: Visual Basic has two nodes for each, the whole of it first
        var inside = new HashSet<SyntaxNode>(); // functions: what they have inside is not looked at
        foreach (var node in root.DescendantNodes(n => !inside.Contains(n)))
        {
            ct.ThrowIfCancellationRequested();
            var symbol = model.GetDeclaredSymbol(node, ct);
            var kind = symbol switch
            {
                INamedTypeSymbol type => type.TypeKind.ToString().ToLowerInvariant(),
                IMethodSymbol { MethodKind: MethodKind.Constructor or MethodKind.StaticConstructor } => "constructor",
                IMethodSymbol { MethodKind: MethodKind.Ordinary or MethodKind.Destructor or MethodKind.UserDefinedOperator or MethodKind.Conversion } => "method",
                IPropertySymbol => "property",
                IEventSymbol => "event",
                IFieldSymbol { ContainingType.TypeKind: TypeKind.Enum } => null,
                IFieldSymbol => "field",
                _ => null,
            };
            if (kind is null || symbol!.Locations.FirstOrDefault(l => l.SourceTree == root.SyntaxTree && node.Span.Contains(l.SourceSpan)) is not { } place)
            {
                continue;
            }
            if (symbol is IMethodSymbol or IPropertySymbol)
            {
                inside.Add(node);
            }
            var depth = 0;
            for (var around = symbol.ContainingType; around is not null; around = around.ContainingType)
            {
                depth++;
            }
            if (!items.ContainsKey(place.SourceSpan.Start))
            {
                items[place.SourceSpan.Start] = new OutlineItem(kind, symbol.ToDisplayString(SymbolDisplayFormat.MinimallyQualifiedFormat), LineOf(node.SpanStart), LineOf(node.Span.End), depth);
            }
        }
        return items.Values.ToList();
    }, ct));

    /// <summary>The solution as it would be with these files (only in memory), and the ones it has something to say about.</summary>
    private static (Solution Solution, List<DocumentId> Changed) With(Solution solution, IReadOnlyList<WantedFile> files)
    {
        var changed = new List<DocumentId>();
        foreach (var (path, content) in files)
        {
            var known = solution.GetDocumentIdsWithFilePath(path).Where(id => solution.GetDocument(id) is not null).ToList();
            if (content is null)
            {
                foreach (var id in known)
                {
                    solution = solution.RemoveDocument(id);
                }
                continue;
            }
            var text = SourceText.From(content);
            if (known.Count == 0)
            {
                // A new file goes in the nearest projects above it that are in its language.
                var language = Path.GetExtension(path).ToLowerInvariant() switch { ".cs" => LanguageNames.CSharp, ".vb" => LanguageNames.VisualBasic, _ => null };
                var near = solution.Projects.Where(p => p.Language == language && p.FilePath is not null && Workspace.IsInside(Path.GetDirectoryName(p.FilePath)!, path))
                    .GroupBy(p => Path.GetDirectoryName(p.FilePath)!.Length).OrderByDescending(g => g.Key).FirstOrDefault();
                foreach (var project in near?.Select(p => p.Id).ToList() ?? [])
                {
                    var id = DocumentId.CreateNewId(project);
                    solution = solution.AddDocument(id, Path.GetFileName(path), text, filePath: path);
                    changed.Add(id);
                }
                continue;
            }
            foreach (var id in known)
            {
                solution = solution.WithDocumentText(id, text);
                changed.Add(id);
            }
        }
        return (solution, changed);
    }

    public async Task<IReadOnlyList<Problem>?> ProblemsWithAsync(IReadOnlyList<WantedFile> changed, CancellationToken ct)
    {
        var analysed = false;
        var problems = await RoslynAsync<Problem>(workspace => System.Threading.Tasks.Task.Run<IReadOnlyList<Problem>>(async () =>
        {
            var (solution, ids) = With(workspace.CurrentSolution, changed);
            var graph = solution.GetProjectDependencyGraph();
            var projects = ids.Select(id => id.ProjectId).Distinct().ToList();
            projects.AddRange(projects.SelectMany(graph.GetProjectsThatTransitivelyDependOnThisProject).Distinct().Except(projects).ToList());
            var found = new List<Problem>();
            foreach (var id in projects.Take(MaxProjects))
            {
                if (solution.GetProject(id) is not { SupportsCompilation: true } project || await project.GetCompilationAsync(ct) is not { } compilation)
                {
                    continue;
                }
                analysed = true;
                // Errors anywhere (a change breaks who uses it); warnings only in what changed.
                found.AddRange(compilation.GetDiagnostics(ct)
                    .Where(d => !d.IsSuppressed && d.Location.IsInSource && !string.IsNullOrEmpty(d.Location.SourceTree!.FilePath))
                    .Where(d => d.Severity == DiagnosticSeverity.Error
                        || (d.Severity == DiagnosticSeverity.Warning && changed.Any(c => Workspace.SamePath(c.Path, d.Location.SourceTree!.FilePath))))
                    .Select(d => new Problem(d.Location.SourceTree!.FilePath, d.Location.GetLineSpan().StartLinePosition.Line + 1, d.Severity == DiagnosticSeverity.Error, d.GetMessage(), project.Language, d.Id)));
            }
            return found.Distinct().ToList();
        }, ct));
        return analysed ? problems : null;
    }

    public async Task<IReadOnlyList<SourceFile>?> RenameAsync(
        IReadOnlyList<WantedFile> changed, string path, int line, string name, string newName, CancellationToken ct) =>
        await RoslynAsync<SourceFile>(workspace => System.Threading.Tasks.Task.Run<IReadOnlyList<SourceFile>>(async () =>
        {
            var (solution, _) = With(workspace.CurrentSolution, changed);
            if (await SymbolAtAsync(solution, path, line, name, ct) is not { } symbol || !symbol.Locations.Any(l => l.IsInSource))
            {
                return [];
            }
            var renamed = await Renamer.RenameSymbolAsync(solution, symbol, new SymbolRenameOptions(), newName, ct);
            var files = new Dictionary<string, SourceFile>(StringComparer.OrdinalIgnoreCase); // a file may be in several projects
            foreach (var id in renamed.GetChanges(solution).GetProjectChanges().SelectMany(p => p.GetChangedDocuments()))
            {
                if (renamed.GetDocument(id) is { FilePath: { } file } document)
                {
                    files[file] = new SourceFile(file, (await document.GetTextAsync(ct)).ToString());
                }
            }
            return files.Values.ToList();
        }, ct)) is { Count: > 0 } files ? files : null;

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
