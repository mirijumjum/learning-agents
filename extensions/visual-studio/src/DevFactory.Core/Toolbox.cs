using System.Text;
using System.Text.RegularExpressions;
using Newtonsoft.Json.Linq;

namespace DevFactory.Core;

/// <param name="Opened">A file read whole: the model may change it.</param>
/// <param name="Image">A screenshot: a JPEG in base64.</param>
public sealed record ToolResult(string Text, SourceFile? Opened = null, string? Image = null)
{
    public static implicit operator ToolResult(string text) => new(text);
}

public delegate Task<ToolResult> Tool(JObject arguments, int limit, CancellationToken ct);

/// <summary>Something the model did wrong: it is told, so it can ask again.</summary>
public sealed class ToolException(string message) : Exception(message);

/// <summary>What the editor knows better than the disk.</summary>
/// <param name="Read">A file as it is now, unsaved changes included.</param>
/// <param name="Unsaved">The open files with unsaved changes.</param>
/// <param name="Outline">What the IDE knows that a file has inside, by its path and content. Null or empty: nothing.</param>
public sealed record ProjectEditor(Func<string, Task<string?>> Read, Func<IReadOnlyList<SourceFile>> Unsaved, Func<string, string, CancellationToken, Task<IReadOnlyList<OutlineItem>>>? Outline = null);

/// <summary>The arguments of a call, as models write them.</summary>
public static class Arguments
{
    public static string? Text(this JObject arguments, string name) =>
        arguments[name] is { Type: JTokenType.String } value && ((string)value!).Trim() is { Length: > 0 } text ? text : null;

    public static string Required(this JObject arguments, string name) => arguments.Text(name) ?? throw new ToolException($"\"{name}\" is missing.");

    public static int? Number(this JObject arguments, string name) => arguments[name] switch
    {
        { Type: JTokenType.Integer or JTokenType.Float } value => Whole((double)value),
        { Type: JTokenType.String } value when double.TryParse((string)value!, System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out var number) => Whole(number),
        _ => null,
    };

    private static int Whole(double value) => (int)Math.Max(1, Math.Min(int.MaxValue / 2, Math.Floor(value)));

    /// <summary>The texts of a list.</summary>
    public static List<string> Texts(this JObject arguments, string name) =>
        (arguments[name] as JArray ?? []).Where(v => v is JValue).Select(v => v.ToString().Trim()).Where(v => v.Length > 0).ToList();

    /// <summary>The way models write a path, as the repository has it.</summary>
    public static string CleanPath(string value) => Regex.Replace(value.Replace('\\', '/'), @"^(\.?/)+|/+$", "");
}

/// <summary>
/// The tools the model can use to look at the project, run here, on the developer's computer. The server only
/// passes on what the model asks for (server/src/devfactory/tools/catalog.py describes them to it). They only read, only
/// inside the repository, and never what Git ignores or may hold secrets: what they return goes to the model.
/// It lasts for one message.
/// </summary>
public sealed class Toolbox
{
    private const int MaxListed = 400;
    private const int MaxMatches = 100;
    private const int MaxLine = 240;
    private const int MaxCommits = 30;
    private const int MaxDiff = 5_000_000;
    private const int MaxContext = 5;

    /// <summary>With lines around them, fewer places fit.</summary>
    private const int MaxWithContext = 40;
    private static readonly TimeSpan PatternTime = TimeSpan.FromSeconds(20);
    private static readonly Regex Match = new("^([^\0]+)\0(\\d+)[\0:](.*)$", RegexOptions.Singleline);
    private static readonly Regex DiffStart = new(@"^(?=diff --(?:git|cc|combined) )", RegexOptions.Multiline);
    private static readonly Regex DiffNames = new("^diff --(?:git \"?a/(.*?)\"? \"?b/(.*?)\"?|(?:cc|combined) (.*?))\r?$", RegexOptions.Multiline);
    private readonly ProjectEditor editor;
    private readonly bool withGit;
    private Task<Dictionary<string, string>>? listed;

    public Toolbox(string root, ProjectEditor editor, bool? withGit = null)
    {
        Root = root;
        this.editor = editor;
        this.withGit = withGit ?? Workspace.IsRepository(root);
        Tools["list_files"] = ListFilesAsync;
        Tools["search_code"] = SearchAsync;
        Tools["read_file"] = ReadFileAsync;
        Tools["file_outline"] = OutlineAsync;
        if (this.withGit)
        {
            Tools["git_history"] = HistoryAsync;
            Tools["git_changes"] = ChangesAsync;
        }
    }

    public string Root { get; }

    public Dictionary<string, Tool> Tools { get; } = new(StringComparer.Ordinal);

    /// <summary>Runs what the model asked for. What goes wrong is told to the model; only a cancellation stops everything.</summary>
    public async Task<ToolResult> RunAsync(ToolCall call, int limit, CancellationToken ct)
    {
        try
        {
            var result = Tools.TryGetValue(call.Name, out var tool)
                ? await tool(call.Arguments ?? [], limit, ct)
                : $"Error: there is no tool \"{call.Name}\".";
            return result.Text.Length > limit
                ? new ToolResult($"{result.Text.Substring(0, Math.Max(0, limit - 60))}\n(cut: ask for something more specific)", Image: result.Image)
                : result;
        }
        catch (Exception ex) when (!ct.IsCancellationRequested)
        {
            return $"Error: {ex.Message}";
        }
        catch (Exception)
        {
            throw new OperationCanceledException(ct);
        }
    }

    /// <summary>The paths that may be read, by their name in any case.</summary>
    public Task<Dictionary<string, string>> PathsAsync() => listed ??= ListAsync();

    private async Task<Dictionary<string, string>> ListAsync()
    {
        var paths = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var file in (await Repository.FilesAsync(Root, CancellationToken.None)).Where(f => !Repository.IsSecret(f.Path)))
        {
            paths[file.Path] = file.Path;
        }
        return paths;
    }

    /// <summary>Files were added or deleted: list them again when they are needed.</summary>
    public void Forget() => listed = null;

    /// <summary>The file the model means, or why it cannot have it.</summary>
    public async Task<string> ResolveAsync(string name)
    {
        var wanted = Arguments.CleanPath(name);
        var paths = await PathsAsync();
        if (paths.TryGetValue(wanted, out var found))
        {
            return found;
        }
        if (Repository.IsSecret(wanted))
        {
            throw new ToolException($"{wanted} cannot be read: it may hold secrets.");
        }
        var last = wanted.Split('/').Last();
        var similar = paths.Values.Where(p => p.Split('/').Last().Equals(last, StringComparison.OrdinalIgnoreCase)).Take(5).ToList();
        throw new ToolException($"there is no file {wanted} in the project{(similar.Count > 0 ? $". Perhaps: {string.Join(", ", similar)}" : ", or Git ignores it.")}");
    }

    private async Task<List<string>> InFolderAsync(string? name)
    {
        var all = (await PathsAsync()).Values.ToList();
        var folder = Arguments.CleanPath(name ?? "");
        if (folder is "" or ".")
        {
            return all;
        }
        var inside = all.Where(p => p.StartsWith(folder + "/", StringComparison.OrdinalIgnoreCase)).ToList();
        return inside.Count > 0 ? inside : throw new ToolException($"there is no folder {folder} in the project.");
    }

    private static string ClipLine(string line) => (line.Length > MaxLine ? line.Substring(0, MaxLine) + "…" : line).TrimEnd();

    private async Task<ToolResult> ListFilesAsync(JObject arguments, int limit, CancellationToken ct)
    {
        var contains = arguments.Text("contains");
        var files = (await InFolderAsync(arguments.Text("folder"))).Where(p => contains is null || p.IndexOf(contains, StringComparison.OrdinalIgnoreCase) >= 0).ToList();
        if (files.Count == 0)
        {
            return "No files.";
        }
        var more = files.Count > MaxListed ? $"\n(and {files.Count - MaxListed} more: ask for a folder)" : "";
        return $"{files.Count} files:\n{string.Join("\n", files.Take(MaxListed))}{more}";
    }

    /// <summary>The lines of `git grep -z`: the name of the file, in UTF-8, and its text after the last zero, in the encoding of the file.</summary>
    private static IEnumerable<string> LinesOf(byte[] raw)
    {
        for (var start = 0; start < raw.Length;)
        {
            var end = Array.IndexOf(raw, (byte)'\n', start);
            end = end < 0 ? raw.Length : end;
            var text = Math.Max(start, Array.LastIndexOf(raw, (byte)0, Math.Max(start, end - 1), Math.Max(1, end - start)) + 1);
            var line = new byte[end - text];
            Array.Copy(raw, text, line, 0, line.Length);
            yield return Encoding.UTF8.GetString(raw, start, text - start) + OldEncoding.ToText(line).Text;
            start = end + 1;
        }
    }

    private async Task<ToolResult> SearchAsync(JObject arguments, int limit, CancellationToken ct)
    {
        var query = arguments.Required("query");
        if (query.Contains("\n"))
        {
            throw new ToolException("search for one line at a time.");
        }
        var like = arguments.Text("files");
        var matcher = like is null ? _ => true : Glob.Matcher(like) ?? throw new ToolException($"\"files\" cannot be understood: {like}. Write it like *.cs or src/**/*.ts.");
        var files = new HashSet<string>((await InFolderAsync(arguments.Text("folder"))).Where(p => !Repository.IsGenerated(p) && matcher(p)), StringComparer.Ordinal);
        var context = Math.Min(arguments.Number("context") ?? 0, MaxContext);
        var most = context > 0 ? MaxWithContext : MaxMatches;
        var regex = arguments["regex"] is { Type: JTokenType.Boolean } pattern && (bool)pattern;
        var unsaved = editor.Unsaved().Where(f => files.Contains(f.Path)).GroupBy(f => f.Path).ToDictionary(g => g.Key, g => g.First().Content);
        var matches = new List<FoundLine>();
        var count = 0;
        void Add(string file, int line, string text)
        {
            if (count++ < most)
            {
                matches.Add(new FoundLine(file, line, ClipLine(text)));
            }
        }
        void AddFound(byte[] found, Func<string, bool> wanted)
        {
            foreach (var match in LinesOf(found).Select(line => Match.Match(line)).Where(m => m.Success && files.Contains(m.Groups[1].Value) && wanted(m.Groups[1].Value)))
            {
                Add(match.Groups[1].Value, int.Parse(match.Groups[2].Value), match.Groups[3].Value);
            }
        }
        void Scan(string file, string content)
        {
            var lines = Workspace.Normalize(content).Split('\n');
            for (var i = 0; i < lines.Length; i++)
            {
                if (lines[i].IndexOf(query, StringComparison.OrdinalIgnoreCase) >= 0)
                {
                    Add(file, i + 1, lines[i]);
                }
            }
        }
        foreach (var file in unsaved.Where(_ => !regex))
        {
            Scan(file.Key, file.Value);
        }
        if (regex)
        {
            await SearchPatternAsync(query, unsaved, AddFound, ct);
        }
        else if (withGit)
        {
            // Its exit code is 1 when it finds nothing.
            AddFound(await Git.BytesAsync(Root, ct, 1, "grep", "-z", "-n", "-I", "-i", "-F", "--untracked", "--full-name", "--no-color", "-e", query), file => !unsaved.ContainsKey(file));
        }
        else
        {
            foreach (var file in files.Where(f => !unsaved.ContainsKey(f)))
            {
                ct.ThrowIfCancellationRequested();
                if (Workspace.IsText(Workspace.ToFull(Root, file)))
                {
                    Scan(file, await editor.Read(file) ?? "");
                }
            }
        }
        if (count == 0)
        {
            return $"Nothing contains \"{query}\".";
        }
        var shown = context > 0 ? await WithContextAsync(matches, context) : string.Join("\n", matches.Select(m => $"{m.File}:{m.Line}: {m.Text}"));
        return $"{count} matches{(count > matches.Count ? $" (the first {matches.Count})" : "")}:\n{shown}";
    }

    private sealed record FoundLine(string File, int Line, string Text);

    /// <summary>Models write \d and (?:...), that an extended regular expression does not have.</summary>
    public static string ExtendedPattern(string pattern)
    {
        var inside = false;
        return Regex.Replace(pattern, @"\\.|\(\?:|\[\^?\]?|\]", part =>
        {
            if (part.Value == @"\d")
            {
                return inside ? "0-9" : "[0-9]";
            }
            inside = part.Value[0] == '[' || (inside && part.Value != "]");
            return part.Value == "(?:" && !inside ? "(" : part.Value;
        });
    }

    /// <summary>A pattern could take forever, so Git looks for it, in a program that can be stopped; also in what is not saved.</summary>
    private async Task SearchPatternAsync(string query, Dictionary<string, string> unsaved, Action<byte[], Func<string, bool>> add, CancellationToken ct)
    {
        using var time = CancellationTokenSource.CreateLinkedTokenSource(ct);
        time.CancelAfter(PatternTime);
        async Task<byte[]> GrepAsync(string root, params string[] how)
        {
            try
            {
                return await Git.BytesAsync(root, time.Token, 1, ["grep", "-z", "-n", "-I", "-i", "-E", "--no-color", .. how, "-e", ExtendedPattern(query)]);
            }
            catch (OperationCanceledException) when (!ct.IsCancellationRequested)
            {
                throw new ToolException("the regular expression takes too long: write a simpler one.");
            }
        }
        if (unsaved.Count > 0)
        {
            var folder = Path.Combine(Path.GetTempPath(), $"devfactory-search-{Guid.NewGuid():N}");
            try
            {
                foreach (var file in unsaved)
                {
                    var full = Workspace.ToFull(folder, file.Key);
                    Directory.CreateDirectory(Path.GetDirectoryName(full)!);
                    File.WriteAllText(full, Workspace.Normalize(file.Value));
                }
                add(await GrepAsync(folder, "--no-index"), _ => true);
            }
            finally
            {
                Directory.Delete(folder, recursive: true);
            }
        }
        add(await GrepAsync(Root, withGit ? ["--untracked", "--full-name"] : ["--no-index", "--exclude-standard"]), file => !unsaved.ContainsKey(file));
    }

    /// <summary>The matches with the lines around them: "12: " the match, "13- " what surrounds it.</summary>
    private async Task<string> WithContextAsync(IReadOnlyList<FoundLine> matches, int around)
    {
        var shown = new List<string>();
        foreach (var file in matches.GroupBy(m => m.File))
        {
            var found = file.GroupBy(m => m.Line).ToDictionary(g => g.Key, g => g.First().Text);
            var content = await editor.Read(file.Key) ?? "";
            var lines = Repository.HasPrivateKey(content) ? [] : Workspace.Normalize(content).Split('\n');
            shown.Add($"{file.Key}:");
            var before = 0;
            foreach (var line in found.Keys.SelectMany(l => Enumerable.Range(l - around, (2 * around) + 1)).Distinct().Where(l => found.ContainsKey(l) || (l >= 1 && l <= lines.Length)).OrderBy(l => l))
            {
                if (before > 0 && line > before + 1)
                {
                    shown.Add("...");
                }
                shown.Add(found.TryGetValue(line, out var text) ? $"{line}: {text}" : $"{line}- {ClipLine(lines[line - 1])}");
                before = line;
            }
        }
        return string.Join("\n", shown);
    }

    private async Task<ToolResult> OutlineAsync(JObject arguments, int limit, CancellationToken ct)
    {
        var file = await ResolveAsync(arguments.Required("path"));
        var content = await TextOfAsync(file);
        var known = editor.Outline is { } ask ? await ask(file, content, ct) : [];
        return Outline.Describe(file, Workspace.Normalize(content).Split('\n').Length, known.Count > 0 ? known : Outline.Of(content, Regex.IsMatch(file, @"\.(md|markdown)$", RegexOptions.IgnoreCase)));
    }

    private async Task<string> TextOfAsync(string file)
    {
        var content = (Workspace.IsText(Workspace.ToFull(Root, file)) ? await editor.Read(file) : null)
            ?? throw new ToolException($"{file} is not a text file, or it is too large.");
        return Repository.HasPrivateKey(content) ? throw new ToolException($"{file} cannot be read: it holds a private key.") : content;
    }

    private async Task<ToolResult> ReadFileAsync(JObject arguments, int limit, CancellationToken ct)
    {
        var file = await ResolveAsync(arguments.Required("path"));
        var content = await TextOfAsync(file);
        var text = Workspace.Normalize(content);
        var start = arguments.Number("start_line");
        var end = arguments.Number("end_line");
        var whole = $"=== FILE: {file} ===\n{text}{(text.EndsWith("\n", StringComparison.Ordinal) ? "" : "\n")}=== END FILE ===";
        if (start is null && end is null && whole.Length <= limit)
        {
            return new ToolResult(whole, new SourceFile(file, content));
        }
        var lines = text.Split('\n');
        var from = Math.Min(start ?? 1, lines.Length);
        var wanted = Math.Min(end ?? lines.Length, lines.Length);
        var shown = new List<string>();
        var room = limit - 300;
        for (var i = from; i <= wanted; i++)
        {
            var line = $"{i}: {lines[i - 1]}";
            room -= line.Length + 1;
            if (room < 0)
            {
                break;
            }
            shown.Add(line);
        }
        var last = from + shown.Count - 1;
        var cut = last < wanted ? " It does not fit whole: ask for other lines if you need them." : "";
        return $"{file}, lines {from}-{last} of {lines.Length} (with their numbers).{cut} Read only in part, it cannot be changed.\n{string.Join("\n", shown)}";
    }

    private async Task<ToolResult> HistoryAsync(JObject arguments, int limit, CancellationToken ct)
    {
        List<string> command = ["log", $"-{MaxCommits}", "--no-color", "--date=short", "--format=%h %ad %s"];
        if (arguments.Text("path") is { } wanted)
        {
            var clean = Arguments.CleanPath(wanted);
            var isFolder = clean is "" or "." || (await PathsAsync()).Values.Any(p => p.StartsWith(clean + "/", StringComparison.OrdinalIgnoreCase));
            var only = isFolder ? clean : await ResolveAsync(wanted);
            command.AddRange(["--", $":(icase,literal){only}"]);
        }
        var log = (await Git.RunAsync(Root, ct, [.. command])).Trim();
        return log.Length > 0 ? log : "No commits.";
    }

    private async Task<ToolResult> ChangesAsync(JObject arguments, int limit, CancellationToken ct)
    {
        var commit = arguments.Text("commit");
        if (commit is not null && !Regex.IsMatch(commit, "^[0-9a-fA-F]{4,40}$"))
        {
            throw new ToolException("give the hash of a commit, as git_history shows it.");
        }
        var diff = commit is null
            ? await Git.DiffAsync(Root, ct, MaxDiff)
            : await Git.RunAsync(Root, ct, "show", "--no-color", "--no-ext-diff", "--no-textconv", "--date=short", "--format=%h %ad %s%n%n%b", commit);
        var text = new StringBuilder();
        var hidden = 0;
        foreach (var part in DiffStart.Split(diff))
        {
            if (!part.StartsWith("diff --", StringComparison.Ordinal))
            {
                text.Append(part); // the message of the commit
                continue;
            }
            var names = DiffNames.Match(part);
            var readable = names.Success && !Repository.HasPrivateKey(part)
                && !names.Groups.Cast<Group>().Skip(1).Any(g => g.Length > 0 && (Repository.IsSecret(g.Value) || Repository.InGuide(g.Value)));
            if (readable)
            {
                text.Append(part);
            }
            else
            {
                hidden++;
            }
        }
        var result = text.Append(hidden > 0 ? $"\n({hidden} file(s) that may hold secrets are not shown)" : "").ToString().Trim();
        return result.Length > 0 ? result : "There are no changes.";
    }
}
