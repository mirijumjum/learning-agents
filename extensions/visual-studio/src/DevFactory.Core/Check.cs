using System.Text.RegularExpressions;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace DevFactory.Core;

public sealed record CheckResult(string Command, int ExitCode, string Output);

/// <summary>Finds and runs the command that checks a project: its tests if it has them, else its build.</summary>
public static class Check
{
    /// <summary>Keeps the end of a command's output (where the errors usually are).</summary>
    public const int MaxOutput = 12_000;

    /// <summary>While it runs, only the last lines are shown.</summary>
    private const int MaxLive = 3000;

    private static readonly Regex DotNetProject = new(@"\.(sln|slnx|csproj|fsproj|vbproj)$", RegexOptions.IgnoreCase);
    private static readonly Regex Ansi = new("\u001b\\][^\u0007\u001b]*(\u0007|\u001b\\\\)|\u001b\\[[0-?]*[ -/]*[@-~]|\u001b[@-Z\\\\-_]");

    /// <param name="solution">The open solution: used when the root itself has nothing to check.</param>
    public static string? Detect(string root, string? solution = null)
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
            return Has("gradlew.bat") ? "gradlew.bat test" : "gradle test";
        }
        return solution is not null && DotNetProject.IsMatch(solution) && Workspace.IsInside(root, solution)
            ? $"dotnet test \"{Workspace.ToRelative(root, solution)}\""
            : null;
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

    private static string InShell(string command) => $"/d /s /c \"{command}\"";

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
    public static RunningProgram StartProgram(string command, string folder, IReadOnlyDictionary<string, string>? extra = null, Func<string, bool>? without = null) =>
        Processes.Start("cmd.exe", InShell(command), folder, merge: true, keep: MaxOutput * 4, environment: Environment(extra), without: without);

    /// <summary>Runs the check in the project's folder, through the shell. Cancelling stops it.</summary>
    /// <param name="onOutput">Gets the last lines while it runs.</param>
    public static async Task<CheckResult> RunAsync(
        string command, string folder, CancellationToken ct, TimeSpan? limit = null, IReadOnlyDictionary<string, string>? extra = null,
        Func<string, bool>? without = null, Action<string>? onOutput = null)
    {
        var time = limit ?? TimeSpan.FromMinutes(15);
        using var stop = CancellationTokenSource.CreateLinkedTokenSource(ct);
        stop.CancelAfter(time);
        var environment = Environment(extra);
        environment["CI"] = "1";
        try
        {
            var result = await Processes.RunAsync("cmd.exe", InShell(command), folder, stop.Token, merge: true, keep: MaxOutput * 4, environment: environment, without: without,
                onOutput: onOutput is null ? null : output => onOutput(Workspace.Normalize(Tail(StripAnsi(output), MaxLive)).Trim()));
            return new CheckResult(command, result.ExitCode, Workspace.Normalize(Tail(StripAnsi(result.Output)).Trim()));
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            return new CheckResult(command, 1, $"[stopped after {time.TotalMinutes:0} minutes]");
        }
    }
}
