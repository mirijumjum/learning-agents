using System.Text.RegularExpressions;

namespace Patogramer.Core;

/// <param name="Line">1-based.</param>
public sealed record FileLink(string Path, int Line);

/// <summary>Files named in the chat ("src/Calc.cs:12"), to open them with a click.</summary>
public static class Links
{
    /// <summary>Names that may be files: with an extension, and maybe folders before and a line (":12", ":12-18" or "#L12") after.</summary>
    private static readonly Regex Candidate = new(
        @"(?<![\p{L}\p{N}_/\\.:@-])(?:\.{0,2}[\p{L}\p{N}_@-][\p{L}\p{N}_.@-]*[\\/]|\.[\\/])*[\p{L}\p{N}_.@-]*\.[\p{L}\p{N}]{1,12}(?:(?::|#L)\d+(?:[-–]L?\d+)?)?(?![\p{L}\p{N}_])",
        RegexOptions.None, TimeSpan.FromSeconds(2));

    private static readonly Regex Parts = new(@"^(.*?)(?:(?::|#L)(\d{1,8})(?:[-–]L?\d+)?)?$", RegexOptions.Singleline);

    /// <summary>
    /// The file and line a name means, or null if there is no such file. A name without its folder is looked for
    /// among <paramref name="known"/> (the files that went with the message), if only one has it.
    /// </summary>
    public static FileLink? Resolve(string text, IReadOnlyList<string> known, Func<string, bool> exists)
    {
        var parts = Parts.Match(text);
        var path = parts.Groups[1].Value.Replace('\\', '/');
        path = path.StartsWith("./", StringComparison.Ordinal) ? path.Substring(2) : path;
        if (path.Length == 0)
        {
            return null;
        }
        var line = parts.Groups[2].Success ? Math.Max(1, int.Parse(parts.Groups[2].Value)) : 1;
        if (exists(path))
        {
            return new FileLink(path, line);
        }
        var same = known.Where(k => k.EndsWith("/" + path, StringComparison.OrdinalIgnoreCase) && exists(k)).ToList();
        return same.Count == 1 ? new FileLink(same[0], line) : null;
    }

    /// <summary>The names in a text that are files, as they are written in it.</summary>
    public static IReadOnlyList<string> Find(string text, IReadOnlyList<string> known, Func<string, bool> exists, int max = 60)
    {
        try
        {
            // Between backquotes, any name: also with spaces or parentheses.
            var quoted = Regex.Matches(text, "`([^`\n]{1,300})`").Cast<Match>().Select(m => m.Groups[1].Value);
            return Candidate.Matches(text).Cast<Match>().Select(m => m.Value).Concat(quoted).Distinct().Take(max * 3)
                .Where(name => Resolve(name, known, exists) is not null).Take(max).ToList();
        }
        catch (RegexMatchTimeoutException)
        {
            return [];
        }
    }
}
