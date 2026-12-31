using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace Patogramer.Core;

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

    /// <summary>Only the latest screenshot is of use, and each one is large.</summary>
    private static void WithoutImages(List<ToolStep> steps, List<CallResult> results)
    {
        for (var i = 0; i < steps.Count; i++)
        {
            steps[i] = steps[i].Results.Any(r => r.Image is not null) ? steps[i] with { Results = steps[i].Results.Select(r => r with { Image = null }).ToList() } : steps[i];
        }
        for (var i = 0; i < results.Count; i++)
        {
            results[i] = results[i] with { Image = null };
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

    public static Task<AgentFinished> RunAsync(AgentWork work, CancellationToken ct) => new Run(work, ct).DoAsync();

    private sealed class Run(AgentWork work, CancellationToken ct)
    {
        private readonly List<ToolStep> steps = (work.Steps ?? []).ToList();

        /// <summary>How many times each call has had the same result.</summary>
        private readonly Dictionary<string, int> repeated = [];

        private WorkSummary? memory = work.Memory;
        private bool canSummarize = work.Summarize is not null;
        private int tokens;
        private int messages;

        public async Task<AgentFinished> DoAsync()
        {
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
                if (reply.Calls is { Count: > 0 } calls)
                {
                    await AddAsync(new ToolStep(reply.Answer, calls, await CallAsync(calls)));
                }
                else if (await IsFinishedAsync(reply.Answer))
                {
                    return new AgentFinished(reply.Answer, tokens);
                }
            }
        }

        private void Spend(int more)
        {
            tokens += more;
            work.OnTokens(more);
        }

        private Task AddAsync(ToolStep step)
        {
            steps.Add(step);
            return work.OnStep?.Invoke(steps.ToList(), memory) ?? Task.CompletedTask;
        }

        /// <summary>Adds what the developer has said, if they have.</summary>
        /// <param name="answer">What the model was saying.</param>
        private async Task<bool> ListenAsync(string answer = "")
        {
            if (work.News?.Invoke() is not { } said)
            {
                return false;
            }
            await AddAsync(Told($"developer-{steps.Count}-{++messages}", "developer_says", said, answer));
            return true;
        }

        /// <summary>The steps for the next request: the first ones are summed up if there is no room for all.</summary>
        private async Task<List<ToolStep>> FitAsync()
        {
            var covers = canSummarize ? TooMany(steps, memory, work.Limit) : 0;
            if (covers > 0)
            {
                try
                {
                    var (text, used) = await work.Summarize!(Fitted(steps.Take(covers).ToList(), memory, work.Limit));
                    Spend(used);
                    memory = new WorkSummary(text, covers);
                }
                catch (Exception) when (!ct.IsCancellationRequested)
                {
                    canSummarize = false; // it can go on without
                }
            }
            return Fitted(steps, memory, work.Limit);
        }

        /// <summary>The model says it has finished: it has, unless the developer said something else or what it did does not work.</summary>
        private async Task<bool> IsFinishedAsync(string answer)
        {
            if (await ListenAsync(answer))
            {
                return false;
            }
            var wrong = await work.Verify() ?? (work.Review is null ? null : await work.Review());
            ct.ThrowIfCancellationRequested();
            if (wrong is not var (check, found))
            {
                return !await ListenAsync(answer);
            }
            await AddAsync(new ToolStep(answer, [check], [new CallResult(check.Id, found)]));
            return false;
        }

        /// <summary>One at a time: a change comes before the check that follows it.</summary>
        private async Task<List<CallResult>> CallAsync(IReadOnlyList<ToolCall> calls)
        {
            var room = Math.Max(MinRoom, (int)(work.Limit * 0.4 / calls.Count));
            var results = new List<CallResult>();
            foreach (var call in calls)
            {
                var (text, _, image) = await work.Run(call, room);
                ct.ThrowIfCancellationRequested();
                if (image is not null)
                {
                    WithoutImages(steps, results);
                }
                results.Add(new CallResult(call.Id, WithWarning(call, text), image));
            }
            return results;
        }

        private string WithWarning(ToolCall call, string text)
        {
            var key = $"{call.Name}\n{call.Arguments.ToString(Formatting.None)}\n{text}";
            var times = repeated[key] = repeated.TryGetValue(key, out var before) ? before + 1 : 1;
            return times < SameAgain ? text : $"{text}\n(You have done exactly this {times} times with the same result: try something else, or finish and explain.)";
        }
    }
}
