using System.Reflection;
using System.Text.RegularExpressions;
using Newtonsoft.Json;

namespace Patogramer.Core;

/// <summary>
/// Messages are written in English in the code. A bundle maps each one to another language: the one of the
/// VS Code extension, plus the messages only this extension has.
/// </summary>
public static class I18n
{
    private static readonly Regex Placeholder = new(@"\{(\d+)\}");
    private static readonly Regex Ending = new(@"\((s|es|n)\)");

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
        var text = Agree(Bundle.TryGetValue(message, out var translated) ? translated : message, args);
        return Placeholder.Replace(text, match =>
        {
            var index = int.Parse(match.Groups[1].Value);
            return index < args.Length ? Convert.ToString(args[index]) ?? "" : match.Value;
        });
    }

    /// <summary>"{0} file(s)" is "1 file" or "2 files". The number is the one before the ending or, if there is none, the next one.</summary>
    private static string Agree(string text, object[] args) => Ending.Replace(text, match =>
    {
        var number = Placeholder.Matches(text.Substring(0, match.Index)).Cast<Match>().LastOrDefault() ?? Placeholder.Match(text, match.Index);
        if (!number.Success)
        {
            return match.Value;
        }
        var index = int.Parse(number.Groups[1].Value);
        return index < args.Length && Convert.ToString(args[index]) == "1" ? "" : match.Groups[1].Value;
    });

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
