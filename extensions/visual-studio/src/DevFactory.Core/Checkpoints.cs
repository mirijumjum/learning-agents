namespace DevFactory.Core;

/// <summary>A file the agent had changed. The texts are keys of <see cref="Checkpoints.Texts"/>; null: there is no file.</summary>
public sealed record PointFile(string Path, string? Before, string? After);

/// <param name="Label">What the agent had just done, for the developer.</param>
/// <param name="Steps">How many of the steps it had taken.</param>
public sealed record Point(string Label, int Steps, IReadOnlyList<PlanStep> Plan, IReadOnlyList<PointFile> Files);

/// <summary>
/// The moments of a task the agent can go back to: how its copy was after each step that changed something. Each text
/// is kept once, however many moments have it.
/// </summary>
public sealed class Checkpoints
{
    private const int MaxPoints = 40;

    public List<Point> Points { get; set; } = [];

    public Dictionary<string, string> Texts { get; set; } = [];

    private string? Keep(string? text)
    {
        if (text is null)
        {
            return null;
        }
        var key = Workspace.HexHash(text);
        Texts[key] = text;
        return key;
    }

    /// <summary>Adds a moment, unless the files are as in the latest one. True if it did.</summary>
    public bool Add(string label, int steps, IReadOnlyList<PlanStep> plan, IReadOnlyList<WorkChange> changes)
    {
        var files = changes.Select(c => new PointFile(c.Path, Keep(c.Before), Keep(c.After))).ToList();
        if (Points.LastOrDefault() is { } last && last.Files.SequenceEqual(files))
        {
            return false;
        }
        Points.Add(new Point(label, steps, plan, files));
        Points.RemoveRange(0, Math.Max(0, Points.Count - MaxPoints));
        return true;
    }

    /// <summary>A task as it was at one of its moments, to go on from there in another way.</summary>
    public static SavedRun? RunAt(SavedRun run, int index)
    {
        if (run.Back is not { } back || index < 0 || index >= back.Points.Count)
        {
            return null;
        }
        var point = back.Points[index];
        string? Text(string? key) => key is null ? null : back.Texts[key];
        return run with
        {
            Steps = run.Steps.Take(point.Steps).ToList(), Plan = point.Plan, Reviewed = false,
            Memory = run.Memory is { } memory && memory.Covers <= point.Steps ? memory : null,
            Changes = point.Files.Select(f => new WorkChange(f.Path, Text(f.Before), Text(f.After))).ToList(),
            Back = new Checkpoints { Points = back.Points.Take(index + 1).ToList(), Texts = new(back.Texts) },
        };
    }
}
