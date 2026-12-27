using System.ComponentModel;
using System.Diagnostics;
using System.Text;

namespace DevFactory.Core;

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
    public static async Task<ProcessResult> RunAsync(
        string program, string arguments, string folder, CancellationToken ct, bool merge = false, int keep = int.MaxValue,
        IReadOnlyDictionary<string, string>? environment = null, Func<string, bool>? without = null, Action<string>? onOutput = null)
    {
        ct.ThrowIfCancellationRequested();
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
        using var process = new Process { StartInfo = start, EnableRaisingEvents = true };
        var exited = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        process.Exited += (_, _) => exited.TrySetResult(true);
        process.Start();
        process.StandardInput.Close();
        var output = new StringBuilder();
        var error = merge ? output : new StringBuilder();
        var reading = Task.WhenAll(PumpAsync(process.StandardOutput, output, keep), PumpAsync(process.StandardError, error, keep));
        using (ct.Register(() => Kill(process.Id)))
        {
            if (onOutput is not null)
            {
                await FollowAsync(exited.Task, output, onOutput);
            }
            await exited.Task;
            // A child left running (a build server) may keep the pipes open: do not wait for it for ever.
            await Task.WhenAny(reading, Task.Delay(3000));
        }
        ct.ThrowIfCancellationRequested();
        lock (output)
        {
            lock (error)
            {
                return new ProcessResult(process.ExitCode, output.ToString(), merge ? "" : error.ToString());
            }
        }
    }

    private static async Task FollowAsync(Task exited, StringBuilder output, Action<string> onOutput)
    {
        var told = "";
        while (await Task.WhenAny(exited, Task.Delay(FollowEvery)) != exited)
        {
            string now;
            lock (output)
            {
                now = output.ToString();
            }
            if (now != told)
            {
                onOutput(told = now);
            }
        }
    }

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

    private static void Kill(int id)
    {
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
