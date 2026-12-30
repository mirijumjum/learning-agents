using System.Text.RegularExpressions;

namespace DevFactory.Core;

/// <summary>An error or a warning of the Error List. <paramref name="Line"/> is 1-based.</summary>
public sealed record Problem(string Path, int Line, bool IsError, string Message, string? Source = null, string? Code = null);

public sealed record FailedCommand(string Command, int ExitCode, string Output, DateTime Time);

/// <summary>
/// Extra context sent with a message: the Error List, the last build that failed and the files the code uses.
/// Everything here goes to the model, so it is in English.
/// </summary>
public static class ContextText
{
    public const int MaxProblems = 40;
    private const int MaxChanges = 11_000;

    /// <summary>The longest question or instruction sent: the server refuses more than 20,000 characters.</summary>
    public const int MaxText = 19_000;
    private const int MaxConversation = 10_000;
    private const int MaxTurn = 3000;
    private const string Separator = "\n\n---\n";

    private static readonly HashSet<string> Keywords = new((
        "abstract and any args async await bool boolean break byte case catch char class const continue " +
        "def default del delete do double elif else enum except export extends false final finally float for foreach from func " +
        "function get global goto if implements import in instanceof int interface internal is lambda let long namespace new " +
        "none not null nullptr object or out override package pass private protected public raise readonly ref return sealed " +
        "self set short static string struct super switch this throw throws true try type typeof uint using var virtual void " +
        "volatile while with yield console log value result list dict str len print").Split(' '), StringComparer.OrdinalIgnoreCase);

    public static string Problems(IReadOnlyList<Problem> problems, string where = "in these files")
    {
        if (problems.Count == 0)
        {
            return "";
        }
        var lines = problems.Take(MaxProblems).Select(p =>
        {
            var where = string.Join(" ", new[] { p.Source, p.Code }.Where(x => !string.IsNullOrEmpty(x)));
            return $"- {p.Path}:{p.Line}: {(p.IsError ? "error" : "warning")}{(where.Length > 0 ? $" [{where}]" : "")}: {Regex.Replace(p.Message, @"\s+", " ").Trim()}";
        });
        var more = problems.Count > MaxProblems ? $"\n- … and {problems.Count - MaxProblems} more" : "";
        return $"Problems Visual Studio reports {where}:\n{string.Join("\n", lines)}{more}";
    }

    public static string BuildFailed(FailedCommand failed) =>
        $"The last build in Visual Studio failed. The end of its output:\n```\n{failed.Output.TrimEnd()}\n```";

    /// <summary>The last build, asked for with @build.</summary>
    public static string LastBuild(FailedCommand build) =>
        $"The last build in Visual Studio {(build.ExitCode == 0 ? "worked" : "failed")}. The end of its output:\n```\n{build.Output.TrimEnd()}\n```";

    /// <summary>The changes not committed yet, asked for with @changes.</summary>
    public static string Changes(string diff)
    {
        if (diff.Trim().Length == 0)
        {
            return "The project has no uncommitted changes.";
        }
        var cut = diff.Length > MaxChanges ? $"{diff.Substring(0, MaxChanges)}\n… (cut here: it has {diff.Length} characters)" : diff.TrimEnd();
        return $"The changes of the project that are not committed yet:\n```diff\n{cut}\n```";
    }

    /// <summary>What the review of its own changes found, for the agent.</summary>
    public static string SelfReview(IReadOnlyList<Finding> findings)
    {
        var lines = string.Join("\n", findings.Select(f => $"- {f.Path}:{f.Line} ({f.Severity}): {Regex.Replace(f.Message, @"\s+", " ").Trim()}"));
        return "Another model reviewed your changes and found this. Check each one: fix what is right, leave what is not, and say which in your final answer, " +
            $"together with what you did in the whole task.\n{(lines.Length > 12_000 ? lines.Substring(0, 12_000) : lines)}";
    }

    public static string CheckFailed(string command, int exitCode, string output) =>
        $"The project check `{command}` fails (exit code {exitCode}) after the changes. Fix the cause. Its output:\n```\n{output.TrimEnd()}\n```";

    /// <summary>What a review found, to fix it.</summary>
    public static string Findings(IReadOnlyList<Finding> findings)
    {
        var lines = string.Join("\n", findings.Select(f => $"- {f.Path}:{f.Line} ({f.Severity}): {Regex.Replace(f.Message, @"\s+", " ").Trim()}"));
        return $"A review of the code found this. Fix it and nothing else:\n{(lines.Length > 12_000 ? lines.Substring(0, 12_000) : lines)}";
    }

    /// <summary>Which of the files is open, so the model does not go on about the one of an earlier message.</summary>
    public static string OpenFile(string? relative) =>
        relative is null ? "" : $"The developer has `{relative}` open: this message is about that file unless it names another one.";

    private static string Clip(string? text, int max) => text is null ? "" : text.Length > max ? text.Substring(0, max) + "…" : text;

    /// <summary>What answered a message when the developer said it was no good: a model that reads it again tends to repeat it.</summary>
    private static HashSet<Entry> BadAnswers(IReadOnlyList<Entry> entries)
    {
        var bad = new HashSet<Entry>();
        var answers = new List<Entry>();
        foreach (var entry in entries)
        {
            if (entry.IsUser)
            {
                answers.Clear();
                continue;
            }
            answers.Add(entry);
            if (answers.Any(e => e.Rating == false))
            {
                bad.UnionWith(answers);
            }
        }
        return bad;
    }

    /// <summary>
    /// With a message that is sent again because its answer was no good: why, by the button of the panel and in the words
    /// of the developer. The answer itself is not here: it would be repeated.
    /// </summary>
    public static string Again(string reason, string said)
    {
        var wrong = reason switch
        {
            "same" => "It changed nothing, or it described a change without its code. Give the whole code of the change. If the code is already right, say so.",
            "wrong" => "It had mistakes. Look at the code again from the start, without taking for granted what you would answer first, and check your answer before you give it.",
            "other" => "It was not what was asked. Read the message again and do exactly that, and nothing else.",
            "vague" => "It was too general. Be specific: name the files and the lines, and give the code.",
            _ => "",
        };
        said = said.Trim();
        var words = said.Length == 0 ? "" : $"In their words: {(said.Length > 2000 ? said.Substring(0, 2000) : said)}";
        return string.Join(" ", new[] { "You answered this message before, and the developer says that the answer was no good.", wrong, words }.Where(t => t.Length > 0));
    }

    /// <summary>
    /// What was said before in the chat, so "and why?" makes sense: the newest messages that fit in
    /// <paramref name="room"/>, oldest first. With <paramref name="talkOnly"/>, without the changes asked for (a
    /// proposal already gets its earlier rounds, and one that was discarded must not come back).
    /// </summary>
    public static string Conversation(IReadOnlyList<Entry> entries, int room, bool talkOnly = false)
    {
        const string Head = "Earlier in this conversation, oldest first (the files sent are as they are now):";
        var turns = new List<string>();
        var asked = "";
        var bad = BadAnswers(entries);
        foreach (var entry in entries.Where(e => !bad.Contains(e)))
        {
            if (entry.IsUser)
            {
                asked = entry.Mode ?? "";
                if (asked == "ask" || (!talkOnly && asked is not ("commit" or "pr" or "check")))
                {
                    turns.Add($"Developer: {Clip(entry.Text, MaxTurn)}");
                }
                continue;
            }
            switch (entry.Kind)
            {
                case "answer" when asked == "ask":
                    turns.Add($"You: {Clip(entry.Text, MaxTurn)}");
                    break;
                case "agent":
                    turns.Add($"You worked on it and said: {Clip(entry.Text, MaxTurn)}");
                    break;
                case "proposal" when !talkOnly:
                    var files = string.Join(", ", entry.FileChanges.Select(f => f.Path));
                    turns.Add($"You proposed changes to {(files.Length > 0 ? files : "no file")}: {Clip(entry.Summary, 1000)}");
                    break;
                case "review":
                    var findings = (entry.Findings ?? []).Select(f => $"- {f.Path}:{f.Line} {f.Message}");
                    turns.Add($"Your review: {Clip(string.Join("\n", new[] { entry.Summary ?? "" }.Concat(findings)), MaxTurn)}");
                    break;
            }
        }
        var left = Math.Min(room, MaxConversation) - Head.Length;
        var kept = new List<string>();
        foreach (var turn in Enumerable.Reverse(turns))
        {
            left -= turn.Length + 2;
            if (left < 0)
            {
                break;
            }
            kept.Insert(0, turn);
        }
        return kept.Count > 0 ? string.Join("\n\n", new[] { Head }.Concat(kept)) : "";
    }

    /// <summary>An earlier question and its answer, to make the change it describes.</summary>
    public static string FromAnswer(string question, string answer)
    {
        static string Cut(string text, int max) => text.Length > max ? text.Substring(0, max) : text;
        return $"The developer asked:\n{Cut(question, 2000)}\n\nYou answered:\n{Cut(answer, 8000)}\n\nMake the change that answer describes. If it describes none, change nothing and say so in the summary.";
    }

    /// <summary>The instruction or question, then the extra context, separated so the model tells them apart.</summary>
    public static string With(string text, IEnumerable<string> extras)
    {
        var parts = extras.Where(e => !string.IsNullOrWhiteSpace(e)).ToList();
        return parts.Count > 0 ? $"{text}{Separator}{string.Join("\n\n", parts)}" : text;
    }

    /// <summary>The extra context that fits: the first ones go before, and the one that does not fit is cut.</summary>
    public static List<string> Fit(IEnumerable<string> extras, int room)
    {
        const int Least = 200;
        var kept = new List<string>();
        var left = room - Separator.Length;
        foreach (var extra in extras.Where(e => !string.IsNullOrWhiteSpace(e)))
        {
            if (left < Least)
            {
                break;
            }
            kept.Add(Clip(extra, left - 1));
            left -= extra.Length + 2;
        }
        return kept;
    }

    /// <summary>What the developer wrote, without the extra context.</summary>
    public static string Without(string text)
    {
        var at = text.IndexOf(Separator, StringComparison.Ordinal);
        return at < 0 ? text : text.Substring(0, at);
    }

    /// <summary>
    /// Files a source file imports by a relative path (JavaScript, TypeScript, Python, C/C++ includes, CSS), as
    /// paths relative to the repository. <paramref name="exists"/> tells which candidates are real files.
    /// </summary>
    public static List<string> ImportedFiles(string relative, string content, Func<string, bool> exists)
    {
        var dir = Folder(relative);
        var extension = Path.GetExtension(relative).ToLowerInvariant();
        var found = new List<string>();
        void Add(params string[] candidates)
        {
            var hit = candidates.Select(Clean).FirstOrDefault(c => c is not null && exists(c));
            if (hit is not null && hit != relative && !found.Contains(hit))
            {
                found.Add(hit);
            }
        }
        switch (extension)
        {
            case ".ts" or ".tsx" or ".js" or ".jsx" or ".mjs" or ".cjs" or ".vue" or ".svelte":
                foreach (Match match in Regex.Matches(content, "(?:\\bfrom\\s*|\\bimport\\s*\\(?\\s*|\\brequire\\s*\\(\\s*)[\"'](\\.{1,2}/[^\"']+)[\"']"))
                {
                    var target = Join(dir, match.Groups[1].Value);
                    var stem = Regex.Replace(target, @"\.(js|mjs|cjs|jsx)$", "");
                    Add([target, .. new[] { ".ts", ".tsx", ".js", ".jsx", ".mjs", ".vue" }.SelectMany(e => new[] { stem + e, $"{target}/index{e}" })]);
                }
                break;
            case ".py":
                foreach (Match match in Regex.Matches(content, @"^\s*from\s+(\.+)([\w.]*)\s+import\s+([\w, ]+)", RegexOptions.Multiline))
                {
                    var from = dir;
                    for (var i = 1; i < match.Groups[1].Length; i++)
                    {
                        from = Folder(from);
                    }
                    var module = match.Groups[2].Length > 0 ? Join(from, match.Groups[2].Value.Replace('.', '/')) : from;
                    Add([$"{module}.py", $"{module}/__init__.py", .. match.Groups[3].Value.Split(',').Select(n => $"{Join(module, n.Trim())}.py")]);
                }
                foreach (Match match in Regex.Matches(content, @"^\s*(?:from|import)\s+(\w[\w.]*)", RegexOptions.Multiline))
                {
                    var module = match.Groups[1].Value.Replace('.', '/');
                    Add($"{Join(dir, module)}.py", $"{module}.py", $"src/{module}.py", $"{module}/__init__.py");
                }
                break;
            case ".c" or ".cc" or ".cpp" or ".cxx" or ".h" or ".hpp":
                foreach (Match match in Regex.Matches(content, "^\\s*#\\s*include\\s+\"([^\"]+)\"", RegexOptions.Multiline))
                {
                    Add(Join(dir, match.Groups[1].Value), match.Groups[1].Value);
                }
                break;
            case ".css" or ".scss" or ".less":
                foreach (Match match in Regex.Matches(content, "@(?:import|use)\\s+[\"']([^\"']+)[\"']"))
                {
                    var name = match.Groups[1].Value;
                    Add(Join(dir, name), Join(dir, $"_{name}.scss"), Join(dir, $"{name}.scss"));
                }
                break;
        }
        return found;
    }

    /// <summary>Words of some code worth looking up (identifiers, not keywords or short names), most used first.</summary>
    public static List<string> Identifiers(string code, int max = 30) =>
        Regex.Matches(code, "[A-Za-z_][A-Za-z0-9_]{2,}").Cast<Match>().Select(m => m.Value).Where(w => !Keywords.Contains(w))
            .GroupBy(w => w).OrderByDescending(g => g.Count()).Take(max).Select(g => g.Key).ToList();

    private static string Folder(string path) => path.Contains("/") ? path.Substring(0, path.LastIndexOf('/')) : "";

    private static string Join(string folder, string path) => folder.Length > 0 ? $"{folder}/{path}" : path;

    /// <summary>Without "." and ".."; null if it leaves the repository.</summary>
    private static string? Clean(string path)
    {
        var parts = new List<string>();
        foreach (var part in path.Replace('\\', '/').Split('/'))
        {
            if (part == "..")
            {
                if (parts.Count == 0)
                {
                    return null;
                }
                parts.RemoveAt(parts.Count - 1);
            }
            else if (part is not ("" or "."))
            {
                parts.Add(part);
            }
        }
        var clean = string.Join("/", parts);
        return clean.IndexOfAny(Path.GetInvalidPathChars()) >= 0 || clean.IndexOfAny([':', '*', '?']) >= 0 ? null : clean;
    }
}
