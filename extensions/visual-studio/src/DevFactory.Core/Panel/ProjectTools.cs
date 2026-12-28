using Newtonsoft.Json.Linq;

namespace DevFactory.Core;

/// <summary>
/// The model's tools inside Visual Studio: those of <see cref="Toolbox"/> plus what the IDE knows (definitions, uses
/// and problems), and how the chat names each one.
/// </summary>
public static class ProjectTools
{
    private const int MaxPlaces = 100;
    private static readonly TimeSpan LanguageTime = TimeSpan.FromSeconds(15);

    /// <param name="known">Files the message already carries, as it carries them (a proposal still to decide may change them).</param>
    public static ToolSet Create(IIde ide, InlinePreviews previews, string root, int limit, IReadOnlyList<SourceFile> known, Action<ToolCall> onCall)
    {
        var box = new Toolbox(root, new ProjectEditor(
            async relative => known.FirstOrDefault(f => f.Path == relative)?.Content ?? await previews.ReadProjectAsync(Workspace.ToFull(root, relative)),
            () => Unsaved(previews, root)));
        box.Tools["find_definition"] = async (args, _, ct) =>
        {
            var name = Short(args.Required("name"));
            var places = await PlacesAsync(ide, box, await InTimeAsync(t => ide.FindDefinitionAsync(name, t), ct));
            return places.Count > 0 ? string.Join("\n", places) : $"The IDE does not know where {name} is defined: use search_code.";
        };
        box.Tools["find_references"] = async (args, _, ct) => await ReferencesAsync(ide, box, args, ct);
        box.Tools["list_problems"] = async (args, _, _) => await ProblemsAsync(ide, box, args.Text("path"));
        return new ToolSet(box.Tools.Keys.ToList(), limit, box.RunAsync, onCall);
    }

    /// <summary>The open files of the project with changes that are not saved.</summary>
    public static IReadOnlyList<SourceFile> Unsaved(InlinePreviews previews, string root) =>
        previews.UnsavedProject().Where(f => Workspace.IsInside(root, f.Path)).Select(f => f with { Path = Workspace.ToRelative(root, f.Path) }).ToList();

    /// <summary>"Calc.Add" or "Calc::Add": the last name.</summary>
    private static string Short(string name) => name.Split(['.', ':', '#'], StringSplitOptions.RemoveEmptyEntries).LastOrDefault() ?? name;

    /// <summary>Models miscount lines: the nearest one with the name (1-based), or null.</summary>
    public static int? NearestLine(string text, string name, int line)
    {
        var lines = Workspace.Normalize(text).Split('\n');
        return new[] { 0, -1, 1, -2, 2, -3, 3 }.Select(d => line + d)
            .Where(l => l >= 1 && l <= lines.Length && lines[l - 1].Contains(name)).Select(l => (int?)l).FirstOrDefault();
    }

    private static async Task<IReadOnlyList<CodePlace>> InTimeAsync(Func<CancellationToken, Task<IReadOnlyList<CodePlace>>> find, CancellationToken ct)
    {
        using var limit = CancellationTokenSource.CreateLinkedTokenSource(ct);
        limit.CancelAfter(LanguageTime);
        try
        {
            return await find(limit.Token);
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            return []; // too slow this time
        }
    }

    /// <summary>Places as "path:line: text", only those of files the model may read.</summary>
    private static async Task<List<string>> PlacesAsync(IIde ide, Toolbox box, IReadOnlyList<CodePlace> places)
    {
        var allowed = await box.PathsAsync();
        var described = new List<string>();
        var inside = places.Where(p => Workspace.IsInside(box.Root, p.Path) && !Workspace.SamePath(box.Root, p.Path)).Distinct();
        foreach (var file in inside.GroupBy(p => Workspace.ToRelative(box.Root, p.Path), StringComparer.OrdinalIgnoreCase))
        {
            if (!allowed.TryGetValue(file.Key, out var relative))
            {
                continue;
            }
            var lines = Workspace.Normalize(await ide.ReadAsync(file.First().Path) ?? "").Split('\n');
            foreach (var line in file.Select(p => p.Line).Distinct().OrderBy(l => l))
            {
                var text = line <= lines.Length ? lines[line - 1].Trim() : "";
                described.Add($"{relative}:{line}: {(text.Length > 200 ? text.Substring(0, 200) : text)}");
            }
        }
        return described.Take(MaxPlaces).ToList();
    }

    private static async Task<string> ReferencesAsync(IIde ide, Toolbox box, JObject arguments, CancellationToken ct)
    {
        var file = await box.ResolveAsync(arguments.Required("path"));
        var name = Short(arguments.Required("name"));
        var line = arguments.Number("line") ?? throw new ToolException("\"line\" is missing.");
        var full = Workspace.ToFull(box.Root, file);
        var near = NearestLine(await ide.ReadAsync(full) ?? "", name, line) ?? throw new ToolException($"{name} is not in {file}:{line}.");
        var places = await PlacesAsync(ide, box, await InTimeAsync(t => ide.FindReferencesAsync(full, near, name, t), ct));
        return places.Count > 0 ? $"{places.Count} uses:\n{string.Join("\n", places)}" : $"The IDE does not know the uses of {name}: use search_code.";
    }

    private static async Task<string> ProblemsAsync(IIde ide, Toolbox box, string? wanted)
    {
        var only = wanted is null ? null : await box.ResolveAsync(wanted);
        var allowed = await box.PathsAsync();
        var problems = (await ide.ProblemsAsync(only is null ? null : [Workspace.ToFull(box.Root, only)]))
            .Where(p => Workspace.IsInside(box.Root, p.Path) && !Workspace.SamePath(box.Root, p.Path)).Select(p => p with { Path = Workspace.ToRelative(box.Root, p.Path) })
            .Where(p => allowed.ContainsKey(p.Path)).OrderByDescending(p => p.IsError).ToList();
        return problems.Count > 0 ? ContextText.Problems(problems) : "The IDE shows no problems (it may only check the files that are open).";
    }

    /// <summary>What the model is looking at or doing, for the chat.</summary>
    public static string Describe(ToolCall call)
    {
        var args = call.Arguments ?? [];
        var file = args.Text("path") ?? args.Text("folder") ?? "";
        string Named(string name) => args.Text(name) ?? "";
        switch (call.Name)
        {
            case "list_files":
                return file.Length > 0 ? T("Listed the files of {0}", file) : T("Listed the project's files");
            case "search_code":
                return T("Searched for “{0}”", Named("query"));
            case "read_file":
                var (start, end) = (args.Number("start_line"), args.Number("end_line"));
                return start is null && end is null ? T("Read {0}", file) : T("Read {0}, lines {1}–{2}", file, start ?? 1, end?.ToString() ?? "…");
            case "find_definition":
                return T("Looked for where {0} is defined", Named("name"));
            case "find_references":
                return T("Looked for where {0} is used", Named("name"));
            case "list_problems":
                return T("Looked at the errors and warnings");
            case "git_history":
                return file.Length > 0 ? T("Looked at the commits of {0}", file) : T("Looked at the latest commits");
            case "git_changes":
                return args.Text("commit") is { } commit ? T("Looked at commit {0}", commit) : T("Looked at the uncommitted changes");
            case "edit_file" or "write_file":
                return T("Writing {0}", file);
            case "delete_file":
                return T("Deleting {0}", file);
            case "rename_symbol":
                return T("Renaming {0} to {1}", Named("name"), Named("new_name"));
            case "run_check":
                return T("Running the project's check");
            case "run_command":
                return T("Running {0}", Named("command"));
            case "prove_fix":
                return T("Trying the test of the fix, without it and with it");
            case "start_app":
                return T("Starting {0}", Named("command"));
            case "call_app":
                return T("Called {0}", $"{args.Text("method") ?? "GET"} {Named("url")}");
            case "app_output":
                return T("Looked at what the application writes");
            case "stop_app":
                return T("Stopped the application");
            case "share_work":
                return T("Sharing the work with {0} helpers", (args["parts"] as JArray)?.Count ?? 0);
            case "read_page":
                return T("Read the page {0}", Named("url"));
            case "ask_developer":
                return T("Asked you: {0}", Named("question"));
            case "remember":
                return T("Writing down: {0}", Named("note"));
            case "ask_helpers":
                return T("Asking its helpers");
            default:
                return call.Name;
        }
    }
}
