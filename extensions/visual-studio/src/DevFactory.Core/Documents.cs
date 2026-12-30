using System.Text.RegularExpressions;

namespace DevFactory.Core;

/// <summary>A file that is not text, as it was and as it is left. Null: there is none.</summary>
public sealed record DocumentChange(string Path, byte[]? Before, byte[]? After)
{
    public string Action => After is null ? "delete" : Before is null ? "create" : "modify";
}

/// <summary>
/// Files that are not text and that the agent may deliver all the same: documents, spreadsheets, presentations, pictures...
/// They go whole, byte by byte: there is nothing to compare line by line. Only known formats, so what a build leaves behind
/// is not taken for a result, and none that can carry programs inside (macros), because they are opened to look at them.
/// The same as in the VS Code extension (core/documents.ts).
/// </summary>
public static class Documents
{
    public const long MaxBytes = 25_000_000;

    private static readonly Regex Formats = new(
        @"\.(pdf|docx|xlsx|pptx|odt|ods|odp|epub|png|jpe?g|gif|webp|bmp|ico|tiff?|mp3|wav|ogg|mp4|webm|ttf|otf|woff2?)$", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

    /// <summary>Text, but often too large to be shown as a change.</summary>
    private static readonly Regex Tables = new(@"\.(csv|tsv)$", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

    /// <summary>Never handled as text, even if it looks like it: some PDF files are only letters, and other line endings break them.</summary>
    public static bool Is(string path) => Formats.IsMatch(path);

    /// <summary>Whether a file that cannot be shown as text may be delivered whole.</summary>
    public static bool CanDeliver(string path) => Formats.IsMatch(path) || Tables.IsMatch(path);

    /// <summary>The bytes of a file, or null if there is none. Links are not followed.</summary>
    public static byte[]? Read(string fullPath)
    {
        var info = new FileInfo(fullPath);
        if (!info.Exists || (info.Attributes & FileAttributes.ReparsePoint) != 0)
        {
            return null;
        }
        using var stream = new FileStream(fullPath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete); // it may be open in Word
        using var bytes = new MemoryStream();
        stream.CopyTo(bytes);
        return bytes.ToArray();
    }

    public static bool Same(byte[]? one, byte[]? other) => one is null || other is null ? one == other : one.Length == other.Length && one.SequenceEqual(other);

    /// <summary>Leaves a file of the project with these bytes; null deletes it.</summary>
    /// <param name="name">What to call it if it cannot be done.</param>
    public static void Write(string fullPath, string name, byte[]? bytes)
    {
        try
        {
            if (bytes is null)
            {
                if (File.Exists(fullPath))
                {
                    File.Delete(fullPath);
                }
                return;
            }
            Directory.CreateDirectory(Path.GetDirectoryName(fullPath)!);
            File.WriteAllBytes(fullPath, bytes);
        }
        catch (Exception ex) when (ex is UnauthorizedAccessException || (ex is IOException && (ex.HResult & 0xFFFF) is 32 or 33)) // in use
        {
            throw new InvalidOperationException(T("{0} cannot be written: if it is open in another program, close it and try again.", name));
        }
    }
}
