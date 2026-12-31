using System.Text.RegularExpressions;

namespace DevFactory.Core;

/// <summary>Something a file has inside. The lines count from 1, both included.</summary>
public sealed record OutlineItem(string Kind, string Name, int Start, int? End, int Depth);

/// <summary>What a file has inside, with its lines: enough to choose which ones to read.</summary>
public static class Outline
{
    private const int MaxItems = 400;
    private const string Words =
        "(?:(?:export|default|public|private|protected|internal|static|sealed|abstract|partial|readonly|async|final|open|override|virtual|declare|pub|unsafe|extern|data|inline|suspend) )*";

    /// <summary>A name after a word that says what it is: most languages have them.</summary>
    private static readonly Regex Named = new(
        $@"^(\s*){Words}(class|interface|struct|enum|record|trait|object|namespace|module|def|function|func|fun|fn|sub)\s+(?:\([^)]*\)\s*)?([A-Za-z_$][\w$.]*)", RegexOptions.IgnoreCase);
    private static readonly Regex Heading = new(@"^(#{1,6})\s+(\S.*)$");

    /// <summary>For the files that Visual Studio does not know. It only sees where each thing starts, and not everything.</summary>
    public static IReadOnlyList<OutlineItem> Of(string text, bool markdown = false)
    {
        var items = new List<OutlineItem>();
        var fenced = false;
        var lines = Workspace.Normalize(text).Split('\n');
        for (var i = 0; i < lines.Length; i++)
        {
            var line = lines[i];
            if (markdown)
            {
                fenced ^= Regex.IsMatch(line, @"^\s*(```|~~~)");
                if (!fenced && Heading.Match(line) is { Success: true } heading)
                {
                    items.Add(new OutlineItem("heading", heading.Groups[2].Value.Trim(), i + 1, null, heading.Groups[1].Length - 1));
                }
            }
            else if (Named.Match(line.Length > 300 ? line.Substring(0, 300) : line) is { Success: true } found)
            {
                items.Add(new OutlineItem(
                    found.Groups[2].Value.ToLowerInvariant(), found.Groups[3].Value, i + 1, null, Math.Min(6, found.Groups[1].Value.Replace("\t", "    ").Length / 4)));
            }
        }
        return items;
    }

    public static string Describe(string path, int lines, IReadOnlyList<OutlineItem> items)
    {
        if (items.Count == 0)
        {
            return $"{path} has {lines} lines, and no names were found in it. Read the lines you need.";
        }
        var shown = items.Take(MaxItems).Select(i => $"{new string(' ', i.Depth * 2)}{(i.End is { } end && end != i.Start ? $"{i.Start}-{end}" : i.Start)}: {i.Kind} {i.Name}");
        var more = items.Count > MaxItems ? $"\n(and {items.Count - MaxItems} more)" : "";
        return $"{path}, {lines} lines:\n{string.Join("\n", shown)}{more}";
    }
}
