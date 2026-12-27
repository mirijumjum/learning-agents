using System.Text.RegularExpressions;

namespace DevFactory.Core;

public sealed record RepositoryFile(string Path, long Size);

/// <summary>
/// Which files of a repository may be read without asking the developer about each one: to write the project guide,
/// or when the model looks at the project with its tools.
/// </summary>
public static class Repository
{
    /// <summary>Folders of installed or built things, for projects without Git to say what to ignore.</summary>
    private static readonly HashSet<string> Built = new(StringComparer.OrdinalIgnoreCase)
        { "node_modules", "bin", "obj", "out", "dist", "build", "target", "packages", "venv", "__pycache__", "vendor" };

    private static readonly Regex Generated = new(
        @"(^|/)(node_modules|vendor|third_party)/" +
        @"|(^|/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|poetry\.lock|uv\.lock|pipfile\.lock|cargo\.lock|composer\.lock|gemfile\.lock|go\.sum|packages\.lock\.json)$" +
        @"|\.(min\.js|min\.css|map|snap|designer\.cs|g\.cs|g\.i\.cs|pb\.go|svg|csv|tsv|jsonl|log|lock)$" +
        @"|_pb2(_grpc)?\.py$");

    private static readonly Regex MoreSecrets = new(@"^(appsettings.*\.json|credentials.*|.*\.(tfvars|tfstate|keystore|jks|ppk|kdbx|publishsettings)|\.netrc|\.pypirc|\.htpasswd|id_(dsa|ecdsa).*)$");
    private static readonly Regex PrivateKey = new("-----BEGIN [A-Z ]*PRIVATE KEY-----");

    /// <summary>The files of the repository that Git does not ignore, sorted. Without links, submodules or the project guide.</summary>
    public static async Task<List<RepositoryFile>> FilesAsync(string root, CancellationToken ct)
    {
        IEnumerable<string>? listed = Workspace.IsRepository(root)
            ? (await Git.RunAsync(root, ct, "ls-files", "--cached", "--others", "--exclude-standard", "-z")).Split(['\0'], StringSplitOptions.RemoveEmptyEntries)
            : null;
        return await Task.Run(() =>
        {
            var files = new List<RepositoryFile>();
            foreach (var relative in (listed ?? Walk(root)).Distinct().Where(p => !InGuide(p)).OrderBy(p => p, StringComparer.Ordinal))
            {
                ct.ThrowIfCancellationRequested();
                try
                {
                    var full = Path.Combine(root, relative.Replace('/', '\\'));
                    var info = new FileInfo(full);
                    if (info.Exists && ((info.Attributes & FileAttributes.ReparsePoint) == 0 || !Workspace.IsLink(full)))
                    {
                        files.Add(new RepositoryFile(relative, info.Length));
                    }
                }
                catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or ArgumentException or NotSupportedException)
                {
                    // a name Windows cannot have, or a file that cannot be seen
                }
            }
            return files;
        }, ct);
    }

    private static IEnumerable<string> Walk(string root)
    {
        var pending = new Stack<string>();
        pending.Push("");
        while (pending.Count > 0)
        {
            var folder = pending.Pop();
            DirectoryInfo[] folders;
            FileInfo[] files;
            try
            {
                var here = new DirectoryInfo(Path.Combine(root, folder));
                (folders, files) = (here.GetDirectories(), here.GetFiles());
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                continue; // a folder that cannot be read
            }
            foreach (var file in files)
            {
                yield return folder + file.Name;
            }
            foreach (var child in folders)
            {
                if (!child.Name.StartsWith(".", StringComparison.Ordinal) && !Built.Contains(child.Name) && !Workspace.IsLink(child.FullName))
                {
                    pending.Push($"{folder}{child.Name}/");
                }
            }
        }
    }

    public static bool InGuide(string relative) => relative.StartsWith(Workspace.GuideFolder + "/", StringComparison.OrdinalIgnoreCase);

    /// <summary>More careful than <see cref="Workspace.MayHoldSecrets"/>: here the developer is not asked, so in doubt it is not read.</summary>
    public static bool IsSecret(string relative) =>
        Workspace.MayHoldSecrets(relative) || MoreSecrets.IsMatch(relative.ToLowerInvariant().Replace('\\', '/').Split('/').Last());

    public static bool HasPrivateKey(string content) => PrivateKey.IsMatch(content);

    /// <summary>Lock files, minified code, data...: long, and nobody writes them.</summary>
    public static bool IsGenerated(string relative) => Generated.IsMatch(relative.ToLowerInvariant());
}
