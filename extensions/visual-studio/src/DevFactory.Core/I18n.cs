using System.Reflection;
using System.Text.RegularExpressions;
using Newtonsoft.Json;

namespace DevFactory.Core;

/// <summary>
/// Messages are written in English in the code. A bundle maps each one to another language: the one of the
/// VS Code extension, plus the messages only this extension has.
/// </summary>
public static class I18n
{
    private static readonly Regex Placeholder = new(@"\{(\d+)\}");

    public static string Language { get; private set; } = "en";

    public static IReadOnlyDictionary<string, string> Bundle { get; private set; } = new Dictionary<string, string>();

    /// <summary>"auto" follows Visual Studio's display language (es, es-ES, es-419... are Spanish).</summary>
    public static string Pick(string? setting, string displayLanguage) =>
        setting is "en" or "es" ? setting : displayLanguage.StartsWith("es", StringComparison.OrdinalIgnoreCase) ? "es" : "en";

    public static void Use(string language)
    {
        Language = language;
        Bundle = language == "es" ? Load("bundle.es.json", "visual-studio.es.json") : new Dictionary<string, string>();
    }

    /// <summary>The message in the current language, with {0}, {1}... replaced by <paramref name="args"/>.</summary>
    public static string T(string message, params object[] args)
    {
        var text = Bundle.TryGetValue(message, out var translated) ? translated : message;
        return Placeholder.Replace(text, match =>
        {
            var index = int.Parse(match.Groups[1].Value);
            return index < args.Length ? Convert.ToString(args[index]) ?? "" : match.Value;
        });
    }

    public static Dictionary<string, string> Load(params string[] resources)
    {
        var all = new Dictionary<string, string>();
        foreach (var name in resources)
        {
            using var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream(name)!;
            using var reader = new StreamReader(stream);
            foreach (var pair in JsonConvert.DeserializeObject<Dictionary<string, string>>(reader.ReadToEnd())!)
            {
                all[pair.Key] = pair.Value;
            }
        }
        return all;
    }
}
