using Newtonsoft.Json;

namespace DevFactory.Core;

/// <summary>The extension's own settings, per Windows user (Tools > Options > Patogramer). Holds no secret.</summary>
public sealed class ClientSettings
{
    public string ServerUrl { get; set; } = "http://localhost:8080";

    public bool DemoMode { get; set; }

    /// <summary>review (in the file, change by change), auto (accept everything) or diff (only list them).</summary>
    public string ProposalMode { get; set; } = "review";

    /// <summary>auto, en or es.</summary>
    public string Language { get; set; } = "auto";

    public bool RememberSignIn { get; set; } = true;

    public bool SaveAfterApply { get; set; }

    public bool SendProblems { get; set; } = true;

    /// <summary>Replace the passwords and keys written in the code before it is sent.</summary>
    public bool HideSecrets { get; set; } = true;

    public bool IncludeRelatedFiles { get; set; } = true;

    public string CheckCommand { get; set; } = "";

    /// <summary>Writes the tables of the project's database, for the model to look at them.</summary>
    public string DatabaseSchemaCommand { get; set; } = "";

    public bool CheckAfterApply { get; set; }

    /// <summary>Send with every message what Patogramer knows about the whole project, once it has read it.</summary>
    public bool IncludeProjectGuide { get; set; } = true;

    /// <summary>The model may search and read the project by itself.</summary>
    public bool ExploreProject { get; set; } = true;

    /// <summary>ask (the agent needs a yes for each change and command) or auto.</summary>
    public string AgentPermissions { get; set; } = "ask";

    /// <summary>The agent shows its plan, and waits for a yes, before changing anything.</summary>
    public bool AgentPlan { get; set; } = true;

    /// <summary>Before it finishes, the agent reviews its own changes and fixes what it finds.</summary>
    public bool AgentReview { get; set; } = true;

    /// <summary>To fix a bug, the agent first writes a test that shows it, and Patogramer checks that it does.</summary>
    public bool AgentTestFirst { get; set; } = true;

    /// <summary>The image of the container where the commands of the agent run. Empty: in this computer.</summary>
    public string AgentContainer { get; set; } = "";

    /// <summary>The commands of the agent have network inside its container.</summary>
    public bool AgentContainerNetwork { get; set; }

    [JsonIgnore]
    public Container? Container => AgentContainer.Length > 0 ? new Container(AgentContainer, AgentContainerNetwork) : null;

    /// <summary>In large changes, the agent may give parts to helpers that write at the same time.</summary>
    public bool AgentHelpers { get; set; }

    /// <summary>With two models, the powerful one plans and reviews, and the fast one searches and does what is simple.</summary>
    public bool AgentMixModels { get; set; } = true;

    /// <summary>Which model works for the agent when the server has two: strong or fast. The chat has its own.</summary>
    public string AgentModel { get; set; } = "strong";

    /// <summary>How many tasks of the agent run at the same time; the others wait in a queue.</summary>
    public int AgentsAtOnce { get; set; } = 1;

    /// <summary>Show the first steps to who has just installed the extension.</summary>
    public bool FirstSteps { get; set; } = true;

    /// <summary>Buttons above the functions: cursor (only the one with the caret), all or off.</summary>
    public string FunctionButtons { get; set; } = "cursor";

    /// <summary>What to offer when the build fails: panel (buttons in it), notice (also a notice) or off.</summary>
    public string FailureHelp { get; set; } = "panel";

    /// <summary>A notice of the system when the agent finishes or needs the developer, and they are in another window.</summary>
    public bool SystemNotices { get; set; } = true;

    /// <summary>Suggest code while typing. It asks the model very often.</summary>
    public bool Completions { get; set; }

    /// <summary>To suggest code, send also pieces of the files that the open one uses, and the latest edits.</summary>
    public bool CompletionsContext { get; set; } = true;

    /// <summary>The extensions without suggestions while typing: ".md .txt".</summary>
    public string CompletionsOffFor { get; set; } = "";

    /// <summary>When something is changed, show where else in the file it should change.</summary>
    public bool NextEdits { get; set; } = true;

    /// <summary>In a proposal, the delicate files go first and the trivial ones last.</summary>
    public bool RiskFirst { get; set; } = true;

    /// <summary>Offer to write down as a rule what the developer always corrects.</summary>
    public bool LearnCorrections { get; set; } = true;

    /// <summary>While it works, the agent runs only the tests of what it has changed, and all of them at the end.</summary>
    public bool AgentRelatedTests { get; set; } = true;

    /// <summary>Which model answers when the server has two: strong or fast.</summary>
    public string Model { get; set; } = "strong";

    public int AgentMaxRounds { get; set; } = 60;

    public int AgentMaxTokens { get; set; } = 2_000_000;

    /// <summary>MCP servers whose tools the agent may use, by name, as JSON.</summary>
    public string McpServers { get; set; } = "";

    /// <summary>Where it was read from.</summary>
    [JsonIgnore]
    public string FilePath { get; private set; } = DefaultPath;

    /// <summary>Someone saved them (the options page or the panel).</summary>
    public event Action? Saved;

    public static string DefaultPath =>
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "DevFactory", "settings.json");

    public static ClientSettings Load(string? path = null)
    {
        path ??= DefaultPath;
        ClientSettings? settings = null;
        try
        {
            settings = File.Exists(path) ? JsonConvert.DeserializeObject<ClientSettings>(File.ReadAllText(path)) : null;
        }
        catch (Exception ex) when (ex is JsonException or IOException or UnauthorizedAccessException)
        {
            // unreadable: the defaults
        }
        settings ??= new ClientSettings();
        if (!File.Exists(path) && Environment.GetEnvironmentVariable("DEVFACTORY_URL") is { Length: > 0 } url)
        {
            settings.ServerUrl = url;
        }
        settings.FilePath = path;
        settings.Clean();
        return settings;
    }

    public void Save()
    {
        Clean();
        Directory.CreateDirectory(Path.GetDirectoryName(FilePath)!);
        File.WriteAllText(FilePath, JsonConvert.SerializeObject(this, Formatting.Indented));
        Saved?.Invoke();
    }

    public IReadOnlyList<string> CompletionsOffList() => CompletionsOffFor.Split([',', ' ', ';'], StringSplitOptions.RemoveEmptyEntries)
        .Select(e => $".{e.TrimStart('*', '.').ToLowerInvariant()}").Distinct().ToList();

    public bool CompletionsOffIn(string path) => CompletionsOffList().Contains(Path.GetExtension(path).ToLowerInvariant());

    public static string CleanMode(string? mode) => mode is "auto" or "diff" ? mode : "review";

    public static string CleanAutonomy(string? value) => value == "auto" ? "auto" : "ask";

    public static string CleanModel(string? value) => value == "fast" ? "fast" : "strong";

    public static string CleanFunctionButtons(string? value) => value is "all" or "off" ? value : "cursor";

    public static string CleanFailureHelp(string? value) => value is "notice" or "off" ? value : "panel";

    /// <summary>The MCP servers; throws if they are not written properly.</summary>
    public IReadOnlyDictionary<string, McpSettings> McpServerList()
    {
        try
        {
            return McpServers.Length == 0 ? new Dictionary<string, McpSettings>() : JsonConvert.DeserializeObject<Dictionary<string, McpSettings>>(McpServers) ?? [];
        }
        catch (JsonException ex)
        {
            throw new InvalidOperationException(T("The MCP servers in the options are not valid JSON: {0}", ex.Message));
        }
    }

    private void Clean()
    {
        ServerUrl = (ServerUrl ?? "").Trim();
        ProposalMode = CleanMode(ProposalMode);
        Language = Language is "en" or "es" ? Language : "auto";
        CompletionsOffFor = (CompletionsOffFor ?? "").Trim();
        CheckCommand = (CheckCommand ?? "").Trim();
        DatabaseSchemaCommand = (DatabaseSchemaCommand ?? "").Trim();
        AgentContainer = (AgentContainer ?? "").Trim();
        AgentPermissions = CleanAutonomy(AgentPermissions);
        Model = CleanModel(Model);
        AgentModel = CleanModel(AgentModel);
        FunctionButtons = CleanFunctionButtons(FunctionButtons);
        FailureHelp = CleanFailureHelp(FailureHelp);
        AgentMaxRounds = Math.Max(1, AgentMaxRounds);
        AgentMaxTokens = Math.Max(1000, AgentMaxTokens);
        AgentsAtOnce = Math.Min(4, Math.Max(1, AgentsAtOnce));
        McpServers = (McpServers ?? "").Trim();
    }
}
