using System.Text.RegularExpressions;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace Patogramer.Core;

/// <summary>What checks one of the projects of a repository.</summary>
/// <param name="Folder">Where it is; empty for the repository itself.</param>
public sealed record ProjectPart(string Folder, string Command);

public sealed record CheckResult(string Command, int ExitCode, string Output);

/// <summary>Starts a command in a folder, and leaves it running.</summary>
/// <param name="extra">Variables it gets.</param>
/// <param name="without">Which variables of Visual Studio it does not get.</param>
/// <param name="port">Where it will listen, if it is an application to call.</param>
public delegate RunningProgram StartProgram(string command, string folder, IReadOnlyDictionary<string, string>? extra, Func<string, bool>? without, int? port);

/// <summary>Finds and runs the command that checks a project: its tests if it has them, else its build.</summary>
public static class Check
{
    /// <summary>Keeps the end of a command's output (where the errors usually are).</summary>
    public const int MaxOutput = 12_000;

    /// <summary>While it runs, only the last lines are shown.</summary>
    private const int MaxLive = 3000;

    private const int MaxDepth = 2;
    private const int MaxParts = 6;

    /// <summary>Projects in these folders are not the developer's, or are only there as an example.</summary>
    private static readonly Regex NotProjects = new(@"^(\..*|node_modules|vendor|venv|bin|obj|out|dist|build|target|tests?|fixtures|examples?|samples?|docs?)$", RegexOptions.IgnoreCase);

    private static readonly Regex DotNetProject = new(@"\.(sln|slnx|csproj|fsproj|vbproj)$", RegexOptions.IgnoreCase);
    private static readonly Regex Ansi = new("\u001b\\][^\u0007\u001b]*(\u0007|\u001b\\\\)|\u001b\\[[0-?]*[ -/]*[@-~]|\u001b[@-Z\\\\-_]");

    /// <param name="solution">The open solution: used when the root itself has nothing to check.</param>
    public static string? Detect(string root, string? solution = null, bool windows = true)
    {
        bool Has(string name) => File.Exists(Path.Combine(root, name)) || Directory.Exists(Path.Combine(root, name));
        string[] entries;
        try
        {
            entries = Directory.GetFileSystemEntries(root).Select(Path.GetFileName).ToArray();
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return null;
        }
        if (Has("package.json"))
        {
            try
            {
                var scripts = JObject.Parse(File.ReadAllText(Path.Combine(root, "package.json")))["scripts"] as JObject;
                if (scripts?.Value<string>("test") is { Length: > 0 } test && !test.Contains("no test specified"))
                {
                    return "npm test";
                }
                if (scripts?["build"] is not null)
                {
                    return "npm run build";
                }
            }
            catch (Exception ex) when (ex is JsonException or IOException)
            {
                // a broken package.json: look further
            }
        }
        if (entries.Any(e => DotNetProject.IsMatch(e)))
        {
            return entries.Any(e => e.IndexOf("test", StringComparison.OrdinalIgnoreCase) >= 0 && (Directory.Exists(Path.Combine(root, e)) || DotNetProject.IsMatch(e)))
                ? "dotnet test"
                : "dotnet build";
        }
        if (new[] { "pyproject.toml", "pytest.ini", "setup.cfg", "tox.ini" }.Any(Has) || (Has("tests") && entries.Any(e => e.EndsWith(".py", StringComparison.Ordinal))))
        {
            return "python -m pytest -q";
        }
        if (Has("go.mod"))
        {
            return "go test ./...";
        }
        if (Has("Cargo.toml"))
        {
            return "cargo test";
        }
        if (Has("pom.xml"))
        {
            return "mvn -q test";
        }
        if (Has("build.gradle") || Has("build.gradle.kts"))
        {
            return windows && Has("gradlew.bat") ? "gradlew.bat test" : !windows && Has("gradlew") ? "./gradlew test" : "gradle test";
        }
        return solution is not null && DotNetProject.IsMatch(solution) && Workspace.IsInside(root, solution)
            ? $"dotnet test \"{Workspace.ToRelative(root, solution)}\""
            : null;
    }

    /// <summary>The projects of a repository that can be checked: the one at its root, the open solution or, if there is none, those in its folders.</summary>
    public static IReadOnlyList<ProjectPart> FindAll(string root, string? solution = null, bool windows = true)
    {
        var parts = new List<ProjectPart>();
        void Look(string folder, int depth)
        {
            var full = Path.Combine(root, folder.Replace('/', '\\'));
            if (Detect(full, depth == 0 ? solution : null, windows) is { } command)
            {
                parts.Add(new ProjectPart(folder, command));
            }
            else if (depth < MaxDepth)
            {
                foreach (var name in FoldersOf(full).Where(n => !NotProjects.IsMatch(n)).OrderBy(n => n, StringComparer.Ordinal))
                {
                    Look(folder.Length > 0 ? $"{folder}/{name}" : name, depth + 1);
                }
            }
        }
        Look("", 0);
        return parts.Take(MaxParts).ToList();
    }

    private static IReadOnlyList<string> FoldersOf(string folder)
    {
        try
        {
            return Directory.GetDirectories(folder).Select(d => Path.GetFileName(d)!).ToList();
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return [];
        }
    }

    private static bool IsIn(string file, ProjectPart part) => part.Folder.Length == 0 || file.StartsWith($"{part.Folder}/", StringComparison.OrdinalIgnoreCase);

    /// <summary>The projects that some files belong to, or all of them if they belong to none.</summary>
    public static IReadOnlyList<ProjectPart> PartsWith(IReadOnlyList<ProjectPart> parts, IReadOnlyList<string> files)
    {
        var own = parts.Where(part => files.Any(file => IsIn(file, part))).ToList();
        return own.Count > 0 ? own : parts;
    }

    /// <summary>Some of the files, as seen from the folder of a project.</summary>
    public static IReadOnlyList<string> FilesIn(IEnumerable<string> files, ProjectPart part) =>
        files.Where(file => IsIn(file, part)).Select(file => part.Folder.Length > 0 ? file.Substring(part.Folder.Length + 1) : file).ToList();

    /// <summary>One command for several projects, that starts at the root of the repository. Null if there are none.</summary>
    public static string? Join(IEnumerable<ProjectPart> parts)
    {
        var at = "";
        var steps = new List<string>();
        foreach (var (folder, command) in parts)
        {
            var way = Way(at, folder);
            at = folder;
            steps.Add(way.Length == 0 ? command : $"cd {(Regex.IsMatch(way, @"^[\w./-]+$") ? way : $"\"{way}\"")} && {command}");
        }
        return steps.Count > 0 ? string.Join(" && ", steps) : null;
    }

    /// <summary>How to go from a folder of the repository to another.</summary>
    private static string Way(string from, string to)
    {
        string[] Steps(string folder) => folder.Split(['/'], StringSplitOptions.RemoveEmptyEntries);
        var (a, b) = (Steps(from), Steps(to));
        var same = a.Zip(b, (x, y) => x == y).TakeWhile(equal => equal).Count();
        return string.Join("/", Enumerable.Repeat("..", a.Length - same).Concat(b.Skip(same)));
    }

    /// <summary>Removes terminal colors and cursor codes.</summary>
    public static string StripAnsi(string text) => Regex.Replace(Ansi.Replace(text, ""), "\r(?!\n)", "\n");

    /// <summary>Keeps the last <paramref name="max"/> characters, cut at a line.</summary>
    public static string Tail(string text, int max = MaxOutput)
    {
        if (text.Length <= max)
        {
            return text;
        }
        var cut = text.Substring(text.Length - max);
        var newline = cut.IndexOf('\n');
        return "…\n" + (newline is >= 0 and < 200 ? cut.Substring(newline + 1) : cut);
    }

    internal static string InShell(string command) => $"/d /s /c \"{command}\"";

    /// <summary>So that what it writes can be read, with <paramref name="extra"/>.</summary>
    private static Dictionary<string, string> Environment(IReadOnlyDictionary<string, string>? extra)
    {
        var environment = new Dictionary<string, string> { ["FORCE_COLOR"] = "0", ["NO_COLOR"] = "1", ["DOTNET_CLI_FORCE_UTF8_ENCODING"] = "true", ["PYTHONIOENCODING"] = "utf-8" };
        foreach (var pair in extra ?? new Dictionary<string, string>())
        {
            environment[pair.Key] = pair.Value;
        }
        return environment;
    }

    /// <summary>Starts a program through the shell, and leaves it running.</summary>
    public static RunningProgram StartProgram(string command, string folder, IReadOnlyDictionary<string, string>? extra = null, Func<string, bool>? without = null, int? port = null) =>
        Processes.Start("cmd.exe", InShell(command), folder, merge: true, keep: MaxOutput * 4, environment: Environment(extra), without: without);

    /// <summary>Runs the check in the project's folder, through the shell. Cancelling stops it.</summary>
    /// <param name="onOutput">Gets the last lines while it runs.</param>
    /// <param name="start">Where it runs, if not in this computer.</param>
    public static async Task<CheckResult> RunAsync(
        string command, string folder, CancellationToken ct, TimeSpan? limit = null, IReadOnlyDictionary<string, string>? extra = null,
        Func<string, bool>? without = null, Action<string>? onOutput = null, StartProgram? start = null)
    {
        var time = limit ?? TimeSpan.FromMinutes(15);
        using var stop = CancellationTokenSource.CreateLinkedTokenSource(ct);
        stop.CancelAfter(time);
        ct.ThrowIfCancellationRequested();
        var environment = Environment(extra);
        environment["CI"] = "1";
        try
        {
            var result = await Processes.WaitAsync((start ?? StartProgram)(command, folder, environment, without, null), stop.Token, merge: true,
                onOutput: onOutput is null ? null : output => onOutput(Workspace.Normalize(Tail(StripAnsi(output), MaxLive)).Trim()));
            return new CheckResult(command, result.ExitCode, Workspace.Normalize(Tail(StripAnsi(result.Output)).Trim()));
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            return new CheckResult(command, 1, $"[stopped after {time.TotalMinutes:0} minutes]");
        }
    }
}
