using System.Text.RegularExpressions;

namespace DevFactory.Core;

/// <summary>
/// A proposal while the model writes it (the format is that of server/src/devfactory/instructions/assist_propose.md):
/// what it is going to do and the code it is writing, for the developer to see that it goes on.
/// </summary>
public static class ProposalText
{
    private const int LastLines = 12;
    private static readonly Regex Block = new(@"^=== (FILE|EDIT|DELETE): *(.+?) *===[ \t]*$");
    private static readonly Regex Part = new(@"^=== (OLD|NEW) ===[ \t]*$");
    private static readonly Regex End = new(@"^=== END (FILE|EDIT) ===[ \t]*$");

    /// <summary>What is shown, as Markdown: the summary, the files so far and the end of what is being written in the last one.</summary>
    public static string SoFar(string written)
    {
        var lines = Workspace.Normalize(written).Split('\n').ToList();
        if (lines[lines.Count - 1].StartsWith("=", StringComparison.Ordinal))
        {
            lines.RemoveAt(lines.Count - 1); // a mark that is not whole yet
        }
        var (summary, files) = (new List<string>(), new List<string>());
        List<string>? code = null;
        var quoting = false;
        foreach (var line in lines)
        {
            if (Block.Match(line) is { Success: true } block)
            {
                files.Add($"- `{block.Groups[2].Value}`");
                code = block.Groups[1].Value == "DELETE" ? null : [];
                quoting = block.Groups[1].Value == "EDIT";
            }
            else if (Part.IsMatch(line))
            {
                quoting = line.Contains("OLD");
            }
            else if (End.IsMatch(line))
            {
                code = null;
            }
            else if (files.Count == 0)
            {
                summary.Add(line);
            }
            else if (code is not null && !quoting) // the lines that go are not shown
            {
                code.Add(Regex.Replace(line, @"^(\s*)```", "$1\u200b```"));
            }
        }
        string[] parts =
        [
            Regex.Replace(string.Join("\n", summary), @"^\s*SUMMARY:\s*", "", RegexOptions.IgnoreCase).Trim(),
            string.Join("\n", files),
            code?.Any(l => l.Trim().Length > 0) == true ? string.Join("\n", code.Skip(code.Count - LastLines).Prepend("```").Append("```")) : "",
        ];
        return string.Join("\n\n", parts.Where(p => p.Length > 0));
    }
}
