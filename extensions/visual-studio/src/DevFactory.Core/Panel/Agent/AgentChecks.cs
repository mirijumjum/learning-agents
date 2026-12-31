using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace DevFactory.Core;

/// <summary>Which checks and tests the agent runs for what it changed in a copy.</summary>
internal static class AgentChecks
{
    /// <summary>How to run only the tests of what changed in a copy, unless the developer always wants all of them (<paramref name="related"/> is false).</summary>
    public static Func<IReadOnlyList<string>, Task<string?>>? Narrower(WorkCopy copy, IReadOnlyList<ProjectPart> parts, bool related) => !related ? null : async changed =>
    {
        var files = (await Repository.FilesAsync(copy.Folder, CancellationToken.None)).Select(f => f.Path).ToList();
        var narrowed = false;
        var checks = Check.PartsWith(parts, changed).Select(part =>
        {
            string Within(string file) => part.Folder.Length > 0 ? $"{part.Folder}/{file}" : file;
            var tests = RelatedTests.Find(Check.FilesIn(changed, part), Check.FilesIn(files, part), file => copy.Read(Within(file)));
            var command = RelatedTests.Narrow(part.Command, tests, TestScript(copy.Read(Within("package.json"))));
            narrowed |= command is not null;
            return part with { Command = command ?? part.Command };
        }).ToList();
        return narrowed ? Check.Join(checks) : null;
    };

    /// <summary>How to run only some tests of a copy.</summary>
    public static Func<IReadOnlyList<string>, string, string?> OnlyTests(WorkCopy copy, IReadOnlyList<ProjectPart> parts) => (files, name) => Check.Join(
        (files.Count > 0 ? Check.PartsWith(parts, files) : parts)
            .Select(part => (Part: part, Command: RelatedTests.Command(
                part.Command, Check.FilesIn(files, part), name, TestScript(copy.Read(part.Folder.Length > 0 ? $"{part.Folder}/package.json" : "package.json")))))
            .Where(p => p.Command is not null).Select(p => p.Part with { Command = p.Command! }).ToList());

    /// <summary>The "test" of a package.json.</summary>
    private static string TestScript(string? json)
    {
        try
        {
            return JObject.Parse(json ?? "{}")["scripts"]?["test"]?.ToString() ?? "";
        }
        catch (JsonException)
        {
            return ""; // it is broken: only the whole check can say so
        }
    }

    /// <summary>The check of the projects that something changed in.</summary>
    public static Func<IReadOnlyList<string>, string?> Of(IReadOnlyList<ProjectPart> parts) => changed => Check.Join(Check.PartsWith(parts, changed));
}
