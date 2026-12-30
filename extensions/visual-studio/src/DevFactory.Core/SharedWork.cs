using Newtonsoft.Json.Linq;

namespace DevFactory.Core;

/// <param name="Simple">Routine work, for the fast model.</param>
public sealed record WorkPart(string Title, string Task, bool Simple);

/// <summary>
/// Several helpers change different parts of the project at once, each in its own copy of what the agent has done so
/// far. Then all of it is put together in the agent's copy.
/// </summary>
public static class SharedWork
{
    private const int MinParts = 2;
    private const int MaxParts = 4;
    private const int AtOnce = 2;
    private const int MaxReport = 4000;

    public static IReadOnlyList<WorkPart> PartsOf(JObject arguments)
    {
        var parts = (arguments["parts"] as JArray ?? []).OfType<JObject>().Where(p => p.Text("task") is not null)
            .Select(p => new WorkPart(p.Text("title") ?? T("a part"), p.Text("task")!, p["simple"] is JValue { Value: true })).ToList();
        return parts.Count is >= MinParts and <= MaxParts
            ? parts
            : throw new ToolException($"\"parts\" must have from {MinParts} to {MaxParts} parts, each with its title and task.");
    }

    /// <summary>
    /// Gives each part to <paramref name="work"/>, in a copy of its own, and brings the changes to <paramref name="copy"/>.
    /// Returns what the agent has to know: what each helper says, and what could not be put together.
    /// </summary>
    public static async Task<string> ShareAsync(WorkCopy copy, IReadOnlyList<WorkPart> parts, Func<WorkPart, WorkCopy, Task<string>> work, CancellationToken ct)
    {
        var copies = new List<WorkCopy>();
        try
        {
            foreach (var _ in parts) // one at a time: they use the same repository
            {
                copies.Add(await copy.ForkAsync(ct));
            }
            var said = new string[parts.Count];
            var next = -1;
            async Task Help()
            {
                for (var i = Interlocked.Increment(ref next); i < parts.Count; i = Interlocked.Increment(ref next))
                {
                    try
                    {
                        said[i] = await work(parts[i], copies[i]);
                    }
                    catch (Exception ex) when (!ct.IsCancellationRequested)
                    {
                        said[i] = $"It stopped: {ex.Message}. What it had done is included.";
                    }
                }
            }
            await Task.WhenAll(Enumerable.Range(0, AtOnce).Select(_ => Help()));
            ct.ThrowIfCancellationRequested();
            var reports = new List<string>();
            for (var i = 0; i < parts.Count; i++)
            {
                var (done, clashes) = await BringAsync(copies[i], copy);
                reports.Add(string.Join("\n\n", new[]
                {
                    $"## {parts[i].Title}",
                    said[i].Length > MaxReport ? said[i].Substring(0, MaxReport) : said[i],
                    done.Count > 0 ? $"Changed: {string.Join(", ", done)}" : "It changed nothing.",
                    clashes.Count > 0 ? $"NOT included, because another part or you changed the same lines: {string.Join(", ", clashes)}. Do it yourself." : "",
                }.Where(t => t.Length > 0)));
            }
            return $"{string.Join("\n\n", reports)}\n\nTheir changes are now with yours. Check the result.";
        }
        finally
        {
            copies.ForEach(own => own.Dispose());
        }
    }

    /// <summary>Brings the changes of a helper's copy to the agent's.</summary>
    private static async Task<(List<string> Done, List<string> Clashes)> BringAsync(WorkCopy from, WorkCopy to)
    {
        var (changes, documents, skipped) = await from.ChangesAsync();
        var done = new List<string>();
        var clashes = skipped.ToList();
        foreach (var (path, before, after) in changes)
        {
            var now = to.Read(path);
            var same = now is null ? before is null : before is not null && WorkCopy.IsSame(now, before);
            var merged = same ? after : now is not null && before is not null && after is not null ? await WorkCopy.MergeAsync(now, before, after) : null;
            if (!same && merged is null)
            {
                clashes.Add(path);
                continue;
            }
            if (merged is null)
            {
                to.Remove(path);
            }
            else
            {
                to.Write(path, merged);
            }
            done.Add(path);
        }
        foreach (var document in documents)
        {
            var now = to.ReadBytes(document.Path);
            if (!Documents.Same(now, document.Before) && !Documents.Same(now, document.After))
            {
                clashes.Add(document.Path);
                continue;
            }
            if (document.After is null)
            {
                to.Remove(document.Path);
            }
            else
            {
                to.WriteBytes(document.Path, document.After);
            }
            done.Add(document.Path);
        }
        return (done, clashes);
    }
}
