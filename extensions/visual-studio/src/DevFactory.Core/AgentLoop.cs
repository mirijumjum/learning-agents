using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace DevFactory.Core;

/// <summary>What stands for the first steps of a task when they no longer fit: they are kept, but the model gets this.</summary>
/// <param name="Covers">How many steps it covers.</param>
public sealed record WorkSummary(string Text, int Covers);

/// <param name="Send">One request to the model.</param>
/// <param name="Run">Does what it asks for, giving back at most so many characters.</param>
/// <param name="Verify">Tries what was done, if it is needed: the check that ran and its result, for the model to go on from.</param>
/// <param name="Review">Reviews what was done, once it works: what it found, for the model to fix, or null.</param>
/// <param name="Steps">The steps of an earlier time, to go on from them.</param>
/// <param name="OnStep">Told after each step, with all of them and what stands for the first ones.</param>
/// <param name="OnTokens">What each request used.</param>
/// <param name="Limit">Characters the steps may add up to. The oldest are summed up to stay below.</param>
/// <param name="Memory">What stood for the first steps, that earlier time.</param>
/// <param name="News">What the developer has said since the last time, if they have.</param>
/// <param name="Summarize">Sums up steps that no longer fit. Without it, or if it fails, they are cut down.</param>
/// <param name="Used">What the whole task has used, if others work for it too.</param>
public sealed record AgentWork(
    Func<ToolUse, Task<AskResponse>> Send, Func<ToolCall, int, Task<ToolResult>> Run, Func<Task<(ToolCall Call, string Text)?>> Verify,
    IReadOnlyList<string> Names, int Limit, int MaxRounds, int MaxTokens, Action<int> OnTokens,
    IReadOnlyList<ToolStep>? Steps = null, Func<IReadOnlyList<ToolStep>, WorkSummary?, Task>? OnStep = null,
    Func<Task<(ToolCall Call, string Text)?>>? Review = null, WorkSummary? Memory = null, Func<string?>? News = null,
    Func<IReadOnlyList<ToolStep>, Task<Summary>>? Summarize = null, Func<int>? Used = null);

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

    /// <summary>A server takes no more steps than these.</summary>
    private const int MaxSteps = 100;

    /// <summary>Of the limit, what the latest steps may take when the others are summed up.</summary>
    private const double Kept = 0.3;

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

    /// <summary>A step that the model did not ask for: something it has to know. Its instructions say what each name is.</summary>
    private static ToolStep Told(string id, string name, string text, string said = "") => new(said, [new ToolCall(id, name, [])], [new CallResult(id, text)]);

    /// <summary>The steps as the model gets them.</summary>
    public static List<ToolStep> Remembered(IReadOnlyList<ToolStep> steps, WorkSummary? memory) =>
        memory is null ? steps.ToList() : steps.Skip(memory.Covers).Prepend(Told("summary", "summary_of_your_work", memory.Text)).ToList();

    /// <summary>
    /// The same, with the oldest steps cut down if they do not fit: those stay cut in <paramref name="steps"/>. The
    /// summary stays whole: it is all that is left of the others.
    /// </summary>
    private static List<ToolStep> Fitted(List<ToolStep> steps, WorkSummary? memory, int limit)
    {
        var covers = memory?.Covers ?? 0;
        var latest = steps.Skip(covers).ToList();
        MakeRoom(latest, limit - (memory?.Text.Length ?? 0));
        for (var i = 0; i < latest.Count; i++)
        {
            steps[covers + i] = latest[i];
        }
        return Remembered(steps.Take(covers).Concat(latest.Skip(latest.Count - MaxSteps + 1)).ToList(), memory);
    }

    /// <summary>How many of the first steps to sum up so that the rest fits well. The latest one always stays.</summary>
    private static int TooMany(List<ToolStep> steps, WorkSummary? memory, int limit)
    {
        var seen = Remembered(steps, memory);
        if (seen.Count <= MaxSteps && seen.Sum(SizeOf) <= limit)
        {
            return 0;
        }
        var first = steps.Count - 1;
        var size = SizeOf(steps[first]);
        while (first > 0 && steps.Count - first < MaxSteps / 2 && size + SizeOf(steps[first - 1]) <= limit * Kept)
        {
            size += SizeOf(steps[--first]);
        }
        return first > (memory?.Covers ?? 0) ? first : 0;
    }

    public static async Task<AgentFinished> RunAsync(AgentWork work, CancellationToken ct)
    {
        var steps = (work.Steps ?? []).ToList();
        var (memory, summarize) = (work.Memory, work.Summarize);
        Task Stepped() => work.OnStep?.Invoke(steps.ToList(), memory) ?? Task.CompletedTask;
        var repeated = new Dictionary<string, int>();
        var tokens = 0;
        var messages = 0;
        void Spend(int more)
        {
            tokens += more;
            work.OnTokens(more);
        }
        // Adds what the developer has said, if they have. "answer" is what the model was saying.
        async Task<bool> ListenAsync(string answer = "")
        {
            if (work.News?.Invoke() is not { } said)
            {
                return false;
            }
            steps.Add(Told($"developer-{steps.Count}-{++messages}", "developer_says", said, answer));
            await Stepped();
            return true;
        }
        async Task<List<ToolStep>> FitAsync()
        {
            var covers = summarize is null ? 0 : TooMany(steps, memory, work.Limit);
            if (covers > 0)
            {
                try
                {
                    var (text, used) = await summarize!(Fitted(steps.Take(covers).ToList(), memory, work.Limit));
                    Spend(used);
                    memory = new WorkSummary(text, covers);
                }
                catch (Exception) when (!ct.IsCancellationRequested)
                {
                    summarize = null; // it can go on without
                }
            }
            return Fitted(steps, memory, work.Limit);
        }
        for (var round = 1; ; round++)
        {
            var stopped = (work.Used?.Invoke() ?? tokens) >= work.MaxTokens ? "tokens" : round > work.MaxRounds ? "rounds" : null;
            await ListenAsync();
            var reply = await work.Send(new ToolUse { Tools = work.Names, Steps = await FitAsync(), Last = stopped is not null });
            ct.ThrowIfCancellationRequested();
            Spend(reply.Tokens);
            if (stopped is not null)
            {
                return new AgentFinished(reply.Answer, tokens, stopped);
            }
            if (reply.Calls is not { Count: > 0 } calls)
            {
                if (await ListenAsync(reply.Answer))
                {
                    continue; // it was finishing, and there is something else
                }
                var wrong = await work.Verify() ?? (work.Review is null ? null : await work.Review());
                ct.ThrowIfCancellationRequested();
                if (wrong is not var (check, found))
                {
                    if (await ListenAsync(reply.Answer))
                    {
                        continue;
                    }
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
