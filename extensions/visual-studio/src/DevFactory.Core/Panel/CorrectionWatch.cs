namespace DevFactory.Core;

/// <summary>
/// Looks at what the developer corrects by hand in the changes they have accepted, when they save the file. A
/// correction that repeats is offered as a rule of the project (see <see cref="Corrections"/>).
/// </summary>
public sealed class CorrectionWatch : IDisposable
{
    private const int MaxWatched = 50;

    /// <summary>Later than this, a change in the file is another matter.</summary>
    private static readonly TimeSpan Watched = TimeSpan.FromHours(1);
    private readonly Controller host;
    private readonly List<Accepted> accepted = [];

    public CorrectionWatch(Controller host)
    {
        this.host = host;
        host.Ide.DocumentSaved += OnSaved;
    }

    /// <summary>What to offer now, if there is something.</summary>
    public Lesson? Lesson => host.Settings.LearnCorrections && host.Context.AnyRoot is { } root ? Corrections.LessonIn(Found(root), Answered(root)) : null;

    public void Dispose() => host.Ide.DocumentSaved -= OnSaved;

    /// <summary>The developer has kept a change.</summary>
    /// <param name="before">The whole file without it; <paramref name="after"/>, with it (null: deleted).</param>
    public void Kept(string proposal, string root, string relative, string? before, string? after)
    {
        if (after is null || !host.Settings.LearnCorrections || Workspace.MayHoldSecrets(relative))
        {
            return;
        }
        accepted.RemoveAll(a => Workspace.SamePath(a.Root, root) && Workspace.SamePath(a.Path, relative));
        accepted.Add(new Accepted(proposal, root, relative, before, after, DateTime.UtcNow));
        accepted.RemoveRange(0, Math.Max(0, accepted.Count - MaxWatched));
    }

    /// <summary>Writes it in the notes of the project, or forgets it for good.</summary>
    public void Answer(bool yes)
    {
        if (Lesson is not { } lesson || host.Context.AnyRoot is not { } root)
        {
            return;
        }
        if (yes)
        {
            ProjectNotes.Add(root, T("Write `{0}` instead of `{1}`.", lesson.To, lesson.From));
            host.Tasks.Say(T("Written in the notes of the project: they go with every message."));
        }
        host.Memory.Set(Key("correctionsAnswered", root), Answered(root).Append(new Correction(lesson.From, lesson.To)).ToList());
        host.Notify();
    }

    private static string Key(string name, string root) => $"{name}|{Workspace.HexHash(root.ToLowerInvariant()).Substring(0, 16)}";

    private List<Corrected> Found(string root) => host.Memory.Get<List<Corrected>>(Key("corrections", root)) ?? [];

    private List<Correction> Answered(string root) => host.Memory.Get<List<Correction>>(Key("correctionsAnswered", root)) ?? [];

    private void OnSaved(string path)
    {
        var file = accepted.Find(a => Workspace.SamePath(Workspace.ToFull(a.Root, a.Path), path));
        if (file is null || DateTime.UtcNow - file.At > Watched || !host.Settings.LearnCorrections || host.Ide.OpenText(path) is not { } text)
        {
            return;
        }
        var before = Lesson;
        host.Memory.Set(Key("corrections", file.Root), Corrections.Keep(Found(file.Root), new Corrected(file.Proposal, file.Path, Corrections.In(file.Before, file.After, text))));
        if (Lesson != before)
        {
            host.Notify();
        }
    }

    private sealed record Accepted(string Proposal, string Root, string Path, string? Before, string After, DateTime At);
}
