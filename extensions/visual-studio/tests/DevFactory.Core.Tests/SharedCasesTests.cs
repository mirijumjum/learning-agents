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
