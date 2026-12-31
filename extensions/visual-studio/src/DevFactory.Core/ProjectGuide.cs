using System.Text;
using System.Text.RegularExpressions;
using Newtonsoft.Json;

namespace DevFactory.Core;

/// <param name="Secrets">Left out because they may hold secrets: nobody is asked file by file in a reading this large.</param>
/// <param name="Other">Not text, empty or too large.</param>
public sealed record SkippedFiles(IReadOnlyList<string> Secrets, int Generated, int Other);

/// <param name="Folder">"" is the root of the repository.</param>
public sealed record GuideArea(string Folder, IReadOnlyList<string> Paths);

public sealed record IndexedArea(string Folder, string Fingerprint, IReadOnlyList<string> Files);

/// <param name="Demo">Written by the demo: example text, never sent to a model.</param>
/// <param name="Complete">False while a reading is unfinished: the overview is missing or older than the notes.</param>
public sealed record GuideIndex(int Format, bool Demo, string Updated, bool Complete, IReadOnlyList<IndexedArea> Areas);

/// <summary>One request to the model: about how many tokens go in and come out.</summary>
public sealed record ReadCost(int Input, int Output);

public sealed record PlannedArea(GuideArea Area, IReadOnlyList<ReadCost> Reads);

/// <param name="Areas">All the areas of the repository; <paramref name="Pending"/>, the ones to read now.</param>
/// <param name="Gone">The notes there are, of areas that no longer exist.</param>
/// <param name="UpToDate">Nothing to do.</param>
public sealed record GuidePlan(
    string Root, int ReadLimit, bool Demo, int Files, IReadOnlyList<GuideArea> Areas, IReadOnlyList<PlannedArea> Pending, ReadCost Overview,
    IReadOnlyList<string> Gone, SkippedFiles Skipped, bool UpToDate);

/// <summary>Tokens per second a kind of server reads and writes, until this one has been measured.</summary>
/// <param name="Wait">Seconds before it starts.</param>
/// <param name="Parallel">Requests at the same time (others use the server too).</param>
public sealed record ReadSpeed(double Read, double Write, double Wait, int Parallel)
{
    public static ReadSpeed Of(string mode) => mode == "local" ? new(400, 25, 1, 1) : new(4000, 60, 3, 2);

    public double Seconds(ReadCost cost) => Wait + (cost.Input / Read) + (cost.Output / Write);
}

/// <summary>How far a server is from the expected figures, measured in its earlier readings (1 = as expected).</summary>
public sealed record MeasuredSpeed(double Tokens, double Seconds);

public sealed record ReadEstimate(double Tokens, double SecondsFrom, double SecondsTo, bool Measured);

/// <summary>
/// The project guide: notes about the whole repository, kept in its .patogramer folder, that go with every message
/// so the model knows the project. The code is read by areas (folders): each has its own notes and a fingerprint of
/// its code, so a later reading only goes through the areas that changed. The format is the VS Code extension's:
/// overview.md (what the project is), areas/&lt;folder&gt;.md and root.md (the notes), index.json (files and fingerprints).
/// </summary>
public static class ProjectGuide
{
    public const string OverviewFile = Workspace.GuideFolder + "/overview.md";
    private const string IndexFile = Workspace.GuideFolder + "/index.json";
    internal const int Format = 1;

    /// <summary>A folder smaller than this part of a reading does not get notes of its own: it goes with its parent's files.</summary>
    private const double Small = 1 / 6.0;
    private const double CharsPerToken = 3.5; // code, on average
    private const int Instructions = 500;
    private const int OverviewOutput = 1500;

    /// <summary>The most guide sent with a message (about 4,500 tokens).</summary>
    private const int MaxText = 16_000;

    internal const string Header = "<!-- Written by Patogramer when it read the repository. It is written again when the code changes: edits here are lost. -->";

    /// <summary>Documents that can pass for text: they start with some.</summary>
    private static readonly Regex Document = new(@"\.(pdf|ps|eps|ai|rtf|ipynb|drawio|excalidraw)$", RegexOptions.IgnoreCase);
    private static readonly Regex BadFolder = new(@"[\\:]|(^|/)\.{0,2}(/|$)");

    // --- What is read --------------------------------------------------------------------------------------
    /// <summary>The files of the repository worth reading: what Git does not ignore, without secrets, binaries or generated files.</summary>
    public static async Task<(List<RepositoryFile> Files, SkippedFiles Skipped)> ListAsync(string root, CancellationToken ct)
    {
        var all = await Repository.FilesAsync(root, ct);
        return await Task.Run(() =>
        {
            var files = new List<RepositoryFile>();
            var secrets = new List<string>();
            int generated = 0, other = 0;
            foreach (var file in all)
            {
                ct.ThrowIfCancellationRequested();
                if (Repository.IsSecret(file.Path))
                {
                    secrets.Add(file.Path);
                }
                else if (Repository.IsGenerated(file.Path))
                {
                    generated++;
                }
                else if (file.Size == 0 || file.Size > Workspace.MaxFileBytes || Document.IsMatch(file.Path) || !Workspace.IsText(Path.Combine(root, file.Path)))
                {
                    other++;
                }
                else
                {
                    files.Add(file);
                }
            }
            return (files, new SkippedFiles(secrets, generated, other));
        }, ct);
    }

    /// <summary>Splits the repository into areas: a folder that can be read at once is one; a larger one is split by its subfolders.</summary>
    public static List<GuideArea> SplitAreas(IReadOnlyList<RepositoryFile> files, int readLimit)
    {
        IEnumerable<GuideArea> Split(string folder, List<RepositoryFile> inside)
        {
            if (inside.Sum(f => f.Size) <= readLimit)
            {
                return [new GuideArea(folder, inside.Select(f => f.Path).ToList())];
            }
            var start = folder.Length > 0 ? folder.Length + 1 : 0;
            var own = inside.Where(f => f.Path.IndexOf('/', start) < 0).Select(f => f.Path).ToList();
            var areas = new List<GuideArea>();
            foreach (var child in inside.Where(f => f.Path.IndexOf('/', start) >= 0).GroupBy(f => f.Path.Substring(0, f.Path.IndexOf('/', start))))
            {
                if (child.Sum(f => f.Size) < readLimit * Small)
                {
                    own.AddRange(child.Select(f => f.Path));
                }
                else
                {
                    areas.AddRange(Split(child.Key, child.ToList()));
                }
            }
            own.Sort(StringComparer.Ordinal);
            return own.Count > 0 ? areas.Prepend(new GuideArea(folder, own)) : areas;
        }
        return files.Count > 0 ? Split("", files.ToList()).ToList() : [];
    }

    /// <summary>Where the notes of an area are kept.</summary>
    public static string AreaFile(string folder) => folder.Length > 0 ? $"{Workspace.GuideFolder}/areas/{folder}.md" : $"{Workspace.GuideFolder}/root.md";

    /// <summary>Cuts a text into pieces of at most <paramref name="limit"/> characters, at the end of a line when there is one.</summary>
    private static List<string> Pieces(string text, int limit)
    {
        var parts = new List<string>();
        var at = 0;
        while (text.Length - at > limit)
        {
            var line = text.LastIndexOf('\n', at + limit - 1, limit) + 1 - at;
            var size = line > limit / 2 ? line : limit;
            parts.Add(text.Substring(at, size));
            at += size;
        }
        parts.Add(text.Substring(at));
        return parts;
    }

    /// <summary>The files of an area in as few requests as fit: at most <paramref name="limit"/> characters each. A longer file is sent in parts.</summary>
    public static List<List<SourceFile>> PackReads(IReadOnlyList<SourceFile> files, int limit)
    {
        var reads = new List<List<SourceFile>>();
        var current = new List<SourceFile>();
        var used = 0;
        foreach (var file in files)
        {
            var parts = Pieces(file.Content, Math.Max(1000, limit - file.Path.Length - 80)); // the path and the marks around the content
            for (var i = 0; i < parts.Count; i++)
            {
                var part = new SourceFile(file.Path, parts.Count > 1 ? $"(part {i + 1} of {parts.Count} of this file)\n{parts[i]}" : parts[i]);
                var size = part.Content.Length + part.Path.Length;
                // Two parts of a file never go in the same request: the server takes each path once.
                if (current.Count > 0 && (used + size > limit || current.Count >= Workspace.MaxFiles || i > 0))
                {
                    reads.Add(current);
                    current = [];
                    used = 0;
                }
                current.Add(part);
                used += size;
            }
        }
        if (current.Count > 0)
        {
            reads.Add(current);
        }
        return reads;
    }

    /// <summary>The files of an area as they are on disk now, and their fingerprint. One with a private key, or that is not text, is left out.</summary>
    public static (List<SourceFile> Files, string Fingerprint) ReadArea(string root, GuideArea area)
    {
        var files = new List<SourceFile>();
        foreach (var relative in area.Paths)
        {
            // Null: gone meanwhile, or not text.
            if (OldEncoding.ReadFile(Path.Combine(root, relative)) is { } content && !Repository.HasPrivateKey(content))
            {
                files.Add(new SourceFile(relative, Workspace.Normalize(content)));
            }
        }
        return (files, Fingerprint(string.Join("\n", files.Select(f => $"{f.Path}\0{Fingerprint(f.Content)}"))));
    }

    /// <summary>As the VS Code extension writes it: both use the same index.</summary>
    private static string Fingerprint(string text) => Workspace.Hash(text).ToLowerInvariant();

    // --- The guide on disk -----------------------------------------------------------------------------------
    public static DateTime IndexTime(string root)
    {
        var info = new FileInfo(Path.Combine(root, Workspace.GuideFolder, "index.json"));
        return info.Exists ? info.LastWriteTimeUtc : default;
    }

    /// <summary>The index, if there is one this version understands. Anybody can edit it, so nothing in it is taken for granted.</summary>
    public static GuideIndex? LoadIndex(string root)
    {
        try
        {
            var raw = JsonConvert.DeserializeObject<GuideIndex>(File.ReadAllText(Workspace.ToFull(root, IndexFile)), Json.Panel);
            return raw is not { Format: Format, Areas: not null } ? null : raw with
            {
                Updated = raw.Updated ?? "",
                Areas = raw.Areas.Where(a => a is { Folder: not null, Fingerprint: not null, Files: not null }
                    && !BadFolder.IsMatch(a.Folder.Length > 0 ? a.Folder : "root") && a.Files.All(f => f is not null)).ToList(),
            };
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or JsonException or InvalidOperationException)
        {
            return null;
        }
    }

    /// <summary>Reads a file of the guide, without the line that says who wrote it.</summary>
    public static string? ReadNotes(string root, string relative)
    {
        try
        {
            return Regex.Replace(Workspace.Normalize(File.ReadAllText(Workspace.ToFull(root, relative))), @"^<!--.*?-->\s*", "", RegexOptions.Singleline).Trim();
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or InvalidOperationException)
        {
            return null;
        }
    }

    internal static void Write(string root, string relative, string text)
    {
        var full = Workspace.ToFull(root, relative); // refuses links and anything outside the repository
        Directory.CreateDirectory(Path.GetDirectoryName(full)!);
        File.WriteAllText(full, text, new UTF8Encoding(false));
    }

    internal static void Delete(string root, string relative)
    {
        var full = Workspace.ToFull(root, relative);
        if (File.Exists(full))
        {
            File.Delete(full);
        }
    }

    internal static void SaveIndex(string root, GuideIndex index)
    {
        var sorted = index with { Areas = index.Areas.OrderBy(a => a.Folder, StringComparer.Ordinal).ToList() };
        Write(root, IndexFile, Workspace.Normalize(JsonConvert.SerializeObject(sorted, Formatting.Indented, Json.Panel)) + "\n");
    }

    // --- The plan and its estimate -----------------------------------------------------------------------------
    internal static ReadCost CostOf(IReadOnlyList<SourceFile> files) => new(
        Instructions + (int)Math.Ceiling(files.Sum(f => f.Content.Length + f.Path.Length + 40) / CharsPerToken), Math.Min(300 + (70 * files.Count), 2000));

    /// <summary>Looks at the whole repository and decides what has to be read, without sending anything.</summary>
    public static async Task<GuidePlan> PlanAsync(string root, int readLimit, bool demo, CancellationToken ct)
    {
        var (files, skipped) = await ListAsync(root, ct);
        return await Task.Run(() =>
        {
            var areas = SplitAreas(files, readLimit);
            var index = LoadIndex(root);
            var known = new Dictionary<string, string>(StringComparer.Ordinal);
            foreach (var area in index?.Demo == demo ? index.Areas : [])
            {
                known[area.Folder] = area.Fingerprint;
            }
            var pending = new List<PlannedArea>();
            foreach (var area in areas)
            {
                ct.ThrowIfCancellationRequested();
                var (now, fingerprint) = ReadArea(root, area);
                if (!known.TryGetValue(area.Folder, out var before) || before != fingerprint || ReadNotes(root, AreaFile(area.Folder)) is null)
                {
                    pending.Add(new PlannedArea(area, PackReads(now, readLimit).Select(CostOf).ToList()));
                }
            }
            var gone = (index?.Areas ?? []).Select(a => a.Folder).Except(areas.Select(a => a.Folder)).ToList();
            var notes = (areas.Count * 2500) + 6000; // characters of notes per area, about, and the README and the like
            var overview = new ReadCost(Instructions + (int)Math.Ceiling(Math.Min(readLimit, notes) / CharsPerToken), OverviewOutput);
            var done = pending.Count == 0 && gone.Count == 0 && index?.Complete == true && ReadNotes(root, OverviewFile) is not null;
            return new GuidePlan(root, readLimit, demo, files.Count, areas, pending, overview, gone, skipped, done);
        }, ct);
    }

    /// <summary>A range the first time with a server; one figure when it has been measured.</summary>
    public static ReadEstimate Estimate(GuidePlan plan, ReadSpeed speed, MeasuredSpeed? measured)
    {
        if (plan.UpToDate)
        {
            return new ReadEstimate(0, 0, 0, measured is not null);
        }
        var reads = plan.Pending.SelectMany(a => a.Reads).ToList();
        var times = reads.Select(speed.Seconds).ToList();
        var seconds = (Math.Max(times.Sum() / speed.Parallel, times.DefaultIfEmpty(0).Max()) + speed.Seconds(plan.Overview)) * (measured?.Seconds ?? 1);
        var tokens = reads.Append(plan.Overview).Sum(r => (double)r.Input + r.Output) * (measured?.Tokens ?? 1);
        return measured is not null ? new ReadEstimate(tokens, seconds, seconds, true) : new ReadEstimate(tokens, seconds / 2, seconds * 2.5, false);
    }

    internal static string Clip(string text, double max) => text.Length > max ? $"{text.Substring(0, (int)max)}\n(cut)" : text;

    // --- Using it --------------------------------------------------------------------------------------------------
    /// <summary>
    /// The part of the guide for one message: the overview, the notes of the areas of the files sent and then those
    /// that talk about what is asked, as many as fit.
    /// </summary>
    public static string TextFor(string root, GuideIndex index, string question, IReadOnlyList<string> sent, int limit = MaxText)
    {
        var parts = new List<string>();
        if (ReadNotes(root, OverviewFile) is { Length: > 0 } overview)
        {
            parts.Add(Clip(overview, limit / 2));
        }
        var left = limit - parts.Sum(p => p.Length);
        // Words that may be in the notes: names and terms, not the small words of a sentence.
        var wanted = Regex.Matches(question.ToLowerInvariant(), @"[\p{L}_][\p{L}\p{N}_]{3,}").Cast<Match>().Select(m => m.Value).Distinct().Take(60).ToList();
        var ranked = index.Areas.Select(area =>
            {
                var notes = ReadNotes(root, AreaFile(area.Folder)) ?? "";
                var lower = notes.ToLowerInvariant();
                return (Notes: notes, Own: sent.Count(area.Files.Contains), Hits: wanted.Count(lower.Contains));
            })
            .Where(a => a.Notes.Length > 0 && (a.Own > 0 || a.Hits > 0))
            .OrderByDescending(a => a.Own).ThenByDescending(a => a.Hits);
        foreach (var (notes, _, _) in ranked)
        {
            if (left < 1000)
            {
                break;
            }
            var text = Clip(notes, left - 20);
            parts.Add(text);
            left -= text.Length + 10;
        }
        return string.Join("\n\n---\n\n", parts);
    }

    /// <summary>Seconds in words, rounded as people say them: "40 s", "12 min", "2 h 10 min".</summary>
    public static string Duration(double seconds)
    {
        if (seconds < 55)
        {
            return T("{0} s", (int)Math.Max(5, Math.Ceiling(seconds / 5) * 5));
        }
        var minutes = (int)Math.Max(1, Math.Round(seconds / 60, MidpointRounding.AwayFromZero));
        if (minutes < 60)
        {
            return T("{0} min", minutes);
        }
        var rounded = (int)Math.Round(minutes / 5.0, MidpointRounding.AwayFromZero) * 5;
        return rounded % 60 > 0 ? T("{0} h {1} min", rounded / 60, rounded % 60) : T("{0} h", rounded / 60);
    }
}
