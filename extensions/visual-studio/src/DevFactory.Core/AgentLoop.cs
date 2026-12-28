using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace DevFactory.Core;

/// <param name="Send">One request to the model.</param>
/// <param name="Run">Does what it asks for, giving back at most so many characters.</param>
/// <param name="Verify">Tries what was done, if it is needed: the check that ran and its result, for the model to go on from.</param>
/// <param name="Review">Reviews what was done, once it works: what it found, for the model to fix, or null.</param>
/// <param name="Steps">The steps of an earlier time, to go on from them.</param>
/// <param name="OnStep">Told after each step, with all of them.</param>
/// <param name="OnTokens">What each request used.</param>
/// <param name="Limit">Characters the steps may add up to. The oldest are cut down to stay below.</param>
public sealed record AgentWork(
    Func<ToolUse, Task<AskResponse>> Send, Func<ToolCall, int, Task<ToolResult>> Run, Func<Task<(ToolCall Call, string Text)?>> Verify,
    IReadOnlyList<string> Names, int Limit, int MaxRounds, int MaxTokens, Action<int> OnTokens,
    IReadOnlyList<ToolStep>? Steps = null, Func<IReadOnlyList<ToolStep>, Task>? OnStep = null,
    Func<Task<(ToolCall Call, string Text)?>>? Review = null);

/// <param name="Stopped">It had to stop before it said it had finished: "rounds" or "tokens".</param>
public sealed record AgentFinished(string Text, int Tokens, string? Stopped = null);

/// <summary>
/// The agent's work: the model asks for something, it is done, it sees the result, and so on until it says it has
/// finished; then the project is checked, and if that fails it goes on. The server keeps nothing between requests.
/// </summary>
public static class AgentLoop
{
    private const string LeftOut = "(left out to save space: ask for it again if you need it)";

    /// <summary>Arguments longer than this (the content of a file) are left out of old steps too.</summary>
    private const int LongArgument = 400;
    private const int MinRoom = 1500;
    private const int SameAgain = 3;

    private static int SizeOf(ToolStep step) =>
        step.Text.Length + step.Results.Sum(r => r.Text.Length) + step.Calls.Sum(c => c.Arguments.ToString(Formatting.None).Length);

    /// <summary>
    /// Cuts down the oldest steps when they no longer fit, well below the limit, so it is seldom: every change makes
    /// a model server read the whole conversation again. The latest step always stays.
    /// </summary>
    public static void MakeRoom(List<ToolStep> steps, int limit)
    {
        var total = steps.Sum(SizeOf);
        if (total <= limit)
        {
            return;
        }
        for (var i = 0; i < steps.Count - 1 && total > limit * 0.6; i++)
        {
            var step = steps[i];
            steps[i] = step with
            {
                Results = step.Results.Select(r => r.Text.Length > LeftOut.Length ? r with { Text = LeftOut } : r).ToList(),
                Calls = step.Calls.Select(c => c with { Arguments = Shorten(c.Arguments) }).ToList(),
            };
            total += SizeOf(steps[i]) - SizeOf(step);
        }
    }

    private static JObject Shorten(JObject arguments) => new(arguments.Properties().Select(p =>
        p.Value is { Type: JTokenType.String } value && ((string)value!).Length > LongArgument ? new JProperty(p.Name, LeftOut) : p));

    public static async Task<AgentFinished> RunAsync(AgentWork work, CancellationToken ct)
    {
        var steps = (work.Steps ?? []).ToList();
        Task Stepped() => work.OnStep?.Invoke(steps.ToList()) ?? Task.CompletedTask;
        var repeated = new Dictionary<string, int>();
        var tokens = 0;
        for (var round = 1; ; round++)
        {
            var stopped = tokens >= work.MaxTokens ? "tokens" : round > work.MaxRounds ? "rounds" : null;
            MakeRoom(steps, work.Limit);
            var reply = await work.Send(new ToolUse { Tools = work.Names, Steps = steps.ToList(), Last = stopped is not null });
            ct.ThrowIfCancellationRequested();
            tokens += reply.Tokens;
            work.OnTokens(reply.Tokens);
            if (stopped is not null)
            {
                return new AgentFinished(reply.Answer, tokens, stopped);
            }
            if (reply.Calls is not { Count: > 0 } calls)
            {
                var wrong = await work.Verify() ?? (work.Review is null ? null : await work.Review());
                ct.ThrowIfCancellationRequested();
                if (wrong is not var (check, found))
                {
                    return new AgentFinished(reply.Answer, tokens);
                }
                steps.Add(new ToolStep(reply.Answer, [check], [new CallResult(check.Id, found)]));
                await Stepped();
                continue;
            }
            var room = Math.Max(MinRoom, (int)(work.Limit * 0.4 / calls.Count));
            var results = new List<CallResult>();
            foreach (var call in calls) // one at a time: a change comes before the check that follows it
            {
                var (text, _) = await work.Run(call, room);
                ct.ThrowIfCancellationRequested();
                var key = $"{call.Name}\n{call.Arguments.ToString(Formatting.None)}\n{text}";
                var times = repeated[key] = repeated.TryGetValue(key, out var before) ? before + 1 : 1;
                results.Add(new CallResult(call.Id, times < SameAgain
                    ? text
                    : $"{text}\n(You have done exactly this {times} times with the same result: try something else, or finish and explain.)"));
            }
            steps.Add(new ToolStep(reply.Answer, calls, results));
            await Stepped();
        }
    }
}
