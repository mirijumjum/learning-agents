using Newtonsoft.Json;

namespace DevFactory.Core;

/// <summary>The extension's own settings, per Windows user (Tools > Options > DevFactory). Holds no secret.</summary>
public sealed class ClientSettings
{
    public string ServerUrl { get; set; } = "http://localhost:8080";

    public bool DemoMode { get; set; }

    /// <summary>review (in the file, change by change), auto (accept everything) or diff (only list them).</summary>
    public string ProposalMode { get; set; } = "review";

    /// <summary>auto, en or es.</summary>
    public string Language { get; set; } = "auto";

    public bool RememberSignIn { get; set; } = true;

    public string Languages { get; set; } = "en";

    public bool SaveAfterApply { get; set; }

    public bool SendProblems { get; set; } = true;

    public bool IncludeRelatedFiles { get; set; } = true;

    public string CheckCommand { get; set; } = "";

    public bool CheckAfterApply { get; set; }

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

    public IReadOnlyList<string> LanguageList() => Languages.Split([',', ' ', ';'], StringSplitOptions.RemoveEmptyEntries);

    public static string CleanMode(string? mode) => mode is "auto" or "diff" ? mode : "review";

    private void Clean()
    {
        ServerUrl = (ServerUrl ?? "").Trim();
        ProposalMode = CleanMode(ProposalMode);
        Language = Language is "en" or "es" ? Language : "auto";
        Languages ??= "en";
        CheckCommand = (CheckCommand ?? "").Trim();
    }
}
