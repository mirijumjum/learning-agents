using Newtonsoft.Json;

namespace Patogramer.Core;

/// <param name="Limit">Characters all the results of a message may add up to.</param>
/// <param name="OnCall">Told of every call before it runs.</param>
public sealed record ToolSet(
    IReadOnlyList<string> Names, int Limit, Func<ToolCall, int, CancellationToken, Task<ToolResult>> RunAsync, Action<ToolCall> OnCall);

/// <param name="Opened">The files the model read whole.</param>
public sealed record ToolOutcome<TReply>(TReply Reply, int Tokens, IReadOnlyList<SourceFile> Opened);

/// <summary>
/// The conversation with a model that uses tools: it asks for some, they are run here, it is sent what they found,
/// and so on until it answers. The server keeps nothing, so every request carries all the steps so far.
/// </summary>
public static class ToolLoop
{
    /// <summary>Requests to the model for one message; in the last one it has to answer with what it knows.</summary>
    public const int MaxRounds = 15;

    /// <summary>The files a request may carry (the server's limit).</summary>
    private const int MaxOpened = 60;

    /// <summary>With less room than this for results, it is not worth looking any further.</summary>
    private const int MinRoom = 1500;

    /// <summary>Sends a request as many times as the model needs. Without tools, once.</summary>
    public static async Task<ToolOutcome<TReply>> AskAsync<TReply>(Func<ToolUse, Task<TReply>> send, ToolSet? tools, CancellationToken ct) where TReply : IToolReply
    {
        if (tools is null)
        {
            var only = await send(new ToolUse());
            return new ToolOutcome<TReply>(only, only.Tokens, []);
        }
        var steps = new List<ToolStep>();
        var opened = new Dictionary<string, SourceFile>(StringComparer.Ordinal);
        var asked = new HashSet<string>();
        int tokens = 0, room = tools.Limit;
        for (var round = 1; ; round++)
        {
            var last = round >= MaxRounds || room < MinRoom;
            var reply = await send(new ToolUse { Tools = tools.Names, Steps = steps.ToList(), Last = last, Opened = opened.Values.ToList() });
            ct.ThrowIfCancellationRequested();
            tokens += reply.Tokens;
            if (reply.Calls is not { Count: > 0 } calls || last)
            {
                return new ToolOutcome<TReply>(reply, tokens, opened.Values.ToList());
            }
            var share = room / calls.Count;
            var results = new List<CallResult>();
            foreach (var call in calls)
            {
                if (!asked.Add($"{call.Name} {call.Arguments?.ToString(Formatting.None)}"))
                {
                    results.Add(new CallResult(call.Id, "You already asked for this: the answer is above."));
                    continue;
                }
                tools.OnCall(call);
                var result = await tools.RunAsync(call, share, ct);
                if (result.Opened is { } file && (opened.Count < MaxOpened || opened.ContainsKey(file.Path)))
                {
                    opened[file.Path] = file;
                }
                results.Add(new CallResult(call.Id, result.Text));
            }
            ct.ThrowIfCancellationRequested();
            room -= results.Sum(r => r.Text.Length);
            steps.Add(new ToolStep("", calls, results));
        }
    }
}
