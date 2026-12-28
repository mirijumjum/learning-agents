namespace DevFactory.Core;

/// <summary>How many suggestions while typing there were.</summary>
/// <param name="Shown">Of the code in grey; <paramref name="NextShown"/>, of the next edits.</param>
public sealed record SuggestionCounts(int Shown = 0, int Accepted = 0, int NextShown = 0, int NextAccepted = 0, long Tokens = 0)
{
    public static SuggestionCounts operator +(SuggestionCounts a, SuggestionCounts b) =>
        new(a.Shown + b.Shown, a.Accepted + b.Accepted, a.NextShown + b.NextShown, a.NextAccepted + b.NextAccepted, a.Tokens + b.Tokens);
}

/// <summary>The suggestions while typing: whether they are paused, and how many are accepted. Only numbers, on this computer.</summary>
public sealed class SuggestionLog(Memory memory)
{
    private const string Key = "suggestionCounts";
    private const int KeptDays = 30;
    private const int Days = 7;
    private static readonly TimeSpan PauseTime = TimeSpan.FromHours(1);
    private DateTime pausedUntil;

    public void Count(SuggestionCounts more, DateTime? at = null)
    {
        var today = (at ?? DateTime.Now).Date;
        var days = All().Where(d => string.CompareOrdinal(d.Key, DayOf(today.AddDays(-KeptDays))) >= 0).ToDictionary(d => d.Key, d => d.Value);
        days[DayOf(today)] = days.TryGetValue(DayOf(today), out var now) ? now + more : more;
        memory.Set(Key, days);
    }

    /// <summary>The last seven days, today included.</summary>
    public SuggestionCounts Week(DateTime? at = null)
    {
        var first = DayOf((at ?? DateTime.Now).Date.AddDays(1 - Days));
        return All().Where(d => string.CompareOrdinal(d.Key, first) >= 0).Aggregate(new SuggestionCounts(), (total, day) => total + day.Value);
    }

    public void Pause(bool on, DateTime? at = null) => pausedUntil = on ? (at ?? DateTime.UtcNow) + PauseTime : default;

    /// <summary>When they come back (UTC), if they are paused.</summary>
    public DateTime? Paused(DateTime? at = null) => pausedUntil > (at ?? DateTime.UtcNow) ? pausedUntil : null;

    private Dictionary<string, SuggestionCounts> All() => memory.Get<Dictionary<string, SuggestionCounts>>(Key) ?? [];

    private static string DayOf(DateTime day) => day.ToString("yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture);
}
