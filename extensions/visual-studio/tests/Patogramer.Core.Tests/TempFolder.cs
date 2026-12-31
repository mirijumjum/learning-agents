namespace Patogramer.Core.Tests;

public sealed class TempFolder : IDisposable
{
    public TempFolder() => Directory.CreateDirectory(Path);

    public string Path { get; } = System.IO.Path.Combine(System.IO.Path.GetTempPath(), $"patogramer-{Guid.NewGuid():N}");

    public string Full(string relative) => System.IO.Path.Combine(Path, relative.Replace('/', '\\'));

    public string Write(string relative, string text)
    {
        var full = Full(relative);
        Directory.CreateDirectory(System.IO.Path.GetDirectoryName(full)!);
        File.WriteAllText(full, text);
        return full;
    }

    /// <summary>Makes it a repository with one commit.</summary>
    public async Task CommitAsync(params (string Path, string Text)[] files)
    {
        await Git.RunAsync(Path, default, "init", "-q");
        await Git.RunAsync(Path, default, "config", "core.autocrlf", "false");
        foreach (var (path, text) in files)
        {
            Write(path, text);
        }
        await Git.RunAsync(Path, default, "add", ".");
        await Git.RunAsync(Path, default, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "x");
    }

    public void Dispose()
    {
        for (var attempt = 0; ; attempt++)
        {
            try
            {
                foreach (var file in Directory.EnumerateFiles(Path, "*", SearchOption.AllDirectories))
                {
                    File.SetAttributes(file, FileAttributes.Normal);
                }
                Directory.Delete(Path, true);
                return;
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                if (attempt == 50)
                {
                    return; // it stays in the temporary folder: why the test failed matters more
                }
                Thread.Sleep(50); // Git, or something being saved, may still be closing
            }
        }
    }
}
