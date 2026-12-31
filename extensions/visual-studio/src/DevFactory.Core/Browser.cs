using System.Net.WebSockets;
using System.Text;
using System.Text.RegularExpressions;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace DevFactory.Core;

/// <param name="Phone">As it is seen on a phone.</param>
/// <param name="Screenshot">The model sees images.</param>
/// <param name="Mine">Whether an address is of an application of the agent.</param>
public sealed record Look(string Url, bool Phone, bool Screenshot, Func<string, bool> Mine);

/// <summary>
/// Opens a page of an application of the agent in the browser of this computer, with nobody seeing it, and says what it
/// shows. The browser starts with a profile of its own, that is deleted: it has no session nor password of the developer.
/// </summary>
public static class Browser
{
    private const string ReadPage = "JSON.stringify([location.href, document.title, document.body ? document.body.innerText : ''])";
    private static readonly TimeSpan StartTime = TimeSpan.FromSeconds(20);
    private static readonly TimeSpan LoadTime = TimeSpan.FromSeconds(30);

    /// <summary>Without requests for this long, the page is ready.</summary>
    private static readonly TimeSpan Quiet = TimeSpan.FromMilliseconds(700);
    private static readonly TimeSpan MaxQuiet = TimeSpan.FromSeconds(6);
    private static readonly TimeSpan Poll = TimeSpan.FromMilliseconds(100);

    /// <summary>Edge or Chrome, if there is one.</summary>
    public static string? Find(Func<string, bool>? exists = null) =>
        new[] { "ProgramFiles(x86)", "ProgramW6432", "ProgramFiles", "LOCALAPPDATA" }.Select(Environment.GetEnvironmentVariable).Where(f => !string.IsNullOrEmpty(f))
            .SelectMany(folder => new[] { @"Microsoft\Edge\Application\msedge.exe", @"Google\Chrome\Application\chrome.exe" }.Select(name => Path.Combine(folder!, name)))
            .FirstOrDefault(exists ?? File.Exists);

    /// <summary>What a page shows once its scripts have run.</summary>
    public static async Task<ToolResult> LookAsync(Look look, int limit, CancellationToken ct)
    {
        var browser = Find() ?? throw new ToolException("there is no Edge nor Chrome in this computer: use call_app instead, and say in the final answer that the page was not seen.");
        ct.ThrowIfCancellationRequested();
        var profile = Path.Combine(Path.GetTempPath(), $"devfactory-browser-{Guid.NewGuid():N}");
        Directory.CreateDirectory(profile);
        string[] arguments =
        [
            "--headless=new", "--remote-debugging-port=0", $"--user-data-dir={profile}", "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-background-networking",
            "--disable-sync", "--mute-audio", "about:blank",
        ];
        var program = Processes.Start(browser, string.Join(" ", arguments.Select(Processes.Quote)), profile, merge: true, keep: 10_000);
        try
        {
            using var devtools = await ConnectAsync(program, Path.Combine(profile, "DevToolsActivePort"), ct);
            var result = await LookAsync(devtools, look, limit, ct);
            await Task.WhenAny(devtools.CloseAsync(), Task.Delay(1000));
            return result;
        }
        catch (Exception) when (ct.IsCancellationRequested)
        {
            throw new OperationCanceledException(ct);
        }
        finally
        {
            await Task.WhenAny(program.Ended, Task.Delay(3000));
            program.Stop();
            await Task.WhenAny(program.Ended, Task.Delay(5000));
            await DeleteAsync(profile);
        }
    }

    /// <summary>The browser writes in its profile the port it has chosen, and the address in it, that only who reads it knows.</summary>
    private static async Task<Devtools> ConnectAsync(RunningProgram program, string file, CancellationToken ct)
    {
        for (var until = DateTime.UtcNow + StartTime; DateTime.UtcNow < until && !program.Ended.IsCompleted; await Task.Delay(Poll, ct))
        {
            try
            {
                if (File.Exists(file) && File.ReadAllLines(file) is { Length: >= 2 } lines && int.TryParse(lines[0], out var port))
                {
                    return await Devtools.ConnectAsync(new Uri($"ws://127.0.0.1:{port}{lines[1]}"), ct);
                }
            }
            catch (IOException)
            {
                // it is still writing it
            }
        }
        throw new ToolException("the browser could not be started: use call_app instead, and say in the final answer that the page was not seen.");
    }

    private static async Task<ToolResult> LookAsync(Devtools devtools, Look look, int limit, CancellationToken ct)
    {
        await devtools.SendAsync("Browser.setDownloadBehavior", new { behavior = "deny" }, ct);
        var target = (string)(await devtools.SendAsync("Target.createTarget", new { url = "about:blank" }, ct))["targetId"]!;
        devtools.Session = (string?)(await devtools.SendAsync("Target.attachToTarget", new { targetId = target, flatten = true }, ct))["sessionId"];
        foreach (var domain in new[] { "Page", "Runtime", "Log", "Network" })
        {
            await devtools.SendAsync($"{domain}.enable", null, ct);
        }
        if (look.Url.StartsWith("https:", StringComparison.OrdinalIgnoreCase))
        {
            await devtools.SendAsync("Security.setIgnoreCertificateErrors", new { ignore = true }, ct); // its certificate is one for development, that nobody has signed
        }
        await devtools.SendAsync("Emulation.setDeviceMetricsOverride", new { width = look.Phone ? 390 : 1280, height = look.Phone ? 844 : 800, deviceScaleFactor = 1, mobile = look.Phone }, ct);
        if ((string?)(await devtools.SendAsync("Page.navigate", new { url = look.Url }, ct))["errorText"] is { Length: > 0 } error)
        {
            throw new ToolException($"the page could not be opened: {error}");
        }
        var events = devtools.Events;
        await UntilAsync(() => events.Loaded, LoadTime, ct);
        await UntilAsync(() => events.IsQuiet(Quiet), MaxQuiet, ct);
        var shown = await devtools.SendAsync("Runtime.evaluate", new { expression = ReadPage, returnByValue = true }, ct);
        var page = JArray.Parse((string?)shown.SelectToken("result.value") ?? "[\"\",\"\",\"\"]").Select(p => (string)p!).ToList();
        if (!look.Mine(page[0])) // what others have there is not to be sent
        {
            return $"The page went to another place, {page[0].Split('?', '#')[0]}, that is not of your applications: it was not read.{events.Describe()}";
        }
        var image = look.Screenshot ? (string?)(await devtools.SendAsync("Page.captureScreenshot", new { format = "jpeg", quality = 70 }, ct))["data"] : null;
        return new ToolResult(Describe(page, events, limit, image is not null), Image: image);
    }

    private static async Task UntilAsync(Func<bool> done, TimeSpan limit, CancellationToken ct)
    {
        for (var until = DateTime.UtcNow + limit; !done() && DateTime.UtcNow < until;)
        {
            await Task.Delay(Poll, ct);
        }
    }

    private static string Describe(IReadOnlyList<string> page, PageEvents events, int limit, bool image)
    {
        var head = $"{page[0]}{(events.Status is { } status ? $" ({status})" : "")}\nTitle: {(page[1].Length > 0 ? page[1] : "(none)")}"
            + (events.Loaded ? "" : "\nIt had not finished loading.") + (image ? "\nIts screenshot goes with this answer." : "") + events.Describe();
        var text = Regex.Replace(Regex.Replace(page[2], @"[ \t]+\n", "\n"), @"\n{3,}", "\n\n").Trim();
        var room = Math.Max(0, limit - head.Length - 80);
        return $"{head}\nText:\n{(text.Length > room ? $"{text.Substring(0, room)}\n(cut: {text.Length} characters)" : text.Length > 0 ? text : "(the page shows no text)")}";
    }

    /// <summary>Its last processes may still have a file open.</summary>
    private static async Task DeleteAsync(string folder)
    {
        for (var i = 0; i < 10; i++)
        {
            try
            {
                Directory.Delete(folder, recursive: true);
                return;
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                await Task.Delay(200);
            }
        }
    }
}

/// <summary>What went wrong in a page, by the events of the browser.</summary>
public sealed class PageEvents
{
    private const int MaxProblems = 30;
    private const int MaxProblem = 500;
    private readonly object door = new();
    private readonly List<string> problems = [];
    private readonly Dictionary<string, string> urls = [];
    private readonly HashSet<string> pending = [];
    private DateTime lastChange = DateTime.UtcNow;

    public bool Loaded { get; private set; }

    public int? Status { get; private set; }

    public bool IsQuiet(TimeSpan time)
    {
        lock (door)
        {
            return pending.Count == 0 && DateTime.UtcNow - lastChange >= time;
        }
    }

    public string Describe()
    {
        lock (door)
        {
            return problems.Count > 0 ? $"\nProblems:\n{string.Join("\n", problems.Select(p => $"- {p}"))}" : "\nNo errors in its console, and no request failed.";
        }
    }

    public void On(string method, JObject data)
    {
        lock (door)
        {
            string Text(string path) => data.SelectToken(path)?.ToString() ?? "";
            var id = Text("requestId");
            switch (method)
            {
                case "Page.loadEventFired":
                    Loaded = true;
                    break;
                case "Runtime.exceptionThrown":
                    Add("error", Text("exceptionDetails.exception.description") is { Length: > 0 } description ? description : Text("exceptionDetails.text"));
                    break;
                case "Runtime.consoleAPICalled" when Text("type") is "error" or "warning" or "assert":
                    Add(Text("type"), string.Join(" ", (data["args"] as JArray ?? []).Select(a => (a["value"] ?? a["description"]) is { } value ? value.Type == JTokenType.String ? (string)value! : value.ToString(Formatting.None) : "")));
                    break;
                case "Log.entryAdded" when Text("entry.level") == "error" && Text("entry.source") != "network": // those come below, with their address
                    Add("error", Text("entry.text"));
                    break;
                case "Network.requestWillBeSent":
                    urls[id] = Text("request.url");
                    pending.Add(id);
                    lastChange = DateTime.UtcNow;
                    break;
                case "Network.responseReceived":
                    var status = (int?)data.SelectToken("response.status");
                    Status ??= Text("type") == "Document" ? status : null;
                    if (status >= 400)
                    {
                        Add("request", $"{status} {Text("response.url")}");
                    }
                    if (Text("type") == "EventSource")
                    {
                        End(id); // it never ends
                    }
                    break;
                case "Network.loadingFinished":
                    End(id);
                    break;
                case "Network.loadingFailed":
                    End(id);
                    if ((bool?)data["canceled"] != true)
                    {
                        Add("request", $"{Text("errorText")} {(urls.TryGetValue(id, out var url) ? url : "")}");
                    }
                    break;
            }
        }
    }

    private void End(string id)
    {
        pending.Remove(id);
        lastChange = DateTime.UtcNow;
    }

    private void Add(string kind, string text)
    {
        var line = $"{kind}: {(text.Length > MaxProblem ? text.Substring(0, MaxProblem) : text)}";
        if (problems.Count < MaxProblems && !problems.Contains(line))
        {
            problems.Add(line);
        }
    }
}

/// <summary>The DevTools protocol of the browser, through its port in this computer.</summary>
internal sealed class Devtools : IDisposable
{
    private static readonly TimeSpan AnswerTime = TimeSpan.FromSeconds(20);
    private readonly ClientWebSocket socket = new();
    private readonly SemaphoreSlim sending = new(1);
    private readonly Dictionary<int, TaskCompletionSource<JObject>> waiting = [];
    private int last;
    private bool ended;

    private Devtools()
    {
    }

    public PageEvents Events { get; } = new();

    /// <summary>The page that the requests are for.</summary>
    public string? Session { get; set; }

    public static async Task<Devtools> ConnectAsync(Uri address, CancellationToken ct)
    {
        var devtools = new Devtools();
        devtools.socket.Options.Proxy = null;
        try
        {
            await devtools.socket.ConnectAsync(address, ct);
        }
        catch (Exception ex)
        {
            devtools.Dispose();
            throw ex is WebSocketException ? new ToolException("the browser could not be reached.") : ex;
        }
        _ = Task.Run(devtools.ReadAsync);
        return devtools;
    }

    public async Task<JObject> SendAsync(string method, object? parameters, CancellationToken ct)
    {
        var answer = new TaskCompletionSource<JObject>(TaskCreationOptions.RunContinuationsAsynchronously);
        int id;
        lock (waiting)
        {
            if (ended)
            {
                throw new ToolException("the browser has closed.");
            }
            waiting[id = ++last] = answer;
        }
        var message = new JObject { ["id"] = id, ["method"] = method, ["params"] = parameters is null ? new JObject() : JObject.FromObject(parameters) };
        if (Session is not null)
        {
            message["sessionId"] = Session;
        }
        await sending.WaitAsync(ct);
        try
        {
            await socket.SendAsync(new ArraySegment<byte>(Encoding.UTF8.GetBytes(message.ToString(Formatting.None))), WebSocketMessageType.Text, true, ct);
        }
        catch (Exception ex) when (ex is WebSocketException or ObjectDisposedException or InvalidOperationException)
        {
            throw new ToolException("the browser has closed.");
        }
        finally
        {
            sending.Release();
        }
        using var stop = CancellationTokenSource.CreateLinkedTokenSource(ct);
        var late = Task.Delay(AnswerTime, stop.Token);
        var first = await Task.WhenAny(answer.Task, late);
        ct.ThrowIfCancellationRequested();
        stop.Cancel();
        return first == answer.Task ? await answer.Task : throw new ToolException($"the browser did not answer ({method}).");
    }

    public async Task CloseAsync()
    {
        Session = null;
        try
        {
            await SendAsync("Browser.close", null, CancellationToken.None);
        }
        catch (ToolException)
        {
            // it has already closed
        }
    }

    private async Task ReadAsync()
    {
        try
        {
            var buffer = new byte[65_536];
            while (true)
            {
                using var message = new MemoryStream();
                WebSocketReceiveResult piece;
                do
                {
                    piece = await socket.ReceiveAsync(new ArraySegment<byte>(buffer), CancellationToken.None).ConfigureAwait(false);
                    message.Write(buffer, 0, piece.Count);
                }
                while (!piece.EndOfMessage);
                if (piece.MessageType == WebSocketMessageType.Close)
                {
                    break;
                }
                Take(JObject.Parse(Encoding.UTF8.GetString(message.ToArray())));
            }
        }
        catch (Exception)
        {
            // it has closed: who waits is told below
        }
        lock (waiting)
        {
            ended = true;
            foreach (var answer in waiting.Values)
            {
                answer.TrySetException(new ToolException("the browser has closed."));
                _ = answer.Task.Exception; // nobody may be waiting any more
            }
            waiting.Clear();
        }
    }

    private void Take(JObject message)
    {
        if ((int?)message["id"] is { } id)
        {
            TaskCompletionSource<JObject>? answer;
            lock (waiting)
            {
                if (waiting.TryGetValue(id, out answer))
                {
                    waiting.Remove(id);
                }
            }
            if (message["error"] is JObject error)
            {
                answer?.TrySetException(new ToolException($"the browser says: {(string?)error["message"]}"));
                _ = answer?.Task.Exception;
            }
            else
            {
                answer?.TrySetResult(message["result"] as JObject ?? []);
            }
        }
        else if ((string?)message["method"] is { } method)
        {
            if (method == "Page.javascriptDialogOpening") // it would wait for somebody
            {
                _ = SendAsync("Page.handleJavaScriptDialog", new { accept = false }, CancellationToken.None).ContinueWith(t => _ = t.Exception, TaskScheduler.Default);
            }
            Events.On(method, message["params"] as JObject ?? []);
        }
    }

    public void Dispose() => socket.Dispose();
}
