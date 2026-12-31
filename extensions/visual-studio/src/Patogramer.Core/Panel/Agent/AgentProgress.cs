namespace Patogramer.Core;

/// <summary>
/// How a task of the agent goes: its message in the chat, what the developer tells it meanwhile, and what is saved to go
/// on if it stops.
/// </summary>
internal sealed class AgentProgress
{
    private const int MaxActivity = 200;
    private readonly Controller host;
    private readonly ChatTask task;
    private readonly FileStore<SavedRun> store;
    private readonly Entry entry;
    private readonly Checkpoints back;
    private readonly List<string> activity = [];
    private List<SaidMeanwhile> said;

    public AgentProgress(Controller host, ChatTask task, FileStore<SavedRun> store, SavedRun run)
    {
        (this.host, this.task, this.store) = (host, task, store);
        back = run.Back ?? new Checkpoints();
        State = run with { Back = back };
        said = (run.Unread ?? []).Select(text => new SaidMeanwhile(text, false)).ToList();
        entry = task.Reply(new Entry { Role = "assistant", Kind = "agent", Text = "", Streaming = true, Looked = [T("Copying the project…")], Plan = run.Plan, Said = said.ToList() });
        if (run.Steps.Count > 0)
        {
            Save(); // it can go on again even if it stops at once
        }
    }

    /// <summary>What is needed to go on with the task.</summary>
    public SavedRun State { get; set; }

    public int Tokens { get; private set; }

    /// <summary>What the model says in this step.</summary>
    public string Text => entry.Text ?? "";

    /// <summary>How many things it has done.</summary>
    public int Count => activity.Count;

    public void Did(string what)
    {
        lock (activity) // helpers work at the same time
        {
            activity.Add(what);
            entry.Looked = activity.Skip(activity.Count - MaxActivity).ToList();
        }
        host.Notify();
    }

    public void Spent(int more)
    {
        lock (activity)
        {
            Tokens += more;
            task.Spent(more);
            entry.Tokens = Tokens > 0 ? Tokens : null;
        }
        host.Notify();
    }

    public void Write(string text)
    {
        entry.Text = text;
        host.Notify();
    }

    public void SetPlan(IReadOnlyList<PlanStep> plan)
    {
        State = State with { Plan = plan };
        entry.Plan = plan;
        host.Notify();
    }

    /// <summary>What a command writes while it runs; null when it ends.</summary>
    public void ShowOutput(string command, string? output)
    {
        entry.Live = output is null ? null : new LiveOutput(command, output);
        host.Notify();
    }

    /// <summary>The developer says something: the agent reads it before its next step.</summary>
    public void Tell(string text)
    {
        said.Add(new SaidMeanwhile(text, false));
        ShowSaid();
        if (store.Has(entry.Id))
        {
            Save();
        }
    }

    /// <summary>What the developer has said since the last step, for the model.</summary>
    public string? News()
    {
        if (Unread() is not { Count: > 0 } texts)
        {
            return null;
        }
        said = said.Select(s => s with { Read = true }).ToList();
        ShowSaid();
        return $"The developer writes to you while you work:\n{string.Join("\n\n", texts)}";
    }

    private List<string> Unread() => said.Where(s => !s.Read).Select(s => s.Text).ToList();

    private void ShowSaid()
    {
        State = State with { Unread = Unread() };
        entry.Said = said.ToList();
        host.Notify();
    }

    /// <summary>A step ended with these changes: it is a moment to go back to.</summary>
    public void StepDone(int steps, IReadOnlyList<PlanStep> planBefore, IReadOnlyList<WorkChange> changes, IReadOnlyList<DocumentChange> documents)
    {
        if (back.Points.Count == 0 && changes.Count > 0)
        {
            back.Add(T("Before changing anything"), steps - 1, planBefore.Count > 0 ? planBefore : State.Plan, State.Changes);
        }
        State = State with { Changes = changes, Documents = documents.Select(d => d.Path).ToList() };
        back.Add(activity.LastOrDefault() ?? "", steps, State.Plan, changes);
    }

    public void Save() => store.Save(entry.Id, State);

    /// <summary>It finished: there is nothing to go on with, but it can go back to one of its steps.</summary>
    public void Finish(FileStore<SavedRun> finished)
    {
        store.Remove(entry.Id);
        if (back.Points.Count > 0)
        {
            finished.Save(entry.Id, State);
        }
    }

    /// <summary>The message stays as it is.</summary>
    public void End(string text, AgentReport? report = null)
    {
        entry.Text = text;
        entry.Report = report;
        entry.Streaming = null;
        entry.Live = null;
        entry.Points = back.Points.Select(p => p.Label).ToList();
        task.History.Persist();
    }
}
