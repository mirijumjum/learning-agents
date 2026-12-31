namespace Patogramer.Core;

/// <summary>
/// How long the suggestions while typing wait after the server fails: little the first time (a request that got lost
/// says nothing), longer each time it fails again.
/// </summary>
public static class Rest
{
    /// <summary>The developer notices that nothing is suggested.</summary>
    public static readonly TimeSpan WorthTelling = TimeSpan.FromMinutes(1);
    private static readonly TimeSpan Long = TimeSpan.FromMinutes(5);
    private static readonly TimeSpan[] Steps = [TimeSpan.FromSeconds(10), TimeSpan.FromSeconds(30), TimeSpan.FromMinutes(2)];

    /// <param name="failures">How many times in a row it has failed, with this one.</param>
    /// <param name="status">Of the answer, if there was one. When the month's tokens are used up or the account may not, trying again soon changes nothing.</param>
    public static TimeSpan After(int failures, int? status = null) => status is 401 or 403 or 429 || failures > Steps.Length ? Long : Steps[failures - 1];
}
