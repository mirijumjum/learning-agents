using System.Globalization;

namespace DevFactory.Core;

/// <summary>
/// Reading the whole repository from Visual Studio: the estimate before starting, the progress, and the guide that
/// goes with each message afterwards (<see cref="ProjectGuide"/> does the work).
/// </summary>
public sealed class GuideReader(Controller host)
{
    private const string MeasuredKey = "guideSpeed";
    private const int DefaultReadChars = 60_000;
    private bool reading;
    private (string Root, DateTime Time, GuideIndex? Index)? cached;

    /// <summary>Before trying again when the server is busy or fails for a moment.</summary>
    public IReadOnlyList<TimeSpan> RetryAfter { get; set; } = [TimeSpan.FromSeconds(5), TimeSpan.FromSeconds(30)];

    /// <summary>Send it with the messages.</summary>
    public bool Include { get; set; } = host.Settings.IncludeProjectGuide;

    private Connection Connection => host.Connection;

    /// <summary>No real model answers: the demo, or a server in demo mode.</summary>
    private bool Demo => Connection.Demo || Connection.Info?.Mode == "demo";

    /// <summary>The guide of the open repository, if there is one for this mode. The panel asks often: read only when it changes.</summary>
    private GuideIndex? Index(string? root)
    {
        if (root is null)
        {
            return null;
        }
        var time = ProjectGuide.IndexTime(root);
        if (cached is not { } known || known.Root != root || known.Time != time)
        {
            cached = known = (root, time, time == default ? null : ProjectGuide.LoadIndex(root));
        }
        return known.Index is { Areas.Count: > 0 } index && (!index.Demo || Demo) ? index : null;
    }

    /// <summary>A question can be answered with the guide alone, without any file.</summary>
    public bool Ready => Include && Index(host.Context.AnyRoot) is not null;

    /// <summary>What the message carries about the project ("" if it has not been read, or it is switched off).</summary>
    public async Task<string> TextForAsync(string root, string question, IReadOnlyList<string> sent) =>
        Include && Index(root) is { } index ? await Task.Run(() => ProjectGuide.TextFor(root, index, question, sent)) : "";

    /// <summary>The panel's view of the guide.</summary>
    public object View()
    {
        var index = Index(host.Context.AnyRoot);
        return new
        {
            exists = index is not null,
            updated = DateTime.TryParse(index?.Updated, CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind, out var time) ? time.ToLocalTime().ToString("d", Culture) : "",
            include = Include,
            reading,
        };
    }

    /// <summary>Looks at the repository, says what reading it would cost and, with a yes, reads it.</summary>
    public async Task LearnAsync()
    {
        if (reading)
        {
            _ = host.Ide.NoticeAsync(T("The repository is already being read: see the notification."));
            return;
        }
        var root = host.Context.AnyRoot ?? throw new InvalidOperationException(T("Open a folder or a file of the repository first."));
        var client = await Connection.EnsureAsync();
        if (Connection.Info?.Can("project_guide") != true)
        {
            throw new InvalidOperationException(T("This server cannot read whole repositories yet: ask for it to be updated."));
        }
        var demo = Demo;
        if (demo && ProjectGuide.LoadIndex(root)?.Demo == false)
        {
            throw new InvalidOperationException(T("This repository already has a real guide: the demo does not replace it."));
        }
        var mode = Connection.Info.Mode;
        var speed = ReadSpeed.Of(mode);
        var fast = "";
        Connection.Who?.Models?.TryGetValue("fast", out fast);
        var key = $"{client.BaseUrl}|{mode}|{fast}";
        reading = true;
        host.Notify();
        try
        {
            var limit = Math.Min(Connection.Info.GuideChars ?? DefaultReadChars, Workspace.MaxContextChars);
            GuidePlan? looked = null;
            await host.Ide.WithProgressAsync(T("Looking at the repository…"), async (_, ct) => looked = await ProjectGuide.PlanAsync(root, limit, demo, ct));
            var plan = looked!;
            if (plan.Files == 0)
            {
                throw new InvalidOperationException(T("There are no text files to read in {0}.", root));
            }
            if (plan.UpToDate)
            {
                OfferToOpen(root, T("The project guide is up to date: nothing has changed since it was written."));
                return;
            }
            var measured = host.Memory.Get<Dictionary<string, MeasuredSpeed>>(MeasuredKey) ?? [];
            var foreseen = ProjectGuide.Estimate(plan, speed, !demo && measured.TryGetValue(key, out var last) ? last : null);
            var first = plan.Pending.Count == plan.Areas.Count;
            if (!await host.Ide.ConfirmAsync(first ? T("Read the whole repository?") : T("Update the project guide?"), Describe(plan, foreseen, client.BaseUrl), T("Read it")))
            {
                return;
            }
            ReadOutcome? outcome = null;
            await host.Ide.WithProgressAsync(T("Reading the repository"), async (report, ct) =>
                outcome = await ProjectGuide.ReadAsync(plan, speed, (request, stop) => WriteAsync(client, request, stop), p => report(Describe(p), (double)p.Done / p.Total), ct));
            if (!demo)
            {
                measured[key] = outcome!.Measured;
                host.Memory.Set(MeasuredKey, measured);
            }
            OfferToOpen(root, demo
                ? T("The example guide is ready: Patogramer sends it with your messages.")
                : T("I have read the repository: {0} and {1} tokens. From now on I know it in every chat.", ProjectGuide.Duration(outcome!.Seconds), Number(outcome.Tokens)));
        }
        catch (OperationCanceledException)
        {
            _ = host.Ide.NoticeAsync(T("Reading cancelled. What was already read is saved: the next time it goes on from there."));
        }
        catch (ApiException ex)
        {
            throw new ApiException(ex.Status, T("{0} What was already read is saved: the next time it goes on from there.", ex.Message), ex.NeedsSignIn);
        }
        finally
        {
            reading = false;
            host.Notify();
        }
    }

    /// <summary>Asks the server for a part, again after a moment if it was only busy.</summary>
    private async Task<GuidePart> WriteAsync(IDevFactoryApi client, GuideRequest request, CancellationToken ct)
    {
        for (var attempt = 0; ; attempt++)
        {
            try
            {
                return await client.WriteGuideAsync(request, ct);
            }
            catch (ApiException ex) when ((int)ex.Status is 0 or 408 or 429 or 502 or 503 or 504 && attempt < RetryAfter.Count && !ct.IsCancellationRequested)
            {
                await Task.Delay(RetryAfter[attempt], ct);
            }
        }
    }

    private async void OfferToOpen(string root, string message)
    {
        if (await host.Ide.NoticeAsync(message, T("See the guide")))
        {
            await host.GuardAsync(() => host.Ide.ShowAsync(Workspace.ToFull(root, ProjectGuide.OverviewFile), null, focus: true));
        }
    }

    private static CultureInfo Culture => CultureInfo.GetCultureInfo(Language);

    private static string Number(double value) => Math.Round(value).ToString("N0", Culture);

    /// <summary>Two significant figures: more would promise a precision an estimate does not have.</summary>
    private static string About(double value)
    {
        var unit = Math.Pow(10, Math.Max(0, Math.Floor(Math.Log10(Math.Max(1, value))) - 1));
        return Number(Math.Round(value / unit) * unit);
    }

    /// <summary>What will be read and what it takes, before starting.</summary>
    public static string Describe(GuidePlan plan, ReadEstimate foreseen, string server)
    {
        var tokens = About(foreseen.Tokens);
        string from = ProjectGuide.Duration(foreseen.SecondsFrom), to = ProjectGuide.Duration(foreseen.SecondsTo);
        var time = from == to ? T("about {0}", to) : T("between {0} and {1}", from, to);
        var (secrets, generated, other) = plan.Skipped;
        var left = string.Join("; ", new[]
        {
            secrets.Count > 0 ? T("{0} that may hold secrets ({1})", secrets.Count, string.Join(", ", secrets.Take(4)) + (secrets.Count > 4 ? "…" : "")) : "",
            generated > 0 ? T("{0} generated or data files", generated) : "",
            other > 0 ? T("{0} binary, empty or very large", other) : "",
        }.Where(t => t.Length > 0));
        return string.Join("\n\n", new[]
        {
            plan.Pending.Count == plan.Areas.Count
                ? T("{0} file(s), in {1} area(s).", Number(plan.Files), plan.Areas.Count)
                : T("{0} of {1} area(s) to read: the rest have not changed.", plan.Pending.Count, plan.Areas.Count),
            plan.Demo
                ? T("Demo mode: it writes example files at once, with no model and 0 tokens. With a real one it would take {0} and about {1} tokens.", time, tokens)
                : string.Join("\n", T("Time: {0}.", time), T("Tokens: about {0}.", tokens),
                    foreseen.Measured ? T("Worked out from the last reading with this server.") : T("It is the first time with this server: the next estimates will be closer.")),
            left.Length > 0 ? T("Left out: {0}.", left) : "",
            plan.Demo ? "" : T("The code is sent to {0} and to its model.", server),
            T("The notes are saved in the {0} folder of the repository. You can go on working meanwhile, and cancel without losing what was read.", Workspace.GuideFolder),
        }.Where(t => t.Length > 0));
    }

    private static string Describe(ReadProgress progress) => string.Join(" · ", new[]
    {
        T("{0} of {1}", progress.Done, progress.Total),
        progress.Left is { } left && progress.Done < progress.Total ? T("{0} left", ProjectGuide.Duration(left)) : "",
        progress.Tokens > 0 ? T("{0} tokens", Number(progress.Tokens)) : "",
    }.Where(t => t.Length > 0));
}
