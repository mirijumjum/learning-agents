using System.Text.RegularExpressions;

namespace DevFactory.Core;

/// <summary>
/// The tables of the project's database, as a command of the developer writes them (sqlite3 app.db .schema, pg_dump
/// --schema-only...). So it works with any database, and its password is a matter of that command: the model never sees it.
/// </summary>
public static class DatabaseSchema
{
    private const int MaxOutput = 3_000_000;
    private const RegexOptions AnyCase = RegexOptions.IgnoreCase;
    private static readonly TimeSpan MaxTime = TimeSpan.FromSeconds(60);

    /// <summary>Data, if the command also writes it: the rows of a table do not leave this computer.</summary>
    private static readonly Regex Data = new(@"^\s*(?:insert\s+into|copy\s+\S+.*from\s+stdin|replace\s+into|merge\s+into|update|delete\s+from)\b", AnyCase);

    public static async Task<string> ReadAsync(string command, string folder, CancellationToken ct, TimeSpan? limit = null)
    {
        var time = limit ?? MaxTime;
        using var stop = CancellationTokenSource.CreateLinkedTokenSource(ct);
        stop.CancelAfter(time);
        string problem;
        try
        {
            // The developer's own command: with their credentials.
            var result = await Processes.RunAsync("cmd.exe", Check.InShell(command), folder, stop.Token, merge: true, keep: MaxOutput);
            if (result.ExitCode == 0)
            {
                return Check.StripAnsi(result.Output);
            }
            problem = $"exit code {result.ExitCode}";
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            problem = $"it did not end in {time.TotalSeconds:0} seconds";
        }
        // Its output may say who connects, and where: the developer can see it by running it.
        throw new ToolException($"the developer's command that writes the schema failed ({problem}). Go on without it, and tell them to look at the option \"Database schema command\".");
    }

    /// <summary>The parts of a schema (what goes up to a semicolon at the end of a line, or an empty line) with a text, and without data.</summary>
    public static string Parts(string schema, string? contains)
    {
        var copying = false;
        var hidden = false;
        var parts = new List<string>();
        foreach (var part in Regex.Split(Workspace.Normalize(schema), @"(?<=;)[ \t]*\n|\n[ \t]*\n"))
        {
            var code = string.Join("\n", part.Split('\n').Where(line => !Regex.IsMatch(line, @"^\s*(--.*)?$")));
            if (copying || Data.IsMatch(code))
            {
                hidden = true;
                var ends = Regex.IsMatch(part, @"^\\\.\s*$", RegexOptions.Multiline);
                copying = !ends && (copying || Regex.IsMatch(code, @"^\s*copy\b", AnyCase));
            }
            else if (code.Length > 0 && !Regex.IsMatch(code, @"^\s*(set|begin|commit|pragma|go|use|print)\b", AnyCase))
            {
                parts.Add(code);
            }
        }
        var found = parts.Where(p => contains is null || p.IndexOf(contains, StringComparison.OrdinalIgnoreCase) >= 0).ToList();
        return found.Count == 0
            ? contains is null ? "The schema is empty." : $"Nothing in the schema contains \"{contains}\"."
            : string.Join("\n\n", found) + (hidden ? "\n\n(what looked like data is not shown)" : "");
    }
}
