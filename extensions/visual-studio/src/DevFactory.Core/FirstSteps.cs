namespace DevFactory.Core;

/// <summary>What is known of the first steps; kept for every solution.</summary>
/// <param name="Over">Done, skipped, or somebody who already knew it.</param>
public sealed record FirstStepsRecord(bool Asked = false, bool Kept = false, bool Over = false);

/// <summary>The first three steps with Patogramer: they show until they are done or the developer skips them.</summary>
public sealed class FirstSteps
{
    private const string Key = "firstSteps";
    private readonly Memory memory;

    /// <param name="experienced">There were conversations before this existed.</param>
    public FirstSteps(Memory memory, bool experienced)
    {
        this.memory = memory;
        if (memory.Get<FirstStepsRecord>(Key) is null)
        {
            memory.Set(Key, new FirstStepsRecord(Over: experienced));
        }
    }

    public void Mark(Func<FirstStepsRecord, FirstStepsRecord> change)
    {
        var before = memory.Get<FirstStepsRecord>(Key) ?? new();
        var now = change(before);
        if (!before.Over && now != before)
        {
            memory.Set(Key, now with { Over = now.Over || (now.Asked && now.Kept) });
        }
    }

    /// <summary>What is done, for the panel; null if there is nothing to show.</summary>
    public object? View(bool connected) =>
        memory.Get<FirstStepsRecord>(Key) is { Over: false } steps ? new { connected, asked = steps.Asked, kept = steps.Kept } : null;
}
