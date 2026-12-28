namespace DevFactory.Core;

public sealed class JobView(string id)
{
    public string Id { get; } = id;

    public string Status { get; set; } = "queued";

    public string Text { get; set; } = T("Queued…");

    public IReadOnlyList<string> Progress { get; set; } = [];

    public bool Finished { get; set; }
}

/// <summary>Full tasks: long jobs that run on the server; their progress, cancelling and downloading the result.</summary>
public sealed class Jobs(Controller host)
{
    private CancellationTokenSource? follow;

    /// <summary>The task the chat follows.</summary>
    public JobView? Current { get; private set; }

    /// <summary>"My tasks", when asked for.</summary>
    public IReadOnlyList<JobSummary>? List { get; set; }

    public TimeSpan Every { get; set; } = TimeSpan.FromSeconds(3);

    public void Stop()
    {
        follow?.Cancel();
        Current = null;
    }

    public async Task StartAsync(IDevFactoryApi client, string prompt, ChatTask task)
    {
        var job = await client.CreateJobAsync(new JobRequest(prompt, host.Settings.LanguageList()), task.Ct);
        task.Reply(new Entry { Role = "assistant", Kind = "job", Job = job.Id, Prompt = prompt });
        _ = WatchAsync(job.Id);
    }

    public async Task WatchAsync(string id)
    {
        follow?.Cancel();
        var mine = follow = new CancellationTokenSource();
        var view = Current = new JobView(id);
        host.Notify();
        try
        {
            var client = await host.Connection.EnsureAsync();
            while (true)
            {
                var job = await client.GetJobAsync(id, mine.Token);
                mine.Token.ThrowIfCancellationRequested();
                view.Status = job.Status;
                view.Progress = (job.Progress ?? []).Select(l => l.Length > 26 && l[10] == 'T' ? $"{l.Substring(11, 8)} {l.Substring(26)}" : l).ToList();
                view.Text = Describe(job);
                view.Finished = job.Status is "done" or "error" or "cancelled";
                if (host.History.FindJob(id) is { } entry && entry.Status != job.Status)
                {
                    entry.Status = job.Status;
                    host.History.Persist();
                }
                host.Notify();
                if (view.Finished)
                {
                    return;
                }
                await Task.Delay(host.IsDemo ? TimeSpan.FromMilliseconds(500) : Every, mine.Token);
            }
        }
        catch (Exception) when (mine.IsCancellationRequested)
        {
            // another task is followed now
        }
        catch (Exception ex)
        {
            view.Text = T("Cannot read the task: {0}", ex.Message);
            view.Finished = true;
            host.Notify();
        }
    }

    public async Task CancelAsync()
    {
        if (Current is { Finished: false } job)
        {
            await (await host.Connection.EnsureAsync()).CancelJobAsync(job.Id, CancellationToken.None);
            job.Text = T("Cancelling…");
        }
    }

    public async Task DownloadAsync()
    {
        if (Current is not { Finished: true } job)
        {
            return;
        }
        var folder = host.Context.AnyRoot ?? Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments);
        if (await host.Ide.SaveAsAsync(Path.Combine(folder, $"devfactory-{job.Id}.zip"), T("Save the result")) is not { } target)
        {
            return;
        }
        await host.Tasks.RunAsync(T("Downloading the result…"), async task =>
        {
            var bytes = await (await host.Connection.EnsureAsync()).DownloadArtifactsAsync(job.Id, task.Ct);
            File.WriteAllBytes(target, bytes);
            task.Say(T("Saved to {0}.", target));
            OfferFolder(target);
        });
    }

    private async void OfferFolder(string target)
    {
        if (await host.Ide.NoticeAsync(T("Task result saved to {0}.", target), T("Show in folder")))
        {
            host.Ide.ShowInFolder(target);
        }
    }

    public Task ListAsync() => host.Tasks.RunAsync(T("Loading your tasks…"), async task =>
    {
        var jobs = (await (await host.Connection.EnsureAsync()).ListJobsAsync(task.Ct)).Jobs;
        List = jobs.Take(15).ToList();
        task.Say(jobs.Count > 0 ? "" : T("You have no tasks on the server."));
    });

    private string Describe(Job job) => job.Status switch
    {
        "queued" => T("Queued…"),
        "running" => host.IsDemo ? T("Working… (simulated)") : T("Working… (the task goes on on the server even if you close Visual Studio)"),
        "done" => (string?)job.Result?["status"] switch
        {
            "passed" => T("Finished: all the tests pass."),
            "tests_failed" => T("Finished: some tests fail."),
            _ => T("Finished: the tests were not run."),
        },
        "cancelled" => T("Cancelled."),
        _ => T("Error: {0}", job.Error ?? "?"),
    };
}
