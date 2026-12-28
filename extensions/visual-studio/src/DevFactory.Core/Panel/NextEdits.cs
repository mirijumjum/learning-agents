namespace DevFactory.Core;

/// <summary>Lines of a file (from 0) that should change too. Without <paramref name="New"/>, they go.</summary>
public sealed record NextPlace(string Path, int Line, IReadOnlyList<string> Old, IReadOnlyList<string> New);

/// <summary>
/// The next edit: after the developer changes something, the place of the same file that should change too. The editor
/// shows it there and accepts it (Editor/NextEditView.cs).
/// </summary>
public sealed class NextEdits(Controller host)
{
    private const int MaxText = 40_000;
    private const int WindowLines = 300;

    /// <summary>What the developer said no to, and the last question: neither is repeated.</summary>
    private readonly HashSet<string> unwanted = [];
    private string lastAsked = "";

    /// <summary>It is worth asking when the developer stops typing in this file.</summary>
    public bool Ready(string path) => host.Settings.NextEdits && host.Typing.ClientFor(path, "next_edit") is not null && host.Previews.HunksOf(path).Count == 0;

    /// <param name="caret">Its line, from 0.</param>
    public async Task<NextPlace?> AskAsync(string path, string text, int caret, CancellationToken ct)
    {
        if (!Ready(path) || text.Length > Workspace.MaxFileBytes)
        {
            return null;
        }
        var name = host.Typing.NameOf(path);
        var edits = host.Typing.EditsAt(path, caret);
        // Only what replaces something in this file asks for more edits: new code seldom does.
        if (edits.Count == 0 || edits[edits.Count - 1] is not { } last || last.Path != name || last.Before.Trim().Length == 0 || last.After.Trim().Length == 0)
        {
            return null;
        }
        var (first, window) = Window(Workspace.Normalize(text), caret);
        var question = string.Join("\n", edits.SelectMany(e => new[] { e.Path, e.Before, e.After }).Append(window));
        if (question == lastAsked)
        {
            return null;
        }
        lastAsked = question;
        try
        {
            var found = await host.Connection.Client!.NextEditAsync(new NextEditRequest(name, window, caret - first, edits), ct);
            host.Typing.Spent(found.Tokens);
            if (ct.IsCancellationRequested || found.Old is not { Count: > 0 } old)
            {
                return null;
            }
            var place = new NextPlace(path, first + found.Line, old, found.New ?? []);
            if (unwanted.Contains(KeyOf(place)))
            {
                return null;
            }
            host.Typing.Log.Count(new SuggestionCounts(NextShown: 1));
            return place;
        }
        catch (Exception ex)
        {
            if (!ct.IsCancellationRequested)
            {
                host.Typing.Failed(ex);
            }
            return null;
        }
    }

    public void Accepted() => host.Typing.Log.Count(new SuggestionCounts(NextAccepted: 1));

    /// <summary>The developer does not want it: it is not shown again.</summary>
    public void Dismiss(NextPlace place) => unwanted.Add(KeyOf(place));

    private static string KeyOf(NextPlace place) => $"{place.Path}\n{string.Join("\n", place.Old)}\0{string.Join("\n", place.New)}";

    /// <summary>The file, or the lines around the caret if it is long.</summary>
    private static (int First, string Text) Window(string all, int caret)
    {
        if (all.Length <= MaxText)
        {
            return (0, all);
        }
        var lines = all.Split('\n');
        for (var around = WindowLines; around > 0; around /= 2)
        {
            var first = Math.Max(0, caret - around);
            var text = string.Join("\n", lines.Skip(first).Take(caret + around - first));
            if (text.Length <= MaxText)
            {
                return (first, text);
            }
        }
        return (caret, lines[caret].Substring(0, Math.Min(MaxText, lines[caret].Length)));
    }
}
