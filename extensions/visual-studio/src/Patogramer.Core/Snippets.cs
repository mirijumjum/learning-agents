using System.Text.RegularExpressions;

namespace Patogramer.Core;

/// <summary>
/// Code of other files that may help to complete what is being written: the piece of each file that shares the most
/// names with the code around the caret.
/// </summary>
public static class Snippets
{
    private const int Lines = 40;
    private const int Step = 20;
    private const int Max = 4;
    private const int MaxChars = 1800;

    /// <summary>With fewer names in common, a file has nothing to do with this.</summary>
    private const int MinShared = 2;
    private static readonly Regex Name = new(@"[\p{L}_][\p{L}\p{N}_]{2,}");

    /// <summary>Words that every file has.</summary>
    private static readonly HashSet<string> Common = new(
        "abstract async await bool boolean break case catch char class const continue def default delete double else enum export extends false final finally float for foreach from func function get if implements import in int interface internal let long namespace new none null object override package private protected public readonly return self set static string struct super switch this throw throws true try type undefined using value var virtual void while with yield".Split(' '),
        StringComparer.OrdinalIgnoreCase);

    /// <summary>The most useful piece of each file, the best first.</summary>
    /// <param name="around">The code by the caret.</param>
    public static IReadOnlyList<Snippet> Best(string around, IEnumerable<SourceFile> files)
    {
        var wanted = NamesOf(around);
        return files.Select(file => BestOf(file, wanted)).Where(f => f.Score >= MinShared).OrderByDescending(f => f.Score).Take(Max).Select(f => f.Snippet).ToList();
    }

    private static (int Score, Snippet Snippet) BestOf(SourceFile file, HashSet<string> wanted)
    {
        var lines = Workspace.Normalize(file.Content).Split('\n');
        int score = 0, at = 0;
        for (var start = 0; start == 0 || start + Step < lines.Length; start += Step)
        {
            var shared = NamesOf(string.Join("\n", lines.Skip(start).Take(Lines))).Count(wanted.Contains);
            if (shared > score)
            {
                (score, at) = (shared, start);
            }
        }
        var text = string.Join("\n", lines.Skip(at).Take(Lines));
        return (score, new Snippet(file.Path, text.Substring(0, Math.Min(MaxChars, text.Length)).TrimEnd()));
    }

    private static HashSet<string> NamesOf(string text) => new(Name.Matches(text).Cast<Match>().Select(m => m.Value).Where(name => !Common.Contains(name)));
}
