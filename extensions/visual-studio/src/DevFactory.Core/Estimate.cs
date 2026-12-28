namespace DevFactory.Core;

/// <summary>What a task of the agent took.</summary>
public sealed record DoneTask(string Level, int Tokens, double Seconds);

/// <summary>What a task of the agent usually takes, from those already done in this project with the same level.</summary>
/// <param name="Tasks">How many it comes from.</param>
public sealed record Estimate(int Tasks, (int From, int To) Tokens, (double From, double To) Seconds)
{
    private const int Kept = 60;
    private const int Latest = 20;

    /// <summary>Fewer say nothing.</summary>
    private const int MinTasks = 3;

    public static List<DoneTask> Add(IReadOnlyList<DoneTask> done, DoneTask task) => done.Skip(done.Count + 1 - Kept).Append(task).ToList();

    /// <summary>What the middle half of the latest tasks took: one that was very long or very short does not count.</summary>
    public static Estimate? From(IReadOnlyList<DoneTask> done, string level)
    {
        var alike = done.Where(t => t.Level == level).ToList();
        alike = alike.Skip(alike.Count - Latest).ToList();
        return alike.Count < MinTasks ? null : new Estimate(alike.Count, Middle(alike.Select(t => t.Tokens)), Middle(alike.Select(t => t.Seconds)));
    }

    private static (T From, T To) Middle<T>(IEnumerable<T> values)
    {
        var sorted = values.OrderBy(v => v).ToList();
        return (sorted[(int)Math.Floor((sorted.Count - 1) * 0.25)], sorted[(int)Math.Ceiling((sorted.Count - 1) * 0.75)]);
    }
}
