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

    /// <summary>After an error, it does not insist for a while.</summary>
    private static readonly TimeSpan Rest = TimeSpan.FromMinutes(5);

    /// <summary>The latest answers, the newest at the end: going back and forth asks nothing again.</summary>
    private readonly List<(string Path, string Before, string After, string Text)> known = [];
    private DateTime restUntil;

    /// <summary>The developer has stopped typing.</summary>
    public TimeSpan Pause { get; set; } = TimeSpan.FromMilliseconds(300);

    public bool Available => host.Connection.Info?.Can("complete") == true;

    public bool On => host.Settings.Completions && Available && host.Connection.Client is not null && host.Connection.Who is not null;

    /// <summary>What goes at a place of a file; empty if there is nothing to suggest.</summary>
    /// <param name="asked">The developer asked for it, instead of just typing.</param>
    public async Task<string> SuggestAsync(string path, string text, int position, bool asked, CancellationToken ct)
    {
        if (!On || (!asked && DateTime.UtcNow < restUntil) || text.Length > Workspace.MaxFileBytes)
        {
            return "";
        }
        var name = Workspace.ToRelative(host.Context.RootFor(path), path);
        var lineEnd = text.IndexOfAny(['\r', '\n'], position);
        var rest = text.Substring(position, (lineEnd < 0 ? text.Length : lineEnd) - position);
        // In the middle of a word or of a line with more code there is little to add.
        if (Workspace.MayHoldSecrets(name) || (!asked && System.Text.RegularExpressions.Regex.IsMatch(rest, @"^\w|\w.*\w")))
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
            var answer = await host.Connection.Client!.CompleteAsync(new CompleteRequest(name, before, after), ct);
            host.Connection.Spent(answer.Tokens);
            known.Add((name, before, after, answer.Text));
            known.RemoveRange(0, Math.Max(0, known.Count - Remembered));
            return answer.Text;
        }
        catch (Exception ex) when (!ct.IsCancellationRequested)
        {
            restUntil = DateTime.UtcNow + Rest;
            host.Ide.Announce(T("Patogramer could not suggest code: {0}", ex.Message));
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
        if (last.Path != path || last.After != after || !before.StartsWith(last.Before, StringComparison.Ordinal))
        {
            return null;
        }
        var typed = before.Substring(last.Before.Length);
        return typed.Length > 0 && last.Text.Length > typed.Length && last.Text.StartsWith(typed, StringComparison.Ordinal) ? last.Text.Substring(typed.Length) : null;
    }
}
