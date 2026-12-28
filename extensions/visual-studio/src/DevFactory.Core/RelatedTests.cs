using System.Text.RegularExpressions;

namespace DevFactory.Core;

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
    public static string? Narrow(string command, IReadOnlyList<string> tests, string script = "")
    {
        var plain = command.Trim();
        if (tests.Count == 0 || !tests.All(Plain.IsMatch) || Regex.IsMatch(plain, "[&|;<>]"))
        {
            return null;
        }
        bool Only(string extension) => tests.All(test => Regex.IsMatch(test, extension, AnyCase));
        var names = tests.Select(NameOf).Distinct().ToList();
        if (Regex.IsMatch(plain, @"^dotnet test\b") && !Regex.IsMatch(plain, @"--filter|\s--\s") && Only(@"\.(cs|vb|fs)$"))
        {
            return $"{plain} --filter \"{string.Join("|", names.Select(name => $"FullyQualifiedName~{name}"))}\"";
        }
        if (Regex.IsMatch(plain, @"^((python3?|py) -m )?pytest( -{1,2}[\w=-]+)*$") && Only(@"\.py$"))
        {
            return $"{plain} {string.Join(" ", tests)}";
        }
        if (plain == "go test ./..." && Only(@"\.go$"))
        {
            return $"go test {string.Join(" ", tests.Select(test => $"./{test.Substring(0, Math.Max(0, test.LastIndexOf('/')))}").Distinct())}";
        }
        if (Regex.IsMatch(plain, "^(npm (run )?test|yarn test|pnpm test)$") && Regex.IsMatch(script.Trim(), @"^(jest|vitest( run)?|react-scripts test)( -{1,2}[\w=-]+)*$") && Only(@"\.[cm]?[jt]sx?$"))
        {
            return $"{plain}{(plain.StartsWith("yarn", StringComparison.Ordinal) ? "" : " --")} {string.Join(" ", tests)}";
        }
        return Regex.IsMatch(plain, @"^mvn( -\w+)* test$") && Only(@"\.(java|kt)$")
            ? $"{plain} -Dtest={string.Join(",", names)} -DfailIfNoTests=false -Dsurefire.failIfNoSpecifiedTests=false"
            : null;
    }

    private static string NameOf(string path) => Regex.Replace(path.Substring(path.LastIndexOf('/') + 1), @"\.[^.]+$", "");

    /// <summary>What a test is of, by its name: "CartTests" and "test_cart" are of "cart".</summary>
    private static string SubjectOf(string path)
    {
        var name = Regex.Replace(NameOf(path), "(^|[._-])(tests?|specs?)(?=[._-]|$)", "", AnyCase);
        return Regex.Replace(name, "(Tests?|Specs?)$|^Tests?(?=[A-Z])", "").Trim('.', '_', '-');
    }
}
