using System.Collections.Concurrent;
using System.Text;
using System.Text.RegularExpressions;

namespace Patogramer.Core;

/// <summary>A file as the agent leaves it; null content: deleted.</summary>
public sealed record WantedFile(string Path, string? Content)
{
    /// <summary>What it has, if it is not text.</summary>
    public byte[]? Bytes { get; init; }
}

/// <summary>What changed in the copy.</summary>
/// <param name="Before">The file when the copy was made; <paramref name="After"/>, now. With '\n', without a byte order mark. Null: there is none.</param>
public sealed record WorkChange(string Path, string? Before, string? After);

/// <summary>
/// The separate copy of a project where the agent works, so nothing touches the developer's files until they accept
/// the result. It has a Git repository of its own, with no history and no remote: comparing with its first commit
/// says what the agent changed, and there is nowhere to push.
/// </summary>
public sealed class WorkCopy : IDisposable
{
    private const string Prefix = "patogramer-";
    private const long MaxBytes = 2_000_000_000;
    private const int MaxFiles = 100_000;
    private static readonly TimeSpan Leftover = TimeSpan.FromDays(1);

    /// <summary>Installed dependencies: Git ignores them, but the tests need them. They are linked, not copied.</summary>
    private static readonly HashSet<string> Dependencies = new(StringComparer.OrdinalIgnoreCase) { "node_modules", ".venv", "venv", "vendor", "packages" };

    /// <summary>Settings files with secrets that somebody forgot to ignore. Examples of them are fine.</summary>
    private static readonly Regex EnvironmentFile = new(@"(^|/)\.env(?!.*(example|sample|template))[^/]*$", RegexOptions.IgnoreCase);

    /// <summary>So the copy behaves the same whatever the developer's own Git settings are.</summary>
    private const string GitSettings =
        "\n[core]\n\tautocrlf = false\n\tsafecrlf = false\n\tlongpaths = true\n\tfsmonitor = false\n\thooksPath = .git/no-hooks\n" +
        "[commit]\n\tgpgsign = false\n[user]\n\tname = Patogramer\n\temail = patogramer@localhost\n" +
        "[filter \"lfs\"]\n\tclean = \"\"\n\tsmudge = \"\"\n\tprocess = \"\"\n\trequired = false\n";

    private readonly string root;

    /// <summary>Git does one thing at a time with what it is about to compare.</summary>
    private readonly SemaphoreSlim staging = new(1, 1);

    private readonly List<string> linked = [];
    private string commit = "";

    private WorkCopy(string root, string folder)
    {
        this.root = root;
        Folder = folder;
    }

    public string Folder { get; }

    /// <summary>The dependencies linked into the copy, relative to it.</summary>
    public IReadOnlyList<string> Linked => linked;

    private static string Plain(string text) => Workspace.Normalize(text).TrimStart('\uFEFF');

    /// <summary>Copies the project as the developer has it now.</summary>
    /// <param name="unsaved">Open files with changes.</param>
    /// <param name="proposed">Changes still to be decided, that the agent starts from.</param>
    /// <param name="parent">Where the copy goes: the folder for temporary files.</param>
    /// <param name="withDependencies">Links the installed dependencies. Not when what runs there could not use them.</param>
    public static async Task<WorkCopy> CreateAsync(
        string root, IReadOnlyList<SourceFile> unsaved, IReadOnlyList<WantedFile> proposed, CancellationToken ct, string? parent = null, bool withDependencies = true)
    {
        parent = Junction.RealPath(parent ?? Path.GetTempPath()) ?? Path.GetTempPath();
        var files = (await Repository.FilesAsync(root, ct)).Where(f => !EnvironmentFile.IsMatch(f.Path)).ToList();
        if (files.Count > MaxFiles || files.Sum(f => f.Size) > MaxBytes)
        {
            throw new InvalidOperationException(T("The project is too large for the agent: it works in a copy of it."));
        }
        var copy = new WorkCopy(root, NewFolder(parent));
        try
        {
            await Task.Run(() =>
            {
                RemoveLeftovers(parent);
                copy.CopyFiles(files, ct);
            }, ct);
            var copied = new HashSet<string>(files.Select(f => f.Path), StringComparer.Ordinal);
            foreach (var file in unsaved.Where(f => copied.Contains(f.Path) && !f.Content.Contains("\uFFFD"))) // open in the wrong encoding: as it is on the disk
            {
                copy.Write(file.Path, file.Content);
            }
            if (withDependencies)
            {
                await copy.LinkDependenciesAsync(ct);
            }
            await copy.GitAsync(ct, "init", "-q", "--template=");
            copy.Prepare();
            await copy.GitAsync(ct, "add", "-A");
            await copy.GitAsync(ct, "commit", "-q", "--allow-empty", "--no-verify", "-m", "The project as it was");
            copy.commit = (await copy.GitAsync(ct, "rev-parse", "HEAD")).Trim();
            foreach (var file in proposed)
            {
                if (file.Bytes is not null)
                {
                    copy.WriteBytes(file.Path, file.Bytes);
                }
                else if (file.Content is null)
                {
                    copy.Remove(file.Path);
                }
                else
                {
                    copy.Write(file.Path, file.Content);
                }
            }
            return copy;
        }
        catch
        {
            copy.Dispose();
            throw;
        }
    }

    /// <summary>Another copy, of what this one has now, for a helper. What it changes is told apart from what was here.</summary>
    public async Task<WorkCopy> ForkAsync(CancellationToken ct) => await BranchAsync(await StateAsync(), ct);

    /// <summary>The project as it was before anything changed, but with some files as they are here now.</summary>
    public async Task<WorkCopy> AsItWasAsync(IReadOnlyList<string> files, CancellationToken ct)
    {
        var before = await BranchAsync($"{commit}^{{tree}}", ct);
        try
        {
            foreach (var file in files)
            {
                Directory.CreateDirectory(Path.GetDirectoryName(before.Full(file))!);
                File.Copy(Full(file), before.Full(file), true);
            }
            return before;
        }
        catch
        {
            before.Dispose();
            throw;
        }
    }

    private async Task<WorkCopy> BranchAsync(string tree, CancellationToken ct)
    {
        var from = (await GitAsync(ct, "commit-tree", tree, "-m", "The project as it was")).Trim();
        var copy = new WorkCopy(root, NewFolder(Path.GetDirectoryName(Folder)!));
        try
        {
            Directory.CreateDirectory(copy.Folder);
            await copy.GitAsync(ct, "clone", "-q", "--shared", "--no-checkout", "--template=", Folder, ".");
            copy.linked.AddRange(linked);
            copy.Prepare();
            await copy.GitAsync(ct, "checkout", "-q", "--detach", from);
            copy.commit = from;
            await Task.Run(() => linked.ForEach(l => copy.LinkTree(Path.Combine(root, l.Replace('/', '\\')), Path.Combine(copy.Folder, l.Replace('/', '\\')))), ct);
            return copy;
        }
        catch
        {
            copy.Dispose();
            throw;
        }
    }

    private static string NewFolder(string parent) => Path.Combine(parent, Prefix + Guid.NewGuid().ToString("N").Substring(0, 8));

    /// <summary>The settings of its repository, that has just been made.</summary>
    private void Prepare()
    {
        File.AppendAllText(Path.Combine(Folder, ".git", "config"), GitSettings);
        Ignore();
    }

    private Task<string> GitAsync(CancellationToken ct, params string[] arguments) => Git.RunAsync(Folder, ct, arguments);

    /// <summary>Beyond the length old programs of Windows can use, a path needs this mark.</summary>
    private static string Long(string path) => path.Length < 240 || path.StartsWith(@"\\", StringComparison.Ordinal) ? path : @"\\?\" + path;

    private void CopyFiles(List<RepositoryFile> files, CancellationToken ct)
    {
        Directory.CreateDirectory(Folder);
        var made = new ConcurrentDictionary<string, bool>(StringComparer.OrdinalIgnoreCase);
        Parallel.ForEach(files, new ParallelOptions { MaxDegreeOfParallelism = 8 }, (file, loop) =>
        {
            if (ct.IsCancellationRequested)
            {
                loop.Stop();
                return;
            }
            var relative = file.Path.Replace('/', '\\');
            var target = Path.Combine(Folder, relative);
            if (made.TryAdd(Path.GetDirectoryName(target)!, true))
            {
                Directory.CreateDirectory(Long(Path.GetDirectoryName(target)!));
            }
            else if (!Directory.Exists(Long(Path.GetDirectoryName(target)!)))
            {
                Directory.CreateDirectory(Long(Path.GetDirectoryName(target)!)); // another file is still making it
            }
            File.Copy(Long(Path.Combine(root, relative)), Long(target), true);
            File.SetAttributes(Long(target), FileAttributes.Normal);
        });
        ct.ThrowIfCancellationRequested();
    }

    /// <summary>What Git ignores here: the same as in the project, and the links (a pattern ending in "/" does not match them).</summary>
    private void Ignore()
    {
        var own = Path.Combine(root, ".git", "info", "exclude");
        var info = Path.Combine(Folder, ".git", "info");
        Directory.CreateDirectory(info);
        File.WriteAllText(Path.Combine(info, "exclude"), string.Join("\n", new[] { File.Exists(own) ? File.ReadAllText(own) : "" }.Concat(linked.Select(l => $"/{l}"))) + "\n");
    }

    private async Task LinkDependenciesAsync(CancellationToken ct)
    {
        var found = Workspace.IsRepository(root)
            ? (await Git.RunAsync(root, ct, "ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z"))
                .Split('\0').Where(p => p.EndsWith("/", StringComparison.Ordinal)).Select(p => p.TrimEnd('/')).ToList()
            : new DirectoryInfo(root).GetDirectories().Select(d => d.Name).ToList();
        await Task.Run(() =>
        {
            foreach (var relative in found.Where(p => Dependencies.Contains(p.Split('/').Last())))
            {
                var target = Path.Combine(Folder, relative.Replace('/', '\\'));
                var parts = relative.Split('/');
                if (!Directory.Exists(target) && !parts.Take(parts.Length - 1).Any(Dependencies.Contains))
                {
                    LinkTree(Path.Combine(root, relative.Replace('/', '\\')), target);
                    linked.Add(relative);
                }
            }
        }, ct);
    }

    /// <summary>In the copy, what a link of node_modules to one of the project's own packages points at; null for any other entry.</summary>
    private string? Own(FileSystemInfo entry)
    {
        if ((entry.Attributes & FileAttributes.ReparsePoint) == 0 || !Workspace.IsLink(entry.FullName)
            || Junction.RealPath(entry.FullName) is not { } real || Junction.RealPath(root) is not { } from
            || !Workspace.IsInside(from, real) || Workspace.SamePath(from, real))
        {
            return null;
        }
        var relative = Workspace.ToRelative(from, real);
        return relative.Split('/').Contains("node_modules") ? null : Path.Combine(Folder, relative.Replace('/', '\\'));
    }

    /// <summary>Links a folder. In a monorepo node_modules has links to the project's own packages: those go to the copy.</summary>
    private void LinkTree(string source, string target)
    {
        var entries = new DirectoryInfo(source).GetFileSystemInfos();
        var mixedScopes = entries.OfType<DirectoryInfo>().Where(e => e.Name.StartsWith("@", StringComparison.Ordinal) && !Workspace.IsLink(e.FullName)
            && e.GetFileSystemInfos().Any(x => Own(x) is not null)).ToList();
        Directory.CreateDirectory(Path.GetDirectoryName(target)!);
        if (mixedScopes.Count == 0 && !entries.Any(e => Own(e) is not null))
        {
            Junction.Create(target, source);
            return;
        }
        Directory.CreateDirectory(target);
        foreach (var entry in entries)
        {
            var to = Path.Combine(target, entry.Name);
            if (entry is FileInfo file)
            {
                file.CopyTo(to);
            }
            else if (mixedScopes.Contains(entry))
            {
                LinkTree(entry.FullName, to);
            }
            else
            {
                Junction.Create(to, Own(entry) ?? entry.FullName);
            }
        }
    }

    /// <summary>For Python: an environment that points at the project's source has to see the copy's instead.</summary>
    public IReadOnlyDictionary<string, string> Environment
    {
        get
        {
            var places = linked.Where(l => l.Split('/').Last().TrimStart('.') == "venv")
                .Select(l => Path.GetDirectoryName(Path.Combine(Folder, l.Replace('/', '\\')))!)
                .SelectMany(project => new[] { Path.Combine(project, "src"), project }).Where(Directory.Exists).ToList();
            return places.Count == 0
                ? new Dictionary<string, string>()
                : new Dictionary<string, string>
                {
                    ["PYTHONPATH"] = string.Join(";", places.Append(System.Environment.GetEnvironmentVariable("PYTHONPATH") ?? "").Where(p => p.Length > 0)),
                };
        }
    }

    public string Full(string relative) =>
        Repository.InGuide(relative) ? throw new InvalidOperationException(T("\"{0}\" is not allowed.", relative)) : Workspace.ToFull(Folder, relative);

    /// <summary>The text of a file, or null if there is none. Throws if it is not text.</summary>
    public string? Read(string relative) => Decoded(relative)?.Text;

    private Decoded? Decoded(string relative)
    {
        var full = Full(relative);
        if (!File.Exists(full))
        {
            return null;
        }
        return (Workspace.IsText(full) ? OldEncoding.Decode(File.ReadAllBytes(full)) : null)
            ?? throw new InvalidOperationException(T("{0} is not a text file, or it is too large.", relative));
    }

    /// <summary>Writes a file with the encoding and the line endings it had, or those of the project.</summary>
    public void Write(string relative, string content)
    {
        var full = Full(relative);
        var before = Decoded(relative);
        var mark = before?.Text.StartsWith("\uFEFF", StringComparison.Ordinal) == true && !content.StartsWith("\uFEFF", StringComparison.Ordinal) ? "\uFEFF" : "";
        byte[] bytes;
        try
        {
            bytes = OldEncoding.Encode(mark + Workspace.MatchLineEndings(content, before?.Text, "\n"), before?.Old == true);
        }
        catch (MissingCharacterException ex)
        {
            throw new InvalidOperationException(
                $"{relative} is saved in the old encoding Windows-1252, where \"{ex.Character}\" does not exist. Write it in another way, for example with an escape of the language.");
        }
        Directory.CreateDirectory(Path.GetDirectoryName(full)!);
        File.WriteAllBytes(full, bytes);
    }

    /// <summary>A file as it is, whatever it has inside.</summary>
    public byte[]? ReadBytes(string relative) => Documents.Read(Full(relative));

    public void WriteBytes(string relative, byte[] bytes)
    {
        var full = Full(relative);
        Directory.CreateDirectory(Path.GetDirectoryName(full)!);
        File.WriteAllBytes(full, bytes);
    }

    /// <summary>Whether two contents are the same but for the line endings and the byte order mark.</summary>
    public static bool IsSame(string one, string other) => Plain(one) == Plain(other);

    public void Remove(string relative)
    {
        var full = Full(relative);
        if (File.Exists(full))
        {
            File.Delete(full);
        }
    }

    /// <summary>Identifies what the copy has now: it is the same while nothing changes.</summary>
    public async Task<string> StateAsync() => (await StagedAsync("write-tree")).Trim();

    /// <summary>Asks Git something about all that the copy has now.</summary>
    private async Task<string> StagedAsync(params string[] arguments)
    {
        await staging.WaitAsync();
        try
        {
            await GitAsync(CancellationToken.None, "add", "-A");
            return await GitAsync(CancellationToken.None, arguments);
        }
        finally
        {
            staging.Release();
        }
    }

    /// <summary>
    /// What is different from the project as it was. Documents are the files that are delivered whole, and Skipped those that are
    /// not delivered: of other formats that are not text, very large or with secrets.
    /// </summary>
    public async Task<(List<WorkChange> Changes, List<DocumentChange> Documents, List<string> Skipped)> ChangesAsync()
    {
        var fields = (await StagedAsync("diff", "--cached", "--name-status", "--no-renames", "-z", commit)).Split(['\0'], StringSplitOptions.RemoveEmptyEntries);
        var changes = new List<WorkChange>();
        var documents = new List<DocumentChange>();
        var skipped = new List<string>();
        for (var i = 0; i + 1 < fields.Length; i += 2)
        {
            var name = fields[i + 1];
            if (Repository.InGuide(name))
            {
                continue;
            }
            var raw = fields[i] == "A" ? null : await Git.BytesAsync(Folder, CancellationToken.None, 0, "cat-file", "blob", $"{commit}:{name}");
            var before = raw is null ? null : OldEncoding.Decode(raw)?.Text;
            var full = Path.Combine(Folder, name.Replace('/', '\\'));
            var deleted = fields[i] == "D";
            var now = !deleted && Workspace.IsText(full) ? OldEncoding.ReadFile(full) : null;
            var unreadable = (raw is not null && before is null) || (!deleted && now is null);
            if (Documents.CanDeliver(name) && (unreadable || Documents.Is(name)) && !Workspace.MayHoldSecrets(name))
            {
                var bytes = deleted || new FileInfo(full) is { Exists: true, Length: > Documents.MaxBytes } ? null : Documents.Read(full);
                if (!deleted && bytes is null)
                {
                    skipped.Add(name);
                }
                else if (!Documents.Same(raw, bytes))
                {
                    documents.Add(new DocumentChange(name, raw, bytes));
                }
                continue;
            }
            if (EnvironmentFile.IsMatch(name) || unreadable)
            {
                skipped.Add(name);
                continue;
            }
            before = before is null ? null : Plain(before);
            var after = now is null ? null : Plain(now);
            if (before is null || after is null || before != after)
            {
                changes.Add(new WorkChange(name, before, after));
            }
        }
        return (changes, documents, skipped);
    }

    /// <summary>
    /// The developer changed a file while the agent worked: both changes together, or null if they touch the same lines.
    /// </summary>
    public static async Task<string?> MergeAsync(string current, string before, string after)
    {
        var folder = Path.Combine(Path.GetTempPath(), $"patogramer-merge-{Guid.NewGuid():N}");
        Directory.CreateDirectory(folder);
        try
        {
            foreach (var (name, content) in new[] { ("current", current), ("before", before), ("after", after) })
            {
                File.WriteAllText(Path.Combine(folder, name), Plain(content), new UTF8Encoding(false));
            }
            return await Git.RunAsync(folder, CancellationToken.None, "merge-file", "-p", "-q", "current", "before", "after");
        }
        catch (InvalidOperationException)
        {
            return null;
        }
        finally
        {
            Directory.Delete(folder, true);
        }
    }

    /// <summary>Deletes the copy, in the background. The links first, so what they point at is never at risk.</summary>
    public void Dispose() => _ = DeleteAsync(Folder);

    /// <summary>A program may still have something open: tries again later, and if not, when another task starts after a day.</summary>
    public static async Task DeleteAsync(string folder)
    {
        for (var tries = 0; tries < 4; tries++)
        {
            try
            {
                await Task.Run(() => Delete(new DirectoryInfo(folder))).ConfigureAwait(false);
                return;
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                await Task.Delay(TimeSpan.FromSeconds(15)).ConfigureAwait(false);
            }
        }
    }

    private static void Delete(DirectoryInfo folder)
    {
        if (!folder.Exists)
        {
            return;
        }
        foreach (var entry in folder.GetFileSystemInfos())
        {
            if (entry is DirectoryInfo child)
            {
                if ((child.Attributes & FileAttributes.ReparsePoint) != 0)
                {
                    Directory.Delete(child.FullName, false); // the link, not what it points at
                }
                else
                {
                    Delete(child);
                }
                continue;
            }
            if ((entry.Attributes & FileAttributes.ReadOnly) != 0)
            {
                entry.Attributes = FileAttributes.Normal; // Git leaves some files read only
            }
            entry.Delete();
        }
        folder.Delete(false);
    }

    /// <summary>Copies left behind when Visual Studio was closed in the middle of a task.</summary>
    private static void RemoveLeftovers(string parent)
    {
        foreach (var folder in Directory.EnumerateDirectories(parent, Prefix + "*").Where(f => DateTime.UtcNow - Directory.GetLastWriteTimeUtc(f) > Leftover).ToList())
        {
            _ = DeleteAsync(folder);
        }
    }
}
