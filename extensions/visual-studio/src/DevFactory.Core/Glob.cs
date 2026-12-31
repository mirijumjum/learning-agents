using System.Text.RegularExpressions;

namespace DevFactory.Core;

/// <summary>Tells the paths that are like <c>*.cs</c> or <c>src/**/*.{ts,tsx}</c>.</summary>
public static class Glob
{
    /// <summary>With more stars, comparing could take forever.</summary>
    private const int MaxStars = 6;

    /// <summary>Without a folder in the pattern, only the name counts. Null: it cannot be understood.</summary>
    public static Func<string, bool>? Matcher(string pattern)
    {
        var wanted = Regex.Replace(Regex.Replace(pattern.Trim().Replace('\\', '/'), @"^(\.?/)+", ""), @"\*{3,}", "**");
        if (wanted.Length is 0 or > 200 || Regex.Matches(wanted, @"\*+").Count > MaxStars)
        {
            return null;
        }
        var depth = 0;
        var source = Regex.Replace(wanted, @"\*\*/|\*\*|\*|\?|[{},]|[^\w/]", part =>
        {
            switch (part.Value)
            {
                case "**/": return "(?:.*/)?";
                case "**": return ".*";
                case "*": return "[^/]*";
                case "?": return "[^/]";
                case "{": depth++; return "(?:";
                case "}": depth--; return ")";
                case ",": return depth > 0 ? "|" : ",";
                default: return Regex.Escape(part.Value);
            }
        });
        try
        {
            var like = new Regex($"^{source}$", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
            return path => like.IsMatch(wanted.Contains("/") ? path : path.Substring(path.LastIndexOf('/') + 1));
        }
        catch (ArgumentException)
        {
            return null; // braces that do not match
        }
    }
}
