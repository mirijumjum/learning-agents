using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace DevFactory.Core;

/// <summary>What the panel draws. Only data: no tokens.</summary>
public sealed class PanelState(Controller host)
{
    /// <summary>How a task can be, those that need the developer first.</summary>
    private static readonly string[] States = ["asking", "decide", "working", "waiting", "stopped", "failed", "finished"];

    /// <summary>What the panel draws. Only data: no tokens.</summary>
    public object View() => new
    {
        language = Language,
        modes = Mode.All.Select(m => new { id = m.Id, label = m.Texts.Label, placeholder = m.Texts.Placeholder, optional = m.Optional, quick = m.Quick, agent = m.Agent }),
        tab = host.History.Current.Agent ? "agent" : "chat",
        listing = host.History.Current is { Agent: true, Entries.Count: 0 }, // the Agent tab with no task open: its list
        agentTasks = AgentTasksView(),
        mode = host.Tabs.Mode,
        proposalMode = host.Settings.ProposalMode,
        agentPermissions = host.Settings.AgentPermissions,
        agentPlan = new { available = host.Connection.Info?.Can("agent_plan") == true, on = host.Settings.AgentPlan },
        agentReview = host.Settings.AgentReview,
        agentTestFirst = host.Settings.AgentTestFirst,
        agentHelpers = host.Settings.AgentHelpers,
        agentMixModels = host.Settings.AgentMixModels,
        agentModel = host.Settings.AgentModel,
        agentLevel = Effort.LevelOf(host.Settings, plans: host.Settings.AgentPermissions == "ask" && host.Connection.Info?.Can("agent_plan") == true, host.Connection.ChoosesModel),
        agentEstimate = host.Agent.EstimateView(),
        lesson = host.Corrections.Lesson,
        moment = host.HalfWay.Moment,
        typing = host.Typing.View(),
        listens = host.Agent.Listens(host.History.Current.Id),
        agentMaxTokens = host.Settings.AgentMaxTokens,
        completions = new { available = host.Typing.Available, on = host.Settings.Completions },
        model = new { available = host.Connection.ChoosesModel, chosen = host.Settings.Model, names = host.Connection.Who?.Models ?? new Dictionary<string, string>() },
        rates = host.Connection.Info?.Can("feedback") == true,
        update = host.NewVersion(),
        firstSteps = host.Settings.FirstSteps ? host.FirstSteps.View(host.Connection.IsReady) : null,
        prompt = PromptView(host.Tasks.Asking),
        connection = host.Connection.View(),
        busy = host.Tasks.Busy,
        turn = host.Tasks.Turn,
        status = host.Tasks.Status,
        error = host.Tasks.Error.Length > 0 ? host.Tasks.Error : host.HistoryError,
        elsewhere = host.Tasks.Elsewhere(),
        context = host.Context.View(),
        failure = host.Context.FailureView(),
        related = host.Context.IncludeRelated,
        pages = host.Pages.Available,
        commands = host.Pages.Commands,
        page = host.Pages.View(),
        thread = new { title = host.History.Current.Title, count = host.History.Chats.Count, tokens = host.History.Current.Tokens },
        focus = host.Conversations.TakeFocus(),
        check = host.Check.Command() ?? "",
        guide = host.Guide.View(),
        explore = new { available = host.CanExplore, on = host.Explore },
        history = HistoryView(),
        resume = host.Messenger.StoppedRun() is not null,
        waiting = host.History.Current.Waiting is null ? null : new { id = host.History.Current.Id, paused = host.Queue.IsPaused(host.History.Current.Id) },
        proposal = host.Proposals.View(),
    };

    private IEnumerable<object> AgentTasksView()
    {
        var queue = host.Queue.Waiting.Select(t => t.Id).ToList();
        return host.History.AgentTasks.Select(thread => (Thread: thread, Now: StateOf(thread))).OrderBy(t => Array.IndexOf(States, t.Now.State)).Select(t => new
        {
            id = t.Thread.Id,
            title = t.Thread.Title,
            updated = t.Thread.Updated,
            tokens = t.Thread.Tokens,
            state = t.Now.State,
            label = t.Now.Label,
            started = host.Tasks.Doing(t.Thread.Id)?.Started,
            prompt = PromptView(host.Tasks.Doing(t.Thread.Id)?.Asking),
            steps = t.Now.Work?.Plan?.Count,
            done = t.Now.Work?.Plan?.Count(s => s.Status == "done"),
            doing = t.Now.Work is { } work ? work.Live?.Command ?? work.Looked?.LastOrDefault() : null,
            place = queue.IndexOf(t.Thread.Id) + 1,
            paused = t.Thread.Waiting is not null && host.Queue.IsPaused(t.Thread.Id),
        });
    }

    /// <summary>With the message of the agent, while it works.</summary>
    private (string State, string? Label, Entry? Work) StateOf(ChatThread thread)
    {
        var worked = thread.Entries.LastOrDefault(e => e.Kind == "agent");
        if (host.Tasks.Doing(thread.Id) is var (label, _, asking))
        {
            return (asking is null ? "working" : "asking", label, worked is { Streaming: true } ? worked : null);
        }
        if (thread.Waiting is not null)
        {
            return ("waiting", null, null);
        }
        if (host.Proposals.Of(thread.Id) is { Undecided.Count: > 0 })
        {
            return ("decide", null, null);
        }
        var last = thread.Entries.LastOrDefault(e => !e.IsUser);
        return (worked is not null && host.Agent.CanResume(worked.Id) ? "stopped" : last?.Kind == "error" || (last?.Kind == "note" && worked is null) ? "failed" : "finished", null, null);
    }

    private static JObject? PromptView((string Id, Prompt Prompt)? asking)
    {
        if (asking is not var (id, prompt))
        {
            return null;
        }
        var view = JObject.FromObject(prompt, JsonSerializer.Create(Json.Panel));
        view["id"] = id;
        return view;
    }

    private IEnumerable<JObject> HistoryView()
    {
        var failed = host.Messenger.FailedMessage() is null ? null : host.History.All[host.History.All.Count - 1].Id;
        return host.History.All.Select(entry => EntryView(entry, failed));
    }

    private JObject EntryView(Entry entry, string? failed)
    {
        var view = JObject.FromObject(entry, JsonSerializer.Create(Json.Panel));
        if (entry.Streaming != true && host.Links.Of(entry) is { Count: > 0 } found)
        {
            view["links"] = new JArray(found);
        }
        if (entry.Id == failed)
        {
            view["retry"] = true;
        }
        if (entry.Rating == false && !host.Tasks.IsBusy() && host.Messenger.AskedFor(entry.Id) is not null)
        {
            view["again"] = true;
        }
        if (entry.Kind == "answer" && entry.Streaming != true)
        {
            view["doable"] = host.Messenger.QuestionOf(entry.Id) is not null;
        }
        if (entry.Kind == "proposal")
        {
            view["live"] = host.Proposals.IsLive(entry);
            view["undo"] = host.Proposals.Snapshots.Has(entry.Id);
        }
        else if (entry.Kind == "agent" && !host.Agent.CanGoBack(entry.Id))
        {
            view.Remove("points");
        }
        return view;
    }
}
