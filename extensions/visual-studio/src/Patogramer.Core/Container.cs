using System.ComponentModel;
using System.Text.RegularExpressions;

namespace Patogramer.Core;

/// <summary>
/// The commands of the agent inside a container, if the developer chose an image: they only see its copy of the project,
/// and they have no network unless it was allowed. Without a container they run with the developer's user, and can do what they can.
/// </summary>
/// <param name="Image">The image to use: node:22, mcr.microsoft.com/dotnet/sdk:8.0...</param>
public sealed record Container(string Image, bool Network)
{
    /// <summary>Where the copy of the project is inside.</summary>
    private const string Place = "/work";
    private static readonly Regex ImageName = new("^[a-z0-9][a-z0-9_./:@-]*$", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

    /// <summary>Docker, wherever it is; the tests bring their own.</summary>
    public string Program { get; init; } = "docker";

    /// <summary>What to say to Docker.</summary>
    /// <param name="name">Of this container, to stop it.</param>
    /// <param name="folder">The copy of the project, in this computer.</param>
    /// <param name="port">The port of an application, to call it from outside.</param>
    public List<string> Arguments(string name, string folder, string command, int? port, IReadOnlyDictionary<string, string> environment)
    {
        var variables = new List<KeyValuePair<string, string>> { new("HOME", "/tmp"), new("NO_COLOR", "1"), new("FORCE_COLOR", "0") };
        variables.AddRange(environment);
        return
        [
            "run", "--rm", "--init", "--name", name,
            "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--pids-limit", "2048",
            .. Network ? Array.Empty<string>() : ["--network", "none"],
            .. Network && port is not null ? ["-p", $"127.0.0.1:{port}:{port}"] : Array.Empty<string>(),
            "-v", $"{folder}:{Place}", "-w", Place,
            .. variables.SelectMany(v => new[] { "-e", $"{v.Key}={v.Value}" }),
            Image, "sh", "-c", command,
        ];
    }

    /// <summary>Runs a command in a container of its own. Stopping it removes the container, with all that runs in it.</summary>
    public RunningProgram Start(string command, string folder, IReadOnlyDictionary<string, string>? extra, Func<string, bool>? without, int? port)
    {
        var name = $"patogramer-{Guid.NewGuid():N}".Substring(0, 24);
        var inside = extra?.ContainsKey("CI") == true ? new Dictionary<string, string> { ["CI"] = "1" } : [];
        var program = Processes.Start(Program, Line(Arguments(name, folder, command, port, inside)), folder, merge: true, keep: Check.MaxOutput * 4, without: without);
        program.StopFirst = () => RunAsync(Directory.Exists(folder) ? folder : Path.GetTempPath(), CancellationToken.None, "rm", "--force", name);
        return program;
    }

    /// <summary>Fails if the agent cannot work in the container: it must not go on without it.</summary>
    public async Task CheckAsync(CancellationToken ct, string? folder = null)
    {
        if (!ImageName.IsMatch(Image))
        {
            throw new InvalidOperationException(T("\"{0}\" is not the name of a container image: look at the option Agent: container.", Image));
        }
        using var limit = CancellationTokenSource.CreateLinkedTokenSource(ct);
        limit.CancelAfter(TimeSpan.FromSeconds(20));
        var system = "";
        try
        {
            system = await RunAsync(folder ?? Path.GetTempPath(), limit.Token, "version", "--format", "{{.Server.Os}}");
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            // it does not answer
        }
        if (system != "linux")
        {
            throw new InvalidOperationException(T("The agent has to work in a container, but Docker does not answer or does not run Linux containers. Start it, or empty the option Agent: container."));
        }
    }

    /// <summary>What the model has to know about where its commands run.</summary>
    public string Text => string.Join("\n",
        $"Commands run in Linux, with sh, in a new container of the image {Image} each time: only what is written in the project ({Place}) stays from one to the next.",
        Network ? "They have network. An application has to listen on 0.0.0.0, not only on localhost, so it can be called."
            : "They have no network: nothing can be downloaded, and call_app does not work. To try an application, start it and call it in the same command.",
        "The dependencies installed in the project are not there: use those of the image, or install them in the project's folder if you need them.");

    private static string Line(IEnumerable<string> arguments) => string.Join(" ", arguments.Select(Processes.Quote));

    /// <summary>What Docker says, or nothing if it fails or is not installed.</summary>
    private async Task<string> RunAsync(string folder, CancellationToken ct, params string[] arguments)
    {
        try
        {
            var result = await Processes.RunAsync(Program, Line(arguments), folder, ct).ConfigureAwait(false);
            return result.ExitCode == 0 ? result.Output.Trim() : "";
        }
        catch (Win32Exception)
        {
            return "";
        }
    }
}
