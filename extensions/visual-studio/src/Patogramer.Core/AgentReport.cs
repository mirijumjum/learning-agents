namespace Patogramer.Core;

/// <param name="State">pass, fail or none (not tried)</param>
public sealed record ReportCheck(string State, string Text);

/// <param name="Reason">That of its <see cref="Risk"/>.</param>
public sealed record ReportFile(string Path, string Reason);

/// <summary>How the check of the project ended the last time (null: it has not run) and whether the developer did not let it run.</summary>
public sealed record CheckTried(string? Command, int? ExitCode, bool Refused);

/// <summary>What was tried of the agent's work.</summary>
/// <param name="Review">How many things its own review found; -1 if it could not, null if it was not asked for.</param>
public sealed record Tried(CheckTried Check, (string Command, bool Proven)? Proof = null, int? Review = null)
{
    public IReadOnlyList<ReportCheck> Checks()
    {
        var checks = new List<ReportCheck> { OfCheck() };
        if (Proof is var (command, proven))
        {
            // It was tried here, whatever the model says.
            checks.Add(proven
                ? new ReportCheck("pass", T("Proven with a test: `{0}` fails without the fix and passes with it.", command))
                : new ReportCheck("fail", T("Careful: the test `{0}` does not show that the bug is fixed.", command)));
        }
        if (Review is { } found)
        {
            checks.Add(found < 0 ? new ReportCheck("none", T("It could not review its own changes."))
                : new ReportCheck("pass", found == 0 ? T("It reviewed its own changes and found nothing wrong.") : T("It reviewed its own changes, and went over {0} thing(s) that it found.", found)));
        }
        return checks;
    }

    private ReportCheck OfCheck() =>
        Check.Command is not { } command ? new ReportCheck("none", T("Not tried: no tests or build were found in the project (Tools > Options > Patogramer, Check command), so you decide."))
        : Check.ExitCode is not { } code || Check.Refused ? new ReportCheck("none", T("Not tried: `{0}` has not run.", command))
        : code == 0 ? new ReportCheck("pass", T("Tried with `{0}`: it passes.", command))
        : new ReportCheck("fail", T("Careful: `{0}` still fails with these changes.", command));
}

/// <summary>
/// What the agent leaves when it finishes, at a glance: what was checked (the extension knows it, whatever the model says)
/// and which files deserve a look.
/// </summary>
/// <param name="Notes">Other things to know about the changes.</param>
public sealed record AgentReport(IReadOnlyList<ReportCheck> Checks, IReadOnlyList<ReportFile> Look, IReadOnlyList<string> Notes)
{
    private const int MaxLook = 8;

    /// <param name="clashes">Files the developer changed meanwhile in the same lines.</param>
    /// <returns>Null if it changed nothing: there is nothing to check.</returns>
    public static AgentReport? Of(Tried tried, IReadOnlyList<WorkChange> changes, IReadOnlyList<string> clashes, IReadOnlyList<string> skipped, IReadOnlyList<DocumentChange>? documents = null)
    {
        if (changes.Count == 0 && documents is not { Count: > 0 })
        {
            return null;
        }
        var look = changes
            .Select(c => (c.Path, Risk: Risk.Of(c.Path, c.After is null ? "delete" : c.Before is null ? "create" : "modify", c.Before, c.After)))
            .Where(c => c.Risk is { Level: "high", Reason: not null }).Select(c => new ReportFile(c.Path, c.Risk.Reason!)).ToList();
        var more = look.Count > MaxLook ? new[] { T("And {0} more delicate file(s): each has its mark in the list.", look.Count - MaxLook) } : [];
        return new AgentReport(tried.Checks(), look.Take(MaxLook).ToList(), more.Concat(NotesOf(clashes, skipped)).ToList());
    }

    public static IEnumerable<string> NotesOf(IReadOnlyList<string> clashes, IReadOnlyList<string> skipped)
    {
        if (clashes.Count > 0)
        {
            yield return T("You changed these files meanwhile, in the same lines: check that nothing of yours is lost: {0}.", string.Join(", ", clashes));
        }
        if (skipped.Count > 0)
        {
            yield return T("Not included, because of their format or size, or because they may hold secrets: {0}.", string.Join(", ", skipped.Take(10)));
        }
    }
}
