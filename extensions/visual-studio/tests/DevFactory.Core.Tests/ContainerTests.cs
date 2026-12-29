using DevFactory.Core;

namespace DevFactory.Core.Tests;

/// <summary>
/// The life of a container, with a Docker of paper: it is Node with another name, that runs the files "run", "rm" and
/// "version" of the folder where it starts. Without Node there is nothing to try.
/// </summary>
public class ContainerTests
{
    private static readonly Container Image = new("node:22", false);

    private static bool Prepare(string folder)
    {
        var path = Environment.GetEnvironmentVariable("PATH") ?? "";
        var node = path.Split(';').Where(p => p.Trim().Length > 0).Select(p => Path.Combine(p.Trim(), "node.exe")).FirstOrDefault(File.Exists);
        if (node is null)
        {
            return false;
        }
        var tools = Directory.CreateDirectory(Path.Combine(folder, "tools")).FullName;
        File.Copy(node, Path.Combine(tools, "docker.exe"));
        Environment.SetEnvironmentVariable("PATH", $"{tools};{path}");
        File.WriteAllText(Path.Combine(folder, "run"), """
            const fs = require("fs");
            const name = process.argv[process.argv.indexOf("--name") + 1];
            fs.writeFileSync(name, "");
            console.log("inside: " + process.argv.at(-1));
            if (process.argv.at(-1) === "wait") setInterval(() => fs.existsSync(name) || process.exit(137), 50);
            else { fs.rmSync(name); process.exitCode = 3; }
            """);
        File.WriteAllText(Path.Combine(folder, "rm"), "require('fs').rmSync(process.argv.at(-1), { force: true });");
        File.WriteAllText(Path.Combine(folder, "version"), "console.log('linux');");
        return true;
    }

    [Fact]
    public async Task A_command_runs_in_it_and_cancelling_removes_it()
    {
        using var temp = new TempFolder();
        var path = Environment.GetEnvironmentVariable("PATH");
        try
        {
            if (!Prepare(temp.Path))
            {
                return;
            }
            var result = await Check.RunAsync("npm \"test\"", temp.Path, default, start: Image.Start);
            Assert.Equal((3, "inside: npm \"test\""), (result.ExitCode, result.Output));

            string[] Running() => Directory.GetFiles(temp.Path, "patogramer-*");
            using var stop = new CancellationTokenSource();
            var waiting = Check.RunAsync("wait", temp.Path, stop.Token, start: Image.Start);
            while (Running().Length == 0)
            {
                await Task.Delay(20);
            }
            stop.Cancel();
            await Assert.ThrowsAnyAsync<OperationCanceledException>(() => waiting);
            Assert.Empty(Running());

            await Image.CheckAsync(default, temp.Path);
            File.WriteAllText(Path.Combine(temp.Path, "version"), "process.exit(1);");
            await Assert.ThrowsAsync<InvalidOperationException>(() => Image.CheckAsync(default, temp.Path));
        }
        finally
        {
            Environment.SetEnvironmentVariable("PATH", path);
            await Task.Delay(500); // the last "rm" is still using the folder
        }
    }

    [Fact]
    public Task What_is_not_an_image_is_refused() =>
        Assert.ThrowsAsync<InvalidOperationException>(() => new Container("--privileged", false).CheckAsync(default));
}
