namespace DevFactory.Core;

/// <summary>
/// The code suggested at the cursor while the developer types. Off unless they switch it on: it asks the model very
/// often. The editor draws it (Editor/GreyText.cs).
/// </summary>
public sealed class Completions(Controller host)
{
    private const int BeforeChars = 6000;
    private const int AfterChars = 2000;
    private const int Remembered = 50;

    /// <summary>Only the last part of a file is compared. With this much in common, it is the same place.</summary>
    private const int Enough = 1000;

    /// <summary>The latest answers, the newest at the end: going back and forth asks nothing again.</summary>
    private readonly List<(string Path, string Before, string After, string Text)> known = [];

    /// <summary>The developer has stopped typing.</summary>
    public TimeSpan Pause { get; set; } = TimeSpan.FromMilliseconds(300);

    /// <summary>The code in grey is now in the file.</summary>
    public void Accepted() => host.Typing.Log.Count(new SuggestionCounts(Accepted: 1));

    /// <summary>What goes at a place of a file; empty if there is nothing to suggest.</summary>
    /// <param name="asked">The developer asked for it, instead of just typing.</param>
    public async Task<string> SuggestAsync(string path, string text, int position, bool asked, CancellationToken ct)
    {
        if (host.Typing.ClientFor(path, "complete", asked) is not { } client || text.Length > Workspace.MaxFileBytes)
        {
            return "";
        }
        var name = host.Typing.NameOf(path);
        var lineEnd = text.IndexOfAny(['\r', '\n'], position);
        var rest = text.Substring(position, (lineEnd < 0 ? text.Length : lineEnd) - position);
        // In the middle of a word or of a line with more code there is little to add.
        if (!asked && System.Text.RegularExpressions.Regex.IsMatch(rest, @"^\w|\w.*\w"))
        {
            return "";
        }
        var start = Math.Max(0, position - BeforeChars);
        var before = Workspace.Normalize(text.Substring(start, position - start));
        var after = Workspace.Normalize(text.Substring(position, Math.Min(AfterChars, text.Length - position)));
        if (before.Trim().Length == 0)
        {
            return "";
        }
        if (Known(name, before, after) is { } found)
        {
            return found;
        }
        if (!asked)
        {
            await Task.Delay(Pause, ct);
        }
        ct.ThrowIfCancellationRequested();
        try
        {
            var (context, edits) = host.Typing.ContextAt(path, text, position);
            var answer = await client.CompleteAsync(new CompleteRequest(name, before, after, context, edits), ct);
            host.Typing.Spent(answer.Tokens);
            if (answer.Text.Length > 0)
            {
                host.Typing.Log.Count(new SuggestionCounts(Shown: 1));
            }
            known.Add((name, before, after, answer.Text));
            known.RemoveRange(0, Math.Max(0, known.Count - Remembered));
            return answer.Text;
        }
        catch (Exception ex) when (!ct.IsCancellationRequested)
        {
            host.Typing.Failed(ex);
            return "";
        }
    }

    /// <summary>An answer for this very place, or what is left of the last one if what was typed since is its beginning.</summary>
    private string? Known(string path, string before, string after)
    {
        for (var i = known.Count - 1; i >= 0; i--)
        {
            var one = known[i];
            if (one.Path == path && one.After == after && one.Before == before)
            {
                return one.Text;
            }
        }
        if (known.Count == 0)
        {
            return null;
        }
        var last = known[known.Count - 1];
        return last.Path == path && last.After == after ? LeftOf(last.Before, last.Text, before) : null;
    }

    /// <summary>
    /// What is left of a suggestion if what was typed since is its beginning. The code before the caret is only the end
    /// of what there is, so in a long file its beginning moves as the developer types.
    /// </summary>
    /// <param name="before">The code before the caret when it was made; <paramref name="now"/>, as it is now.</param>
    public static string? LeftOf(string before, string text, string now)
    {
        for (var typed = 1; typed < Math.Min(text.Length, now.Length + 1); typed++)
        {
            var same = now.Length - typed;
            if (string.CompareOrdinal(now, same, text, 0, typed) == 0
                && (same == before.Length || (same >= Enough && same < before.Length)) && string.CompareOrdinal(now, 0, before, before.Length - same, same) == 0)
            {
                return text.Substring(typed);
            }
        }
        return null;
    }
}
