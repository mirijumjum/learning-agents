namespace DevFactory.Core;

/// <summary>Runs the project's tests or build and shows the result in the chat.</summary>
public sealed class ProjectCheck(Controller host)
{
    private static readonly TimeSpan DetectEvery = TimeSpan.FromSeconds(15);
    private (string Key, DateTime Time, string? Command) detected;

    /// <summary>The settings or the solution changed.</summary>
    public void Forget() => detected = default;

    /// <summary>That of the live proposal of the chat, or else the one that is being worked on.</summary>
    private string? RootOf(string thread) => host.Proposals.Of(thread)?.Root ?? host.Context.AnyRoot;

    /// <summary>The command that checks the project (setting, or found in the repository).</summary>
    /// <param name="thread">The chat it is for (the open one by default).</param>
    public string? Command(string? thread = null)
    {
        if (host.Settings.CheckCommand.Length > 0)
        {
            return host.Settings.CheckCommand;
        }
        if (RootOf(thread ?? host.History.Current.Id) is not { } root)
        {
            return null;
        }
        // Asked every time the panel is drawn: do not read the disk each time.
        var key = $"{root}|{host.Ide.Solution}";
        if (detected.Key != key || DateTime.UtcNow - detected.Time > DetectEvery)
        {
            detected = (key, DateTime.UtcNow, Check.Detect(root, host.Ide.Solution));
        }
        return detected.Command;
    }

    /// <summary>Saves the files the conversation changed, then runs the check. The result goes to its chat.</summary>
    public async Task RunAsync(string? chat = null)
    {
        var thread = chat ?? host.History.Current.Id;
        if (!host.Tasks.CanStart(thread))
        {
            return;
        }
        var root = RootOf(thread);
        var command = Command(thread);
        if (root is null || command is null)
        {
            host.Tasks.Fail(root is null
                ? T("Open a folder or a file of the repository first.")
                : T("No tests or build found to run: set the command in Tools > Options > Patogramer."), thread);
            host.Notify();
            return;
        }
        var saved = new List<string>();
        foreach (var change in (host.Proposals.Of(thread)?.Changes ?? []).Where(c => c.Status == ChangeStatus.Applied && c.Action != "delete").ToList())
        {
            if (await host.Ide.SaveAsync(Workspace.ToFull(root, change.Path)))
            {
                saved.Add(change.Path);
            }
        }
        host.History.Add(Entry.User("check", T("Run the check: {0}", command), saved, root), thread);
        await host.Tasks.RunAsync(T("Running {0}…", command), async task =>
        {
            var entry = task.Reply(new Entry { Role = "assistant", Kind = "check", Command = command, ExitCode = 0, Output = "", Streaming = true });
            CheckResult result;
            try
            {
                result = await Check.RunAsync(command, root, task.Ct, onOutput: output =>
                {
                    entry.Output = output;
                    host.Notify();
                });
            }
            catch
            {
                task.History.RemoveEntry(entry.Id);
                throw;
            }
            (entry.ExitCode, entry.Output, entry.Streaming) = (result.ExitCode, result.Output, null);
            task.History.Persist();
            task.Say(result.ExitCode == 0 ? T("{0} passes.", command) : T("{0} fails: press Fix it to send the error to the assistant.", command));
        }, thread);
    }
}
