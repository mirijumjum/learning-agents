using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

namespace DevFactory.Core;

/// <summary>Project folder rules: which folder is the root and which paths may be read, sent or changed.</summary>
public static class Workspace
{
    /// <summary>Same limits as the VS Code extension and the server.</summary>
    public const int MaxFiles = 60;
    public const int MaxFileBytes = 400_000;
    public const int MaxContextChars = 380_000;

    /// <summary>Where the project guide is kept, in the repository (see ProjectGuide).</summary>
    public const string GuideFolder = ".patogramer";

    private static readonly string[] SkippedFolders =
        ["node_modules", ".git", "bin", "obj", "out", "dist", "build", "target", ".vs", ".vscode-test", ".venv", "venv", "__pycache__", ".idea"];

    private static readonly string[] BuildFiles =
        ["nuget.config", "directory.build.props", "directory.build.targets", "global.json", ".npmrc", "package.json"];

    private static readonly Regex KeyFile = new(@"\.(pfx|snk|pem|key|p12)$");
    private static readonly Regex EnvironmentSettings = new(@"^appsettings\..*\.json$");

    public static bool SamePath(string a, string b) => string.Equals(a, b, StringComparison.OrdinalIgnoreCase);

    /// <summary>The Git root above <paramref name="start"/>, or <paramref name="fallback"/> (the solution's folder) if there is none.</summary>
    public static string FindRoot(string start, string? fallback = null)
    {
        var folder = Directory.Exists(start) ? Path.GetFullPath(start) : Path.GetDirectoryName(Path.GetFullPath(start))!;
        for (var dir = new DirectoryInfo(folder); dir is not null; dir = dir.Parent)
        {
            if (IsRepository(dir.FullName))
            {
                return dir.FullName;
            }
        }
        return fallback is not null && IsInside(fallback, folder) ? Trim(fallback) : folder;
    }

    /// <summary>A worktree or a submodule has a ".git" file instead of a folder.</summary>
    public static bool IsRepository(string folder) => Directory.Exists(Path.Combine(folder, ".git")) || File.Exists(Path.Combine(folder, ".git"));

    public static bool IsInside(string root, string full)
    {
        var prefix = Trim(root) + Path.DirectorySeparatorChar;
        return SamePath(Trim(root), Trim(full)) || Path.GetFullPath(full).StartsWith(prefix, StringComparison.OrdinalIgnoreCase);
    }

    private static string Trim(string folder)
    {
        var full = Path.GetFullPath(folder);
        return full.Length > 3 ? full.TrimEnd('\\', '/') : full.TrimEnd('/');
    }

    /// <summary>The path as the server sees it: relative to the root, with '/'.</summary>
    public static string ToRelative(string root, string fullPath)
    {
        var full = Path.GetFullPath(fullPath);
        var prefix = Trim(root).TrimEnd('\\') + "\\";
        if (!full.StartsWith(prefix, StringComparison.OrdinalIgnoreCase) || full.Length == prefix.Length)
        {
            throw new InvalidOperationException(T("{0} is outside the project folder {1}.", fullPath, root));
        }
        return full.Substring(prefix.Length).Replace('\\', '/');
    }

    /// <summary>
    /// The full path for a path the model proposed. Refuses anything outside the root, inside .git, or
    /// reached through a link, whatever the server let through.
    /// </summary>
    public static string ToFull(string root, string relative)
    {
        if (string.IsNullOrWhiteSpace(relative) || relative.Contains(":") || relative[0] is '/' or '\\' || relative.IndexOfAny(Path.GetInvalidPathChars()) >= 0)
        {
            throw new InvalidOperationException(T("\"{0}\" is not a relative path.", relative ?? ""));
        }
        var parts = relative.Replace('\\', '/').Split('/');
        // Windows drops dots and spaces at the end of a name: ".git." would be ".git".
        if (parts.Any(p => p.TrimEnd('.', ' ') is "" || p.TrimEnd('.', ' ').Equals(".git", StringComparison.OrdinalIgnoreCase)))
        {
            throw new InvalidOperationException(T("\"{0}\" is not allowed.", relative));
        }
        var fullRoot = Trim(root);
        var full = Path.GetFullPath(Path.Combine(fullRoot, Path.Combine(parts)));
        if (!IsInside(fullRoot, full) || SamePath(full, fullRoot))
        {
            throw new InvalidOperationException(T("\"{0}\" is outside the project folder.", relative));
        }
        for (var dir = Path.GetDirectoryName(full)!; !SamePath(dir, fullRoot) && IsInside(fullRoot, dir); dir = Path.GetDirectoryName(dir)!)
        {
            if (IsLink(dir))
            {
                throw new InvalidOperationException(T("\"{0}\" goes through a link; change it by hand.", relative));
            }
        }
        if (IsLink(full))
        {
            throw new InvalidOperationException(T("\"{0}\" is a link; change it by hand.", relative));
        }
        return full;
    }

    /// <summary>Paths that deserve a second look before changing them: secrets, CI and build files.</summary>
    public static bool IsSensitive(string relative)
    {
        var lower = relative.ToLowerInvariant().Replace('\\', '/');
        var name = lower.Substring(lower.LastIndexOf('/') + 1);
        return lower.StartsWith(".github/", StringComparison.Ordinal)
            || lower.StartsWith(".vscode/", StringComparison.Ordinal)
            || name.StartsWith("appsettings", StringComparison.Ordinal)
            || BuildFiles.Contains(name)
            || MayHoldSecrets(relative);
    }

    /// <summary>Files that probably hold secrets: never sent without asking.</summary>
    public static bool MayHoldSecrets(string relative)
    {
        var name = relative.ToLowerInvariant().Replace('\\', '/').Split('/').Last();
        return name.StartsWith(".env", StringComparison.Ordinal)
            || name.Contains("secret")
            || name == ".npmrc"
            || KeyFile.IsMatch(name)
            || name.StartsWith("id_rsa", StringComparison.Ordinal)
            || name.StartsWith("id_ed25519", StringComparison.Ordinal)
            || EnvironmentSettings.IsMatch(name);
    }

    public static string Normalize(string text) => text.Replace("\r\n", "\n");

    public static string Hash(string text) => HexHash(Normalize(text));

    public static string HexHash(string text)
    {
        using var sha = SHA256.Create();
        return BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(text))).Replace("-", "");
    }

    /// <summary>Gives <paramref name="text"/> (always '\n' from the server) the line endings of <paramref name="like"/>.</summary>
    public static string MatchLineEndings(string text, string? like, string otherwise = "\r\n")
    {
        var normalized = Normalize(text);
        return like is null ? normalized.Replace("\n", otherwise) : like.Contains("\r\n") ? normalized.Replace("\n", "\r\n") : normalized;
    }

    /// <summary>Looks like a text file worth sending (not a binary or a huge generated file).</summary>
    public static bool IsText(string fullPath, long maxBytes = MaxFileBytes)
    {
        try
        {
            var info = new FileInfo(fullPath);
            if (!info.Exists || info.Length > maxBytes)
            {
                return false;
            }
            using var stream = new FileStream(fullPath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
            var buffer = new byte[Math.Min(8000, info.Length)];
            var read = stream.Read(buffer, 0, buffer.Length);
            return Array.IndexOf(buffer, (byte)0, 0, read) < 0;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return false;
        }
    }

    public static bool InSkippedFolder(string fullPath) => fullPath.Split('\\', '/').Any(p => SkippedFolders.Contains(p, StringComparer.OrdinalIgnoreCase));

    /// <summary>The files under a folder, without build output, dependencies and links.</summary>
    public static List<string> ListFiles(string folder, int max = 5000)
    {
        var files = new List<string>();
        var pending = new Queue<string>();
        pending.Enqueue(folder);
        while (pending.Count > 0 && files.Count < max)
        {
            var dir = pending.Dequeue();
            try
            {
                files.AddRange(Directory.EnumerateFiles(dir));
                foreach (var child in Directory.EnumerateDirectories(dir))
                {
                    if (!SkippedFolders.Contains(Path.GetFileName(child), StringComparer.OrdinalIgnoreCase) && !IsLink(child))
                    {
                        pending.Enqueue(child);
                    }
                }
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                // a folder that cannot be read
            }
        }
        files.Sort(StringComparer.OrdinalIgnoreCase);
        return files.Count > max ? files.GetRange(0, max) : files;
    }

    /// <summary>A symbolic link or a junction. Other reparse points (OneDrive files) are normal files.</summary>
    public static bool IsLink(string path)
    {
        const uint Symlink = 0xA000000C, MountPoint = 0xA0000003;
        var handle = FindFirstFile(path, out var data);
        if (handle == new IntPtr(-1))
        {
            return false;
        }
        FindClose(handle);
        return ((FileAttributes)data.Attributes & FileAttributes.ReparsePoint) != 0 && data.Reserved0 is (Symlink or MountPoint);
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct FindData
    {
        public uint Attributes;
        public uint CreatedLow, CreatedHigh;
        public uint AccessedLow, AccessedHigh;
        public uint WrittenLow, WrittenHigh;
        public uint SizeHigh;
        public uint SizeLow;
        public uint Reserved0;
        public uint Reserved1;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)]
        public string Name;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 14)]
        public string ShortName;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr FindFirstFile(string path, out FindData data);

    [DllImport("kernel32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool FindClose(IntPtr handle);
}
