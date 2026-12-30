using System.Text;
using System.Text.RegularExpressions;
using Newtonsoft.Json;

namespace DevFactory.Core;

/// <summary>
/// What the agent was doing, kept on this computer after every step: if it stops (a limit, an error, Visual Studio
/// closed), it can go on from there instead of starting again.
/// </summary>
/// <param name="Task">What the developer wrote; <paramref name="Question"/>, what the model got with it.</param>
/// <param name="Files">The files that went with the message: they are read again.</param>
/// <param name="Active">The file the developer had open.</param>
/// <param name="Changes">What it had changed in its copy.</param>
/// <param name="Approved">The developer has said yes to the plan.</param>
/// <param name="Reviewed">It has reviewed its own changes.</param>
/// <param name="Back">The moments it can go back to.</param>
/// <param name="Memory">The summary that stands for the first steps, if they no longer fit.</param>
/// <param name="Unread">What the developer said while it worked and it had not read yet.</param>
public sealed record SavedRun(
    string Root, string Task, string Question, IReadOnlyList<string> Files, Selection? Selection, string? Guide, string? Active,
    IReadOnlyList<ToolStep> Steps, IReadOnlyList<WorkChange> Changes, IReadOnlyList<PlanStep> Plan, bool Approved,
    bool Reviewed = false, Checkpoints? Back = null, WorkSummary? Memory = null, IReadOnlyList<string>? Unread = null)
{
    /// <summary>The names of what it made that is not text: its content is not kept.</summary>
    public IReadOnlyList<string>? Documents { get; init; }
}

/// <summary>One file per item, in a folder of the extension's own data. The old ones are deleted.</summary>
public sealed class FileStore<T> where T : class
{
    private const int Version = 1;
    private readonly HashSet<string> ids = [];
    private readonly string folder;

    public FileStore(string folder, int keep, TimeSpan life)
    {
        this.folder = folder;
        try
        {
            var files = Directory.Exists(folder) ? new DirectoryInfo(folder).GetFiles("*.json").OrderByDescending(f => f.LastWriteTimeUtc).ToList() : [];
            for (var i = 0; i < files.Count; i++)
            {
                if (i < keep && DateTime.UtcNow - files[i].LastWriteTimeUtc < life)
                {
                    ids.Add(Path.GetFileNameWithoutExtension(files[i].Name));
                }
                else
                {
                    files[i].Delete();
                }
            }
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            // what cannot be read now is as if it were not there
        }
    }

    private static string Clean(string id) => Regex.Replace(id, @"[^\w-]", "_");

    private string FileOf(string id) => Path.Combine(folder, $"{Clean(id)}.json");

    public bool Has(string id) => ids.Contains(Clean(id));

    /// <summary>It is a help: if the disk is full, the work goes on without it.</summary>
    public void Save(string id, T item)
    {
        try
        {
            Files.WriteAtomic(FileOf(id), Encoding.UTF8.GetBytes(JsonConvert.SerializeObject(new Saved(Version, item), Json.Panel)));
            ids.Add(Clean(id));
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            Remove(id);
        }
    }

    public T? Load(string id)
    {
        try
        {
            return Has(id) && JsonConvert.DeserializeObject<Saved>(File.ReadAllText(FileOf(id)), Json.Panel) is { Version: Version } saved ? saved.Item : null;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or JsonException)
        {
            return null;
        }
    }

    public void Remove(string id)
    {
        ids.Remove(Clean(id));
        try
        {
            File.Delete(FileOf(id));
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            // it is deleted when it is old
        }
    }

    public void Clear() => ids.ToList().ForEach(Remove);

    private sealed record Saved(int Version, T Item);
}
