namespace Patogramer.Core;

/// <summary>The two tabs of the panel, Chat and Agent: what each has open and the mode of its next message.</summary>
public sealed class Tabs(Controller host)
{
    private string agentMode = "agent";

    /// <summary>The mode of the Chat tab.</summary>
    public string ChatMode { get; set; } = "ask";

    public string Mode => host.History.Current switch
    {
        { Agent: false } => ChatMode,
        { Entries.Count: > 0 } => "agent", // a task goes on with the agent
        _ => agentMode,
    };

    /// <summary>Chooses the mode of the next message, in its tab.</summary>
    public async Task SetModeAsync(string id)
    {
        if (Core.Mode.All.FirstOrDefault(m => m.Id == id) is not { } wanted)
        {
            return;
        }
        if (wanted.Agent)
        {
            agentMode = id;
        }
        else
        {
            ChatMode = id;
        }
        if (wanted.Agent != host.History.Current.Agent)
        {
            await ShowTabAsync(wanted.Agent ? "agent" : "chat");
        }
        host.Notify();
    }

    /// <summary>The Agent tab opens at its list of tasks, and the Chat tab at the chat that was open.</summary>
    public async Task ShowTabAsync(string tab)
    {
        if (tab == "agent")
        {
            host.History.NewThread(agent: true);
        }
        else
        {
            host.History.SwitchToChat();
        }
        await host.Pages.ShowAsync("");
        await host.Conversations.OpenedAsync();
    }
}
