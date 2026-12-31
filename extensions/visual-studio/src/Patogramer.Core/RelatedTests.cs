using System.Text.RegularExpressions;

namespace Patogramer.Core;

/// <summary>
/// The tests that have to do with some changed files, and how to run only those: the agent tries them first, and all
/// of them at the end.
/// </summary>
public static class RelatedTests
{
    /// <summary>With more than these, all of them take about the same.</summary>
    private const int Max = 20;
    private const RegexOptions AnyCase = RegexOptions.IgnoreCase;
    private static readonly Regex TestName = new(@"(^|[._-])(test|tests|spec|specs)([._-]|$)", AnyCase);

    /// <summary>The same, joined to the name: CartTests.cs, TestCart.java.</summary>
    private static readonly Regex Joined = new("[a-z0-9](Tests?|Specs?)$|^Tests?[A-Z]");
    private static readonly Regex TestFolder = new(@"(^|/)(tests?|__tests__|specs?)/", AnyCase);
    private static readonly Regex Code = new(@"\.(cs|vb|fs|ts|tsx|js|jsx|mjs|cjs|py|go|java|kt)$", AnyCase);

    /// <summary>What may go in a command without quotes, whatever the shell.</summary>
    private static readonly Regex Plain = new(@"^[\w./][\w./-]*$");

    /// <summary>They say nothing about what a test is for.</summary>
    private static readonly HashSet<string> Generic = new(
        ["index", "main", "utils", "util", "helpers", "types", "models", "program", "app", "constants", "common", "init", "__init__", "conftest"], StringComparer.OrdinalIgnoreCase);

    public static bool IsTest(string path)
    {
        var name = NameOf(path);
        return Code.IsMatch(path) && (TestName.IsMatch(name) || Joined.IsMatch(name) || (TestFolder.IsMatch(path) && !Generic.Contains(name)));
    }

    /// <summary>
    /// The test files for some changes: those changed, those named after a changed file, and those that name it. Empty
    /// if some changed code has none, or there are too many: then only all the tests say something.
    /// </summary>
    public static IReadOnlyList<string> Find(IReadOnlyList<string> changed, IReadOnlyList<string> files, Func<string, string?> read)
    {
        var tests = files.Where(IsTest).ToList();
        var found = new SortedSet<string>(changed.Where(tests.Contains), StringComparer.Ordinal);
        var texts = new Dictionary<string, string>();
        string TextOf(string test) => texts.TryGetValue(test, out var known) ? known : texts[test] = read(test) ?? "";
        foreach (var name in changed.Where(p => Code.IsMatch(p) && !IsTest(p)).Select(NameOf))
        {
            var own = tests.Where(test => string.Equals(SubjectOf(test), name, StringComparison.OrdinalIgnoreCase)).ToList();
            if (!Generic.Contains(name) && name.Length > 2)
            {
                var word = new Regex($@"(?<!\w){Regex.Escape(name)}(?!\w)");
                own.AddRange(tests.Where(test => word.IsMatch(TextOf(test))));
            }
            if (own.Count == 0)
            {
                return [];
            }
            found.UnionWith(own);
        }
        return found.Count <= Max ? found.ToList() : [];
    }

    /// <summary>The command of the project's check, only for some tests. Null if it is not known how.</summary>
    /// <param name="script">The "test" of package.json.</param>
    public static string? Narrow(string command, IReadOnlyList<string> tests, string script = "") => tests.Count == 0 ? null : Command(command, tests, "", script);

    /// <summary>The same, for the tests of some files, those with <paramref name="name"/> in theirs, or both.</summary>
    public static string? Command(string command, IReadOnlyList<string> tests, string name, string script = "")
    {
        var plain = command.Trim();
        if ((tests.Count == 0 && name.Length == 0) || !tests.All(Plain.IsMatch) || (name.Length > 0 && !Regex.IsMatch(name, @"^\w[\w.]*\z")) || Regex.IsMatch(plain, "[&|;<>]"))
        {
            return null;
        }
        bool Only(string extension) => tests.All(test => Regex.IsMatch(test, extension, AnyCase));
        var names = tests.Select(NameOf).Distinct().ToList();
        string Named(string option) => name.Length > 0 ? $"{option} {name}" : "";
        string Join(params string[] parts) => string.Join(" ", parts.Where(p => p.Length > 0));
        if (Regex.IsMatch(plain, @"^dotnet test\b") && !Regex.IsMatch(plain, @"--filter|\s--\s") && Only(@"\.(cs|vb|fs)$"))
        {
            var files = string.Join("|", names.Select(file => $"FullyQualifiedName~{file}"));
            var both = name.Length > 0 && names.Count > 1 ? $"({files})" : files;
            return $"{plain} --filter \"{both}{(both.Length > 0 && name.Length > 0 ? "&" : "")}{(name.Length > 0 ? $"FullyQualifiedName~{name}" : "")}\"";
        }
        if (Regex.IsMatch(plain, @"^((python3?|py) -m )?pytest( -{1,2}[\w=-]+)*$") && Only(@"\.py$"))
        {
            return name.Contains(".") ? null : Join(plain, string.Join(" ", tests), Named("-k"));
        }
        if (plain == "go test ./..." && Only(@"\.go$"))
        {
            var folders = tests.Select(test => $"./{test.Substring(0, Math.Max(0, test.LastIndexOf('/')))}").Distinct();
            return Join("go test", tests.Count > 0 ? string.Join(" ", folders) : "./...", Named("-run"));
        }
        if (Regex.IsMatch(plain, "^(npm (run )?test|yarn test|pnpm test)$") && Regex.IsMatch(script.Trim(), @"^(jest|vitest( run)?|react-scripts test)( -{1,2}[\w=-]+)*$") && Only(@"\.[cm]?[jt]sx?$"))
        {
            return Join(plain, plain.StartsWith("yarn", StringComparison.Ordinal) ? "" : "--", string.Join(" ", tests), Named("-t"));
        }
        if (Regex.IsMatch(plain, @"^mvn( -\w+)* test$") && Only(@"\.(java|kt)$"))
        {
            var wanted = name.Length > 0 ? $"\"-Dtest={string.Join(",", names.DefaultIfEmpty("*").Select(file => $"{file}#*{name}*"))}\"" : $"-Dtest={string.Join(",", names)}";
            return $"{plain} {wanted} -DfailIfNoTests=false -Dsurefire.failIfNoSpecifiedTests=false";
        }
        return null;
    }

    private const int MaxFailures = 50;

    /// <summary>How each program says which tests fail: dotnet, pytest, Jest, Vitest, Go and Maven.</summary>
    private static readonly Regex[] FailureLines =
    [
        new(@"^\s*(?:Failed|Con error) (\S.*?) \[[^\]]*\d[^\]]*\]$"),
        new(@"^(?:FAILED|ERROR) (\S+\.py\S*(?: - .*)?)$"),
        new(@"^\s*● (\S.* › .+)$"),
        new(@"^\s*FAIL\s+(\S+ > .+)$"),
        new(@"^\s*--- FAIL: (\S+)"),
        new(@"^\[ERROR\]\s+([\w.$]+\.\w+:\d+ .*)$"),
    ];

    /// <summary>The tests that fail, by the output of the program that ran them. Empty if it is not known how to read it.</summary>
    public static IReadOnlyList<string> Failures(string output) => Workspace.Normalize(output).Split('\n')
        .Select(line => FailureLines.Select(pattern => pattern.Match(line)).FirstOrDefault(m => m.Success)?.Groups[1].Value.Trim())
        .OfType<string>().Select(name => name.Length > 300 ? name.Substring(0, 300) : name).Distinct().Take(MaxFailures).ToList();

    private static string NameOf(string path) => Regex.Replace(path.Substring(path.LastIndexOf('/') + 1), @"\.[^.]+$", "");

    /// <summary>What a test is of, by its name: "CartTests" and "test_cart" are of "cart".</summary>
    private static string SubjectOf(string path)
    {
        var name = Regex.Replace(NameOf(path), "(^|[._-])(tests?|specs?)(?=[._-]|$)", "", AnyCase);
        return Regex.Replace(name, "(Tests?|Specs?)$|^Tests?(?=[A-Z])", "").Trim('.', '_', '-');
    }
}
