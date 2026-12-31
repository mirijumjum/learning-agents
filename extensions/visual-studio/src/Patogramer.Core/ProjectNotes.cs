using System.Text;
using System.Text.RegularExpressions;

namespace Patogramer.Core;

/// <summary>
/// Lasting facts about the project that the agent wrote down ("here we use xUnit"), one per line. They go with every
/// message. They are kept in the repository, so the team shares them and can edit them.
/// </summary>
public static class ProjectNotes
{
    public const string Relative = Workspace.GuideFolder + "/notes.md";
    private const string Title = "# What Patogramer should remember about this project";
    private const int MaxNotes = 8000;
    private static readonly UTF8Encoding Plain = new(false);

    private static string PathOf(string root) => Path.Combine(root, Workspace.GuideFolder, "notes.md");

    public static string Read(string root)
    {
        try
        {
            var text = Workspace.Normalize(File.ReadAllText(PathOf(root), Plain));
            return (text.Length > MaxNotes ? text.Substring(0, MaxNotes) : text).Trim();
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return "";
        }
    }

    /// <summary>Adds a note, unless it is already there.</summary>
    public static void Add(string root, string note)
    {
        var text = Regex.Replace(note, @"\s+", " ").Trim();
        var line = $"- {(text.Length > 500 ? text.Substring(0, 500) : text)}";
        var full = EnsureFile(root);
        var before = Workspace.Normalize(File.ReadAllText(full, Plain)).TrimEnd();
        if (!before.Split('\n').Contains(line))
        {
            File.WriteAllText(full, $"{before}{(before.EndsWith(Title, StringComparison.Ordinal) ? "\n\n" : "\n")}{line}\n", Plain);
        }
    }

    /// <summary>The file, made if it is not there, for the developer to edit.</summary>
    public static string EnsureFile(string root)
    {
        var full = Workspace.ToFull(root, Relative);
        if (!File.Exists(full))
        {
            Directory.CreateDirectory(Path.GetDirectoryName(full)!);
            File.WriteAllText(full, $"{Title}\n\n", Plain);
        }
        return full;
    }
}
