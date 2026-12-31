using DevFactory.Core;
using Newtonsoft.Json.Linq;

namespace DevFactory.Core.Tests;

/// <summary>The cases that both extensions must pass (extensions/shared-tests).</summary>
public class SharedCasesTests
{
    private static JArray Cases(string name)
    {
        var folder = AppDomain.CurrentDomain.BaseDirectory;
        while (!Directory.Exists(Path.Combine(folder, "shared-tests")))
        {
            folder = Path.GetDirectoryName(folder.TrimEnd('\\')) ?? throw new DirectoryNotFoundException("extensions/shared-tests");
        }
        return JArray.Parse(File.ReadAllText(Path.Combine(folder, "shared-tests", name)));
    }

    public static IEnumerable<object[]> SecretCases() => Cases("secrets.json").Select(c => new object[] { (string)c["name"]!, (string)c["text"]!, c["hidden"]!.ToObject<string[]>()! });

    [Theory]
    [MemberData(nameof(SecretCases))]
    public void Secrets_are_hidden(string name, string text, string[] hidden)
    {
        var secrets = new Secrets("abc123");
        var sent = (string)secrets.Hide(text)!;
        var expected = text;
        for (var i = 0; i < hidden.Length; i++)
        {
            expected = expected.Replace(hidden[i], $"HIDDEN_SECRET_abc123_0000{i + 1}");
        }
        Assert.True(expected == sent, $"{name}: {sent}");
        Assert.Equal(text, (string)secrets.Show(sent)!);
        Assert.Equal(sent, (string)secrets.Hide(sent)!);
    }

    [Fact]
    public void Troubles_of_the_connection()
    {
        foreach (var item in Cases("troubles.json"))
        {
            Assert.Equal((string)item["trouble"]!, Diagnosis.TroubleOf(0, (string)item["text"]!));
        }
    }

    [Fact]
    public void One_or_several()
    {
        foreach (var item in Cases("plurals.json"))
        {
            Assert.Equal((string)item["result"]!, I18n.T((string)item["text"]!, item["args"]!.Select(a => ((JValue)a).Value!).ToArray()));
        }
    }

    [Fact]
    public void Globs()
    {
        foreach (var item in Cases("globs.json"))
        {
            var matcher = Glob.Matcher((string)item["pattern"]!);
            Assert.Equal(item["like"]!.Type == JTokenType.Null, matcher is null);
            Assert.All(item["like"]!.ToObject<string[]>() ?? [], name => Assert.True(matcher!(name), $"{item["pattern"]} is like {name}"));
            Assert.All(item["unlike"]!.ToObject<string[]>() ?? [], name => Assert.False(matcher!(name), $"{item["pattern"]} is not like {name}"));
        }
    }

    [Fact]
    public void Outlines()
    {
        foreach (var item in Cases("outlines.json"))
        {
            string path = (string)item["path"]!, text = (string)item["text"]!;
            Assert.Equal((string)item["outline"]!, Outline.Describe(path, text.Split('\n').Length, Outline.Of(text, path.EndsWith(".md", StringComparison.Ordinal))));
        }
    }

    [Fact]
    public void Some_tests()
    {
        foreach (var item in Cases("testRuns.json"))
        {
            Assert.Equal((string?)item["run"], RelatedTests.Command((string)item["command"]!, item["files"]!.ToObject<string[]>()!, (string)item["name"]!, (string)item["script"]!));
        }
    }

    [Fact]
    public void The_tests_that_fail()
    {
        foreach (var item in Cases("failures.json"))
        {
            Assert.Equal(item["failures"]!.ToObject<string[]>()!, RelatedTests.Failures((string)item["output"]!));
        }
    }

    [Fact]
    public void Schemas()
    {
        foreach (var item in Cases("schemas.json"))
        {
            Assert.Equal((string)item["shown"]!, DatabaseSchema.Parts((string)item["schema"]!, (string?)item["contains"]));
        }
    }

    [Fact]
    public void Paths()
    {
        var root = Path.Combine(Path.GetTempPath(), "a-project");
        foreach (var item in Cases("paths.json"))
        {
            var path = (string)item["path"]!;
            if ((bool)item["allowed"]!)
            {
                Assert.StartsWith(root, Workspace.ToFull(root, path));
                Assert.Equal(
                    (path, (bool)item["sensitive"]!, (bool)item["mayHoldSecrets"]!, (bool)item["neverRead"]!),
                    (path, Workspace.IsSensitive(path), Workspace.MayHoldSecrets(path), Repository.IsSecret(path)));
            }
            else
            {
                Assert.True(Record.Exception(() => Workspace.ToFull(root, path)) is not null, path);
            }
        }
    }

    [Fact]
    public void Commands()
    {
        foreach (var item in Cases("commands.json"))
        {
            var command = (string)item["command"]!;
            Assert.Equal((command, (bool)item["risky"]!), (command, Permissions.RiskOf(command) is not null));
        }
    }

    [Fact]
    public void Checks()
    {
        foreach (var item in Cases("checks.json"))
        {
            using var temp = new TempFolder();
            foreach (var file in ((JObject)item["files"]!).Properties())
            {
                temp.Write(file.Name, (string)file.Value!);
            }
            var parts = Check.PartsWith(Check.FindAll(temp.Path), item["changed"]?.ToObject<string[]>() ?? []);
            Assert.Equal((string?)item["check"], Check.Join(parts));
        }
    }

    [Fact]
    public void Related_tests()
    {
        foreach (var item in Cases("testFiles.json"))
        {
            var path = (string)item["path"]!;
            Assert.Equal((path, (bool)item["isTest"]!), (path, RelatedTests.IsTest(path)));
        }
        foreach (var item in Cases("relatedTests.json"))
        {
            Assert.Equal((string?)item["narrowed"], RelatedTests.Narrow((string)item["command"]!, item["tests"]!.ToObject<string[]>()!, (string)item["script"]!));
        }
    }

    [Fact]
    public void Risks()
    {
        foreach (var item in Cases("risk.json"))
        {
            var (path, after) = ((string)item["path"]!, (string?)item["after"]);
            var risk = Risk.Of(path, after is null ? "delete" : "modify", (string)item["before"]!, after);
            Assert.Equal((path, after, (string)item["level"]!, (string?)item["reason"]), (path, after, risk.Level, risk.Reason));
        }
    }

    [Fact]
    public void What_counts_as_a_correction()
    {
        foreach (var item in Cases("corrections.json"))
        {
            var found = Corrections.In((string)item["before"]!, (string)item["accepted"]!, (string)item["now"]!);
            Assert.True(found.SequenceEqual(item["found"]!.Select(c => new Correction((string)c["from"]!, (string)c["to"]!))), $"{item["name"]}: {string.Join(", ", found)}");
        }
    }

    [Fact]
    public void Code_in_grey()
    {
        foreach (var item in Cases("completion.json"))
        {
            var left = Completions.LeftOf((string)item["before"]!, (string)item["text"]!, (string)item["now"]!);
            Assert.True((string?)item["left"] == left, $"{item["name"]}: {left}");
        }
    }

    [Fact]
    public void Parts_of_a_file()
    {
        foreach (var item in Cases("fileParts.json"))
        {
            var text = item["text"] is JObject { } made
                ? string.Concat(made["parts"]!.Select(p => p is JArray many ? string.Concat(Enumerable.Repeat((string)many[0]!, (int)many[1]!)) : (string)p!))
                : (string)item["text"]!;
            var parts = FileParts.For(text, (int)item["caret"]!, new RecentEdit("a", (string)item["before"]!, (string)item["after"]!));
            var lines = item["lines"]!.ToObject<int?[]>()!;
            Assert.Equal(lines, parts.Lines);
            Assert.Equal(string.Join("\n", lines.Select(l => l is { } at ? text.Split('\n')[at] : FileParts.Gap)), parts.Text);
        }
        Assert.Null(new FileParts("", [0, null, 5]).LineIn(0, 3));
        Assert.Equal(4, new FileParts("", [0, null, 4, 5]).LineIn(2, 2));
    }

    [Fact]
    public void A_proposal_while_it_is_written()
    {
        foreach (var item in Cases("writing.json"))
        {
            Assert.Equal((string)item["shown"]!, ProposalText.SoFar((string)item["written"]!));
        }
    }

    [Fact]
    public void Rest_after_a_failure()
    {
        foreach (var item in Cases("rest.json"))
        {
            var (failures, status) = ((int)item["failures"]!, (int?)item["status"]);
            Assert.Equal((failures, status, (int)item["seconds"]!), (failures, status, (int)Rest.After(failures, status).TotalSeconds));
        }
    }

    [Fact]
    public void Containers()
    {
        foreach (var item in Cases("containers.json").Where(c => (bool)c["windows"]!)) // Visual Studio only runs there
        {
            var made = new Container((string)item["image"]!, (bool)item["network"]!)
                .Arguments("patogramer-1", (string)item["folder"]!, (string)item["command"]!, (int?)item["port"], item["env"]?.ToObject<Dictionary<string, string>>() ?? []);
            Assert.Equal(item["arguments"]!.ToObject<List<string>>(), made);
        }
    }
}
