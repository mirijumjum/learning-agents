using Newtonsoft.Json.Linq;

namespace DevFactory.Core;

/// <summary>The messages of the panel (media/panel.js): each one is an action of the controller or of one of its parts.</summary>
internal static class PanelMessages
{
    private static readonly Dictionary<string, Func<Controller, JObject, Task>> Actions = new()
    {
        ["ready"] = async (c, _) =>
        {
            c.Notify();
            if (c.Connection.Client is null && c.Connection.Error.Length == 0)
            {
                await c.Connection.ConnectAsync(quiet: true);
            }
        },

        // The connection and the settings
        ["connect"] = (c, _) => c.Connection.ConnectAsync(),
        ["settings"] = Do((c, _) => c.Ide.OpenSettings()),
        ["demo"] = Do((c, m) => c.SetDemo(On(m))),
        ["signIn"] = (c, _) => c.GuardAsync(c.Connection.SignInAsync),
        ["signOut"] = Do((c, _) => c.Connection.SignOut()),
        ["setApiToken"] = (c, _) => c.GuardAsync(c.Connection.SetApiTokenAsync),
        ["proposalMode"] = Do((c, m) => c.SetProposalMode(Text(m, "value"))),
        ["agentPermissions"] = (c, m) => c.SetAgentPermissionsAsync(Text(m, "value")),
        ["agentPlan"] = Do((c, m) => c.SetAgentPlan(On(m))),

        // The message box
        ["mode"] = Do((c, m) => c.SetMode(Text(m, "mode"))),
        ["send"] = (c, m) => c.RunAsync(Text(m, "text")),
        ["cancel"] = Do((c, _) => c.Tasks.Cancel()),
        ["pickFiles"] = (c, _) => c.Context.PickAsync(),
        ["addOpenFiles"] = Do((c, _) => c.Context.Add(c.Ide.OpenFiles())),
        ["removeFile"] = Do((c, m) => c.Context.Remove(Text(m, "path"))),
        ["addMention"] = Do((c, m) => c.Context.Add([Text(m, "full")])),
        ["dropFiles"] = Do((c, m) => c.Context.Add(DroppedPaths(m["uris"] as JArray))),
        ["commands"] = (c, _) => c.Pages.RefreshCommandsAsync(),
        ["includeActive"] = Switch((c, on) => c.Context.IncludeActive = on),
        ["includeRelated"] = Switch((c, on) => c.Context.IncludeRelated = on),
        ["includeTerminal"] = Switch((c, on) => c.Context.IncludeFailure = on), // the panel's name for it; here it is the build
        ["includeGuide"] = Switch((c, on) => c.Guide.Include = on),
        ["explore"] = Do((c, m) => c.SetExplore(On(m))),

        // The chat
        ["starter"] = (c, m) => c.StarterAsync(Text(m, "action")),
        ["answer"] = Do((c, m) => c.Tasks.Answer(Id(m), Text(m, "value"), Text(m, "text"))),
        ["retry"] = (c, _) => c.RetryAsync(),
        ["resume"] = (c, _) => c.ResumeAsync(),
        ["doIt"] = (c, m) => c.DoItAsync(Id(m)),
        ["finding"] = (c, m) => c.OpenFindingAsync(Id(m), m.Value<int?>("index") ?? -1),
        ["fixFindings"] = (c, m) => c.FixFindingsAsync(Id(m), m.Value<int?>("index")),
        ["openLink"] = (c, m) => c.GuardAsync(() => c.Links.OpenAsync(Id(m), Text(m, "text"))),
        ["openFile"] = (c, m) => c.Context.Root is { } root ? c.GuardAsync(() => c.Ide.ShowAsync(Workspace.ToFull(root, Text(m, "path")), 0, focus: true)) : Task.CompletedTask,
        ["copy"] = Do((c, m) =>
        {
            if (c.History.Find(Id(m)) is { Kind: "answer" or "agent", Text: { } text })
            {
                c.Ide.Copy(text);
                c.Tasks.Say(T("Answer copied."));
                c.Notify();
            }
        }),
        ["runCheck"] = (c, _) => c.RunCheckAsync(),
        ["fixCheck"] = (c, m) => c.FixCheckAsync(Id(m)),
        ["learnProject"] = (c, _) => c.LearnProjectAsync(),
        ["commitMessage"] = (c, _) => c.CommitMessageAsync(),
        ["prDescription"] = (c, _) => c.PullRequestAsync(),

        // The proposal
        ["diff"] = (c, m) => c.Proposals.ShowDiffAsync(Id(m)),
        ["showInFile"] = (c, m) => c.Proposals.ShowInFileAsync(Id(m)),
        ["apply"] = (c, m) => c.Proposals.ApplyAsync(Id(m)),
        ["discard"] = (c, m) => c.Proposals.DiscardAsync(Id(m)),
        ["applyAll"] = (c, _) => c.Proposals.ApplyAllAsync(),
        ["discardAll"] = (c, _) => c.Proposals.DiscardAllAsync(),
        ["reviewProposal"] = (c, _) => c.ReviewProposalAsync(),
        ["undoRound"] = (c, m) => c.Proposals.UndoRoundAsync(Id(m)),

        // The conversations
        ["newConversation"] = (c, _) => c.NewConversationAsync(),
        ["deleteConversation"] = (c, _) => c.DeleteConversationAsync(),
        ["clearHistory"] = (c, _) => c.ClearHistoryAsync(),
        ["conversations"] = (c, _) => c.PickConversationAsync(),
        ["openConversation"] = (c, m) => c.Conversations.OpenAsync(Id(m)),
        ["searchHistory"] = (c, _) => c.SearchHistoryAsync(),
        ["exportConversation"] = (c, _) => c.ExportConversationAsync(),

        // The full tasks, that run on the server
        ["cancelJob"] = (c, _) => c.GuardAsync(c.Jobs.CancelAsync),
        ["downloadJob"] = (c, _) => c.Jobs.DownloadAsync(),
        ["listJobs"] = (c, _) => c.Jobs.ListAsync(),
        ["followJob"] = (c, m) =>
        {
            c.Jobs.List = null;
            if (!c.History.All.Any(e => e.Kind == "job" && e.Job == Id(m)))
            {
                c.History.Add(new Entry { Role = "assistant", Kind = "job", Job = Id(m), Prompt = Text(m, "prompt") });
            }
            return c.Jobs.WatchAsync(Id(m));
        },

        // The other pages
        ["page"] = (c, m) => c.Pages.ShowAsync(Text(m, "page")),
        ["deleteTeam"] = (c, m) => c.Pages.DeleteAsync(Text(m, "kind"), Text(m, "name")),
        ["usage"] = (c, m) => c.Pages.SetUsageAsync(Text(m, "from"), Text(m, "to"), On(m, "everybody")),
        ["saveUsage"] = (c, _) => c.Pages.SaveUsageAsync(),
    };

    /// <summary>Does what the panel asks. The result, if any, is a message for it.</summary>
    public static async Task<object?> HandleAsync(Controller controller, JObject message)
    {
        switch (Text(message, "type"))
        {
            case "mention":
                return new { type = "mentions", seq = message["seq"], items = await controller.Context.SuggestAsync(Text(message, "query")) };
            case "saveTeam":
                var saved = await controller.Pages.SaveAsync(
                    Text(message, "kind"), Text(message, "name"), Text(message, "text"), Text(message, "mode"), On(message, "here"), On(message, "isNew"));
                return saved ? new { type = "teamSaved" } : null;
            case var type:
                if (Actions.TryGetValue(type, out var action))
                {
                    await action(controller, message);
                }
                return null;
        }
    }

    private static Func<Controller, JObject, Task> Do(Action<Controller, JObject> action) => (controller, message) =>
    {
        action(controller, message);
        return Task.CompletedTask;
    };

    /// <summary>Something that is only turned on or off.</summary>
    private static Func<Controller, JObject, Task> Switch(Action<Controller, bool> set) => Do((controller, message) =>
    {
        set(controller, On(message));
        controller.Notify();
    });

    private static string Id(JObject message) => Text(message, "id");

    private static string Text(JObject message, string name) => message[name] is JValue { Value: not null } value ? value.ToString() : "";

    private static bool On(JObject message, string name = "value") => message[name] is JValue { Value: true };

    private static IEnumerable<string> DroppedPaths(JArray? uris) =>
        (uris ?? []).Select(u => ((string?)u ?? "").Trim())
            .Select(u => Uri.TryCreate(u, UriKind.Absolute, out var uri) && uri.IsFile ? uri.LocalPath : "")
            .Where(p => p.Length > 0 && !p.StartsWith(@"\\", StringComparison.Ordinal));
}
