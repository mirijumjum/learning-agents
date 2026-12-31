using System.Diagnostics;
using System.Globalization;
using System.Text.RegularExpressions;
using static DevFactory.Core.ProjectGuide;

namespace DevFactory.Core;

/// <param name="Left">Seconds left at the pace so far (null until the first request ends).</param>
public sealed record ReadProgress(int Done, int Total, int Tokens, double? Left);

public sealed record ReadOutcome(int Tokens, double Seconds, MeasuredSpeed Measured);

/// <summary>Reads the whole repository as its plan says, and writes the notes of each area and the overview.</summary>
public sealed class GuideReading
{
    private static readonly Regex About = new(
        @"^(readme[^/]*|package\.json|pyproject\.toml|makefile|dockerfile|docker-compose\.ya?ml|compose\.ya?ml|pom\.xml|build\.gradle(\.kts)?|cargo\.toml|go\.mod|[^/]*\.sln)$",
        RegexOptions.IgnoreCase);

    private readonly GuidePlan plan;
    private readonly ReadSpeed speed;
    private readonly Func<GuideRequest, CancellationToken, Task<GuidePart>> writePart;
    private readonly List<IndexedArea> areas;
    private readonly GuideIndex index;
    private readonly Queue<PlannedArea> queue;
    private readonly Pace pace;
    private readonly object gate = new(); // in the tests, the requests end in different threads
    private bool failed;

    private GuideReading(GuidePlan plan, ReadSpeed speed, Func<GuideRequest, CancellationToken, Task<GuidePart>> writePart, Action<ReadProgress> onProgress)
    {
        this.plan = plan;
        this.speed = speed;
        this.writePart = writePart;
        areas = AreasThatStay(plan);
        index = new GuideIndex(Format, plan.Demo, DateTime.UtcNow.ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", CultureInfo.InvariantCulture), false, areas);
        queue = new Queue<PlannedArea>(plan.Pending);
        pace = new Pace(plan, speed, onProgress);
    }

    /// <summary>
    /// Does what the plan says. Each area is saved as soon as it is written, so a reading that is cancelled or
    /// fails goes on from there the next time.
    /// </summary>
    public static Task<ReadOutcome> RunAsync(
        GuidePlan plan, ReadSpeed speed, Func<GuideRequest, CancellationToken, Task<GuidePart>> writePart, Action<ReadProgress> onProgress, CancellationToken ct) =>
        new GuideReading(plan, speed, writePart, onProgress).ReadAsync(ct);

    private async Task<ReadOutcome> ReadAsync(CancellationToken ct)
    {
        await Task.WhenAll(Enumerable.Range(0, speed.Parallel).Select(_ => WorkAsync(ct)));

        ct.ThrowIfCancellationRequested();
        var name = Path.GetFileName(plan.Root.TrimEnd('\\', '/'));
        var overview = await writePart(new GuideRequest("overview", name, await Task.Run(() => OverviewFiles(plan), ct)), ct);
        Write(plan.Root, OverviewFile, $"{Header}\n\n# {name}\n\n{overview.Text}\n");
        pace.Finished(plan.Overview, overview.Tokens);
        SaveIndex(plan.Root, index with { Complete = true });
        return pace.Outcome();
    }

    /// <summary>The areas that are as they were. The notes of those that are gone are deleted.</summary>
    private static List<IndexedArea> AreasThatStay(GuidePlan plan)
    {
        var earlier = LoadIndex(plan.Root);
        if (earlier is not null && earlier.Demo != plan.Demo)
        {
            Delete(plan.Root, OverviewFile); // never an example overview with real notes
        }
        foreach (var folder in plan.Gone)
        {
            Delete(plan.Root, AreaFile(folder));
        }
        var stale = new HashSet<string>(plan.Pending.Select(p => p.Area.Folder).Concat(plan.Gone));
        return (earlier?.Demo == plan.Demo ? earlier.Areas : []).Where(a => !stale.Contains(a.Folder)).ToList();
    }

    private PlannedArea? Next()
    {
        lock (gate)
        {
            return !failed && queue.Count > 0 ? queue.Dequeue() : null;
        }
    }

    private async Task WorkAsync(CancellationToken ct)
    {
        while (Next() is { Area: var area })
        {
            try
            {
                await ReadOneAsync(area, ct);
            }
            catch
            {
                failed = true; // the others end what they are doing, and it is saved
                throw;
            }
        }
    }

    private async Task ReadOneAsync(GuideArea area, CancellationToken ct)
    {
        var (files, fingerprint) = await Task.Run(() => ReadArea(plan.Root, area), ct); // as they are now, not when the plan was made
        var notes = new List<string>();
        foreach (var read in PackReads(files, plan.ReadLimit))
        {
            ct.ThrowIfCancellationRequested();
            var part = await writePart(new GuideRequest("area", area.Folder.Length > 0 ? area.Folder : "(root of the repository)", read), ct);
            notes.Add(part.Text);
            pace.Finished(CostOf(read), part.Tokens);
        }
        lock (gate)
        {
            Write(plan.Root, AreaFile(area.Folder), $"{Header}\n\n# {(area.Folder.Length > 0 ? area.Folder : "Root of the repository")}\n\n{string.Join("\n\n---\n\n", notes)}\n");
            areas.Add(new IndexedArea(area.Folder, fingerprint, files.Select(f => f.Path).ToList()));
            SaveIndex(plan.Root, index);
        }
    }

    /// <summary>The files the overview is written from: the notes of every area, the README and build files, and the list of files.</summary>
    private static List<SourceFile> OverviewFiles(GuidePlan plan)
    {
        var paths = plan.Areas.SelectMany(a => a.Paths).ToList();
        var about = paths.Where(p => About.IsMatch(p)).Take(6).ToList();
        var share = Math.Max(100, (plan.ReadLimit * 0.6 / Math.Max(1, plan.Areas.Count)) - 100);
        var notes = string.Join("\n\n", plan.Areas.Select(a => $"# {(a.Folder.Length > 0 ? a.Folder : "(root)")}\n\n{Clip(ReadNotes(plan.Root, AreaFile(a.Folder)) ?? "", share)}"));
        return
        [
            new SourceFile("NOTES-OF-EACH-AREA.md", Clip(notes, plan.ReadLimit * 0.65)),
            .. about.Where(p => File.Exists(Path.Combine(plan.Root, p)))
                .Select(p => new SourceFile(p, Clip(Workspace.Normalize(OldEncoding.ReadFile(Path.Combine(plan.Root, p)) ?? ""), plan.ReadLimit * 0.2 / about.Count))),
            new SourceFile("LIST-OF-FILES.txt", Clip(string.Join("\n", paths), plan.ReadLimit * 0.12)),
        ];
    }

    /// <summary>How the reading goes: what is done, what is left at this pace, and how far it was from what was expected.</summary>
    private sealed class Pace
    {
        private readonly GuidePlan plan;
        private readonly ReadSpeed speed;
        private readonly Action<ReadProgress> onProgress;
        private readonly Stopwatch watch = Stopwatch.StartNew();
        private readonly int total;
        private readonly double expected;
        private readonly object gate = new();
        private int done;
        private int tokens;
        private double expectedDone;
        private double expectedTokens;

        public Pace(GuidePlan plan, ReadSpeed speed, Action<ReadProgress> onProgress)
        {
            (this.plan, this.speed, this.onProgress) = (plan, speed, onProgress);
            var costs = plan.Pending.SelectMany(a => a.Reads).Append(plan.Overview).ToList();
            total = costs.Count;
            expected = costs.Sum(speed.Seconds);
            onProgress(new ReadProgress(0, total, 0, null));
        }

        public void Finished(ReadCost cost, int used)
        {
            ReadProgress progress;
            lock (gate)
            {
                done++;
                tokens += used;
                expectedDone += speed.Seconds(cost);
                expectedTokens += cost.Input + cost.Output;
                progress = new ReadProgress(done, Math.Max(done, total), tokens, watch.Elapsed.TotalSeconds * Math.Max(0, expected - expectedDone) / expectedDone);
            }
            onProgress(progress);
        }

        public ReadOutcome Outcome()
        {
            var seconds = watch.Elapsed.TotalSeconds;
            var foreseen = Estimate(plan, speed, new MeasuredSpeed(1, 1)).SecondsFrom;
            return new ReadOutcome(tokens, seconds, new MeasuredSpeed(Ratio(tokens, expectedTokens), Ratio(seconds, foreseen)));
        }

        /// <summary>Kept within reason: one odd reading must not make every later estimate absurd.</summary>
        private static double Ratio(double actual, double foreseen) => foreseen > 0 && actual > 0 ? Math.Min(20, Math.Max(0.05, actual / foreseen)) : 1;
    }
}
