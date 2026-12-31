using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;

namespace Patogramer.Core;

/// <summary>What the team shares, kept on the server: rules the models follow and commands that anyone can run with /name.</summary>
public static class Team
{
    private static readonly Regex Command = new(@"^/([a-z0-9][a-z0-9-]{0,39})(?:\s+([\s\S]*))?$");

    /// <summary>
    /// The message a command stands for, with what was typed after its name in the place of {input}. Null if it is not
    /// one of them: a message may start with "/", such as a route.
    /// </summary>
    public static (string Mode, string Text)? Expand(string text, IEnumerable<TeamItem> items)
    {
        var match = Command.Match(text.Trim());
        if (!match.Success || items.FirstOrDefault(i => i.Kind == "command" && i.Name == match.Groups[1].Value) is not { } command)
        {
            return null;
        }
        var typed = match.Groups[2].Value.Trim();
        return (command.Mode, command.Text.Contains("{input}")
            ? command.Text.Replace("{input}", typed)
            : string.Join("\n\n", new[] { command.Text, typed }.Where(t => t.Length > 0)));
    }

    /// <summary>The commands that may be used in a project.</summary>
    public static IReadOnlyList<TeamItem> CommandsFor(IEnumerable<TeamItem> items, string project) =>
        items.Where(i => i.Kind == "command" && (i.Project.Length == 0 || string.Equals(i.Project, project, StringComparison.OrdinalIgnoreCase))).ToList();

    /// <summary>A name as the server wants it: "Nuevo Endpoint" is "nuevo-endpoint".</summary>
    public static string CleanName(string name)
    {
        var letters = name.ToLowerInvariant().Normalize(NormalizationForm.FormD).Where(c => CharUnicodeInfo.GetUnicodeCategory(c) != UnicodeCategory.NonSpacingMark);
        var clean = Regex.Replace(string.Concat(letters), "[^a-z0-9]+", "-").Trim('-');
        return clean.Length > 40 ? clean.Substring(0, 40) : clean;
    }
}
