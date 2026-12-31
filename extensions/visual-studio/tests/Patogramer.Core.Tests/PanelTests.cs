using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace Patogramer.Core.Tests;

/// <summary>What the tests of the panel need: an editor in memory and a scripted server (or the demo).</summary>
public abstract class PanelTests : IDisposable
{
    protected const string Calc = "class Calc\r\n{\r\n    int Add(int a, int b) => a - b;\r\n    int Old() => 0;\r\n}\r\n";
    protected const string Better = "class Calc\n{\n    int Add(int a, int b) => a + b;\n}\n// end\n";
    protected readonly TempFolder temp = new();
    protected readonly TempFolder data = new();
    protected readonly FakeIde ide;
    protected readonly ClientSettings settings;
    protected readonly ScriptedServer server = new();
    protected readonly string calc;
    private Controller? controller;

    protected PanelTests()
    {
        Directory.CreateDirectory(temp.Full(".git"));
        calc = temp.Write("src/Calc.cs", Calc);
        temp.Write("README.md", "# Demo\n");
        ide = new FakeIde(temp.Path);
        settings = ClientSettings.Load(Path.Combine(data.Path, "settings.json"));
        ide.OpenFile(calc, 2);
    }

    protected Controller Panel
    {
        get
        {
            if (controller is null)
            {
                controller = new Controller(ide, settings, data.Path);
                controller.Connection.Create = (s, _) => s.DemoMode ? new DemoClient(1, 1) : server;
            }
            return controller;
        }
    }

    /// <summary>As if the IDE was closed and opened again.</summary>
    protected void Restart()
    {
        controller?.Dispose();
        controller = null;
    }

    public void Dispose()
    {
        controller?.Dispose();
        temp.Dispose();
        data.Dispose();
    }

    protected Task<object?> Send(object message) => Panel.HandleAsync(JObject.FromObject(message));

    protected JObject State()
    {
        for (var attempt = 0; ; attempt++)
        {
            try
            {
                return JObject.Parse(JsonConvert.SerializeObject(Panel.Panel.View(), Json.Panel));
            }
            catch (InvalidOperationException) when (attempt < 20)
            {
                Thread.Sleep(5); // a list changed meanwhile: here, unlike in Visual Studio, the agent works in other threads
            }
        }
    }

    protected async Task ProposeAsync(string text = "Fix Add")
    {
        await Send(new { type = "mode", mode = "edit" });
        await Send(new { type = "send", text });
    }

    protected static ToolCall Call(string id, string name, object arguments) => new(id, name, JObject.FromObject(arguments));
}
