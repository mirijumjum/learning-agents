using System.Text.RegularExpressions;

namespace Patogramer.Core;

/// <summary>What is half way in the repository, for the start screen: how many files have no commit yet and how many have conflicts.</summary>
public sealed record Moment(int Changes, int Conflicts)
{
    private static readonly TimeSpan Most = TimeSpan.FromSeconds(5);
    private static readonly Regex Renamed = new("^(R|C|.R|.C)");

    /// <summary>How many files "git status --porcelain -z" tells of. A renamed file comes with its old name after it.</summary>
    public static int Count(string status)
    {
        var parts = status.Split(['\0'], StringSplitOptions.RemoveEmptyEntries);
        var count = 0;
        for (var i = 0; i < parts.Length; i++)
        {
            count++;
            if (Renamed.IsMatch(parts[i]))
            {
                i++;
            }
        }
        return count;
    }

    /// <summary>Null if there is nothing, without Git, or if it takes too long to say.</summary>
    public static async Task<Moment?> OfAsync(string root, CancellationToken ct = default)
    {
        using var stop = CancellationTokenSource.CreateLinkedTokenSource(ct);
        stop.CancelAfter(Most);
        try
        {
            var changes = Count(await Git.RunAsync(root, stop.Token, "status", "--porcelain", "-z", "--untracked-files=all", "--", ".", $":(exclude){Workspace.GuideFolder}"));
            return changes == 0 ? null : new Moment(changes, (await Patogramer.Core.Conflicts.FilesAsync(root, stop.Token)).Count);
        }
        catch (Exception)
        {
            return null;
        }
    }
}
