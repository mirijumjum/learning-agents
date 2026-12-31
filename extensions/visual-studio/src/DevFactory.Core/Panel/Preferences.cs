using Newtonsoft.Json.Linq;

namespace DevFactory.Core;

/// <summary>What the panel can change of the settings.</summary>
public sealed class Preferences(Controller host)
{
    private const string UnattendedKey = "unattendedAgreed";

    private ClientSettings Settings => host.Settings;

    public void SetDemo(bool on)
    {
        Settings.DemoMode = on;
        Settings.Save(); // it reconnects
    }

    public void ToggleDemo() => SetDemo(!Settings.DemoMode);

    /// <summary>Review every block in the file, accept everything at once, or only the diff.</summary>
    public void SetProposalMode(string value)
    {
        Settings.ProposalMode = ClientSettings.CleanMode(value);
        host.Tasks.Say(Settings.ProposalMode switch
        {
            "auto" => T("The changes are written at once (Ctrl+Z undoes them). Sensitive files wait for you."),
            "review" => T("You decide on every change, in the file."),
            _ => T("Changes will only be shown as a diff."),
        });
        Settings.Save();
    }

    /// <summary>Whether the agent asks for permission for each thing, or works without asking.</summary>
    public async Task SetAgentPermissionsAsync(string value)
    {
        value = ClientSettings.CleanAutonomy(value);
        if (value == "auto" && !host.Memory.Get<bool>(UnattendedKey))
        {
            if (!await host.Ide.ConfirmAsync(
                T("Let the agent work without asking you?"),
                T("The agent will change files, run commands and use your MCP servers by itself, and write the result into your files if the project's check passes.\n\nIt works in a separate copy, and commands that look risky (publishing, deleting outside the copy, downloading...) are refused. But that is a help, not a wall: a command runs with your user and can do what you can. Use it only with projects and models you trust."),
                T("Work without asking")))
            {
                host.Notify(); // the panel goes back to what it was
                return;
            }
            host.Memory.Set(UnattendedKey, true);
        }
        Settings.AgentPermissions = value;
        host.Tasks.Say(value == "auto"
            ? T("Without asking: the agent works on its own and writes the result if the check passes. Sensitive files wait for you.")
            : T("Asking: the agent needs your yes for each change and command, and you decide on the result."));
        Settings.Save();
    }

    /// <summary>The other settings that the panel can change.</summary>
    public void SetSetting(string name, JToken? value)
    {
        switch (name, value)
        {
            case ("agentReview", JValue { Value: bool on }):
                Settings.AgentReview = on;
                break;
            case ("agentTestFirst", JValue { Value: bool on }):
                Settings.AgentTestFirst = on;
                break;
            case ("completions", JValue { Value: bool on }):
                Settings.Completions = on;
                break;
            case ("completionsContext", JValue { Value: bool on }):
                Settings.CompletionsContext = on;
                break;
            case ("nextEdits", JValue { Value: bool on }):
                Settings.NextEdits = on;
                break;
            case ("agentHelpers", JValue { Value: bool on }):
                Settings.AgentHelpers = on;
                break;
            case ("agentModel", JValue { Value: string model }):
                Settings.AgentModel = model;
                break;
            case ("agentMixModels", JValue { Value: bool on }):
                Settings.AgentMixModels = on;
                break;
            case ("agentMaxTokens", JValue { Value: long tokens }):
                Settings.AgentMaxTokens = (int)Math.Min(int.MaxValue, tokens);
                break;
            case ("model", JValue { Value: string model }):
                Settings.Model = model;
                break;
            default:
                return;
        }
        Settings.Save();
    }

    /// <summary>How much the agent puts into its tasks: a value for each of its settings.</summary>
    public void SetAgentLevel(string level)
    {
        if (Effort.Set(Settings, level))
        {
            Settings.Save();
        }
    }

    /// <summary>Whether to suggest code while typing in the files with an extension.</summary>
    public void SuggestIn(string extension, bool on)
    {
        if (extension.Length > 0)
        {
            var others = Settings.CompletionsOffList().Where(e => e != extension);
            Settings.CompletionsOffFor = string.Join(" ", on ? others : others.Append(extension));
            Settings.Save();
        }
    }

    /// <summary>Whether the agent shows its plan and waits before changing anything.</summary>
    public void SetAgentPlan(bool on)
    {
        Settings.AgentPlan = on;
        host.Tasks.Say(on ? T("The agent shows you its plan before it changes anything.") : T("The agent starts without showing you its plan."));
        Settings.Save();
    }

    public void ToggleAutoAccept() => SetProposalMode(Settings.ProposalMode == "auto" ? "review" : "auto");
}
