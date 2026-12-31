using System.ComponentModel;
using System.Diagnostics;
using System.Text;

namespace Patogramer.Core;

public sealed record ProcessResult(int ExitCode, string Output, string Error);

public static class Processes
{
    private static readonly TimeSpan FollowEvery = TimeSpan.FromMilliseconds(200);

    /// <summary>One argument, quoted as the C runtime reads it back.</summary>
    public static string Quote(string argument)
    {
        if (argument.Length > 0 && argument.IndexOfAny([' ', '\t', '\n', '"']) < 0)
        {
            return argument;
        }
        var quoted = new StringBuilder("\"");
        var slashes = 0;
        foreach (var c in argument)
        {
            if (c == '\\')
            {
                slashes++;
                continue;
            }
            quoted.Append('\\', c == '"' ? (slashes * 2) + 1 : slashes).Append(c);
            slashes = 0;
        }
        return quoted.Append('\\', slashes * 2).Append('"').ToString();
    }

    /// <summary>Runs a program without a window. Cancelling stops it and everything it started.</summary>
    /// <param name="onOutput">Gets all the output so far, now and then while it runs, where the caller runs.</param>
    /// <param name="without">Which variables of Visual Studio's environment the program does not get.</param>
    /// <param name="raw">Gets what it writes as it is, instead of <see cref="ProcessResult.Output"/>.</param>
    public static async Task<ProcessResult> RunAsync(
        string program, string arguments, string folder, CancellationToken ct, bool merge = false, int keep = int.MaxValue,
        IReadOnlyDictionary<string, string>? environment = null, Func<string, bool>? without = null, Action<string>? onOutput = null, Stream? raw = null)
    {
        ct.ThrowIfCancellationRequested();
        return await WaitAsync(Start(program, arguments, folder, merge, keep, environment, without, raw), ct, merge, onOutput);
    }

    /// <summary>Waits until a program ends. Cancelling stops it.</summary>
    public static async Task<ProcessResult> WaitAsync(RunningProgram running, CancellationToken ct, bool merge = false, Action<string>? onOutput = null)
    {
        using (ct.Register(running.Stop))
        {
            if (onOutput is not null)
            {
                await FollowAsync(running, onOutput);
            }
            var exitCode = await running.Ended;
            ct.ThrowIfCancellationRequested();
            return new ProcessResult(exitCode, running.Output, merge ? "" : running.Error);
        }
    }

    /// <summary>Starts a program without a window, and leaves it running. The parameters are those of <see cref="RunAsync"/>.</summary>
    public static RunningProgram Start(
        string program, string arguments, string folder, bool merge = false, int keep = int.MaxValue,
        IReadOnlyDictionary<string, string>? environment = null, Func<string, bool>? without = null, Stream? raw = null)
    {
        var start = new ProcessStartInfo(program, arguments)
        {
            WorkingDirectory = folder,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            RedirectStandardInput = true,
            UseShellExecute = false,
            CreateNoWindow = true,
            StandardOutputEncoding = Encoding.UTF8,
            StandardErrorEncoding = Encoding.UTF8,
        };
        foreach (var name in start.EnvironmentVariables.Keys.Cast<string>().Where(n => without?.Invoke(n) == true).ToList())
        {
            start.EnvironmentVariables.Remove(name);
        }
        foreach (var pair in environment ?? new Dictionary<string, string>())
        {
            start.EnvironmentVariables[pair.Key] = pair.Value;
        }
        return new RunningProgram(start, merge, keep, raw);
    }

    private static async Task FollowAsync(RunningProgram running, Action<string> onOutput)
    {
        var told = "";
        while (await Task.WhenAny(running.Ended, Task.Delay(FollowEvery)) != running.Ended)
        {
            var now = running.Output;
            if (now != told)
            {
                onOutput(told = now);
            }
        }
    }

}

/// <summary>A program that is running, with all it starts.</summary>
public sealed class RunningProgram
{
    /// <summary>A child left running (a build server) may keep the pipes open: they are not waited for longer than this.</summary>
    private static readonly TimeSpan LastOutput = TimeSpan.FromSeconds(3);

    private readonly StringBuilder output = new();
    private readonly StringBuilder error;
    private readonly int id;

    internal RunningProgram(ProcessStartInfo start, bool merge, int keep, Stream? raw)
    {
        error = merge ? output : new StringBuilder();
        var process = new Process { StartInfo = start, EnableRaisingEvents = true };
        var exited = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        process.Exited += (_, _) => exited.TrySetResult(true);
        process.Start();
        id = process.Id;
        process.StandardInput.Close();
        var reading = Task.WhenAll(
            raw is null ? PumpAsync(process.StandardOutput, output, keep) : PumpAsync(process.StandardOutput.BaseStream, raw), PumpAsync(process.StandardError, error, keep));
        Ended = EndAsync(process, exited.Task, reading);
    }

    /// <summary>What has to be done before stopping it, if it is only the way to something that runs elsewhere (a container). And once more after it.</summary>
    internal Func<Task>? StopFirst { get; set; }

    /// <summary>Its exit code.</summary>
    public Task<int> Ended { get; }

    /// <summary>What it has written so far.</summary>
    public string Output => Read(output, false);

    public string Error => Read(error, false);

    /// <summary>What it has written since the last time.</summary>
    public string TakeOutput() => Read(output, true);

    private static string Read(StringBuilder from, bool take)
    {
        lock (from)
        {
            var text = from.ToString();
            if (take)
            {
                from.Clear();
            }
            return text;
        }
    }

    private static async Task<int> EndAsync(Process process, Task exited, Task reading)
    {
        using (process)
        {
            await exited.ConfigureAwait(false);
            await Task.WhenAny(reading, Task.Delay(LastOutput)).ConfigureAwait(false);
            return process.ExitCode;
        }
    }

    private static Task PumpAsync(Stream from, Stream to) => Task.Run(() =>
    {
        try
        {
            from.CopyTo(to);
        }
        catch (Exception ex) when (ex is IOException or ObjectDisposedException or InvalidOperationException)
        {
            // the process is gone
        }
    });

    private static Task PumpAsync(StreamReader reader, StringBuilder into, int keep) => Task.Run(() =>
    {
        try
        {
            var buffer = new char[4096];
            int read;
            while ((read = reader.Read(buffer, 0, buffer.Length)) > 0)
            {
                lock (into)
                {
                    into.Append(buffer, 0, read);
                    if (into.Length > (long)keep * 2)
                    {
                        into.Remove(0, into.Length - keep);
                    }
                }
            }
        }
        catch (Exception ex) when (ex is IOException or ObjectDisposedException or InvalidOperationException)
        {
            // the process is gone
        }
    });

    /// <summary>Stops it, and everything it started.</summary>
    public void Stop()
    {
        if (StopFirst is { } first && !Ended.IsCompleted)
        {
            _ = Task.Run(async () =>
            {
                await first();
                Kill();
                await Ended;
                await first(); // it may have been about to start
            });
            return;
        }
        Kill();
    }

    private void Kill()
    {
        if (Ended.IsCompleted)
        {
            return;
        }
        try
        {
            Process.Start(new ProcessStartInfo("taskkill", $"/pid {id} /T /F") { CreateNoWindow = true, UseShellExecute = false })?.Dispose();
        }
        catch (Win32Exception)
        {
            // it cannot be stopped: it ends by itself
        }
    }
}
