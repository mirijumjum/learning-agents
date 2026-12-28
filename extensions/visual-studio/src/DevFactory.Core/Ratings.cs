namespace DevFactory.Core;

/// <summary>What the developer thinks of the answers. The server only counts it by kind of work: never what was asked, nor by whom.</summary>
public static class Ratings
{
    /// <summary>The modes of a message that are a kind of work by themselves (RATED in server/src/devfactory/usage.py).</summary>
    private static readonly string[] Modes = ["ask", "agent", "review", "commit", "pr", "edit", "tests", "fix", "refactor", "document"];

    /// <summary>The kind of work of an answer, or null if it is not something to rate.</summary>
    public static string? KindOf(IReadOnlyList<Entry> entries, string id)
    {
        var before = entries.TakeWhile(e => e.Id != id).ToList();
        var usual = before.Count == entries.Count || entries[before.Count].IsUser ? null : entries[before.Count].Kind switch
        {
            "answer" => "ask",
            "proposal" => "edit",
            "agent" => "agent",
            "review" => "review",
            _ => null,
        };
        var asked = before.LastOrDefault(e => e.IsUser)?.Mode;
        return usual is not null && Modes.Contains(asked) ? asked : usual;
    }
}
