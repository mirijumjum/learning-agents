using System.Text.Json;

namespace DevFactory.Core;

/// <summary>The extension's own settings, per Windows user. Holds no secret.</summary>
public sealed class ClientSettings
{
    public string ServerUrl { get; set; } = "http://localhost:8080";

    public bool RememberSignIn { get; set; } = true;

    public string Languages { get; set; } = "en";

    public static string DefaultPath =>
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "DevFactory", "settings.json");

    public static ClientSettings Load(string? path = null)
    {
        path ??= DefaultPath;
        try
        {
            var settings = File.Exists(path) ? JsonSerializer.Deserialize<ClientSettings>(File.ReadAllText(path)) : null;
            settings ??= new ClientSettings();
            if (Environment.GetEnvironmentVariable("DEVFACTORY_URL") is { Length: > 0 } url && !File.Exists(path))
            {
                settings.ServerUrl = url;
            }
            return settings;
        }
        catch (JsonException)
        {
            return new ClientSettings();
        }
    }

    public void Save(string? path = null)
    {
        path ??= DefaultPath;
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        File.WriteAllText(path, JsonSerializer.Serialize(this, new JsonSerializerOptions { WriteIndented = true }));
    }

    public IReadOnlyList<string> LanguageList() =>
        Languages.Split([',', ' ', ';'], StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
}
