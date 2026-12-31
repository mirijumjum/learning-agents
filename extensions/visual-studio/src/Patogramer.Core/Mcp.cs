using System.ComponentModel;
using System.Diagnostics;
using System.Net.Http;
using System.Text;
using System.Text.RegularExpressions;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace Patogramer.Core;

/// <summary>One MCP server, as other programs write it too. "${env:NAME}" takes a value from the environment.</summary>
public sealed record McpSettings(
    string? Command = null, IReadOnlyList<string>? Args = null, IReadOnlyDictionary<string, string>? Env = null, string? Url = null, IReadOnlyDictionary<string, string>? Headers = null)
{
    /// <summary>What a server runs or where it is, to compare with what the company allows.</summary>
    public string Describe() => Url ?? string.Join(" ", new[] { Command ?? "" }.Concat(Args ?? [])).Trim();

    /// <summary>The company allows a command or an address by its beginning, or everything with "*".</summary>
    public bool IsAllowed(IReadOnlyList<string> allowed)
    {
        var what = Describe();
        return what.Length > 0 && allowed.Any(entry => entry == "*" || what == entry
            || (entry.Length > 0 && what.StartsWith(entry, StringComparison.Ordinal) && (entry[entry.Length - 1] is '/' or ' ' || what[entry.Length] is ' ' or '/' or '?')));
    }

    internal static string Fill(string text) => Regex.Replace(text, @"\$\{env:([^}]+)\}", m => Environment.GetEnvironmentVariable(m.Groups[1].Value) ?? "");
}

/// <summary>A tool of a connected server, with the name the model uses for it.</summary>
public sealed record McpTool(McpServer Server, string Tool, ExternalTool Described);

/// <summary>
/// A small client of the Model Context Protocol: it connects the agent to the tools of other programs (issues, a
/// database, documentation...). Only what the agent needs: list the tools and call them, over a program's standard
/// input and output or over HTTP.
/// </summary>
public sealed class McpServer : IDisposable
{
    private const string Protocol = "2025-06-18";
    private static readonly TimeSpan StartTime = TimeSpan.FromSeconds(60); // npx may have to download it the first time
    private static readonly TimeSpan CallTime = TimeSpan.FromSeconds(120);
    private readonly ITransport transport;

    private McpServer(string name, ITransport transport)
    {
        Name = name;
        this.transport = transport;
    }

    private interface ITransport : IDisposable
    {
        Task<JObject> RequestAsync(string method, JObject parameters, CancellationToken ct);

        Task NotifyAsync(string method, CancellationToken ct);
    }

    public string Name { get; }

    public IReadOnlyList<(string Name, string Description, JObject Schema)> Tools { get; private set; } = [];

    public static async Task<McpServer> ConnectAsync(string name, McpSettings settings, CancellationToken ct)
    {
        var server = new McpServer(name, settings.Url is null ? new ProgramTransport(settings) : new HttpTransport(settings));
        try
        {
            await server.RequestAsync("initialize", new JObject
            {
                ["protocolVersion"] = Protocol,
                ["capabilities"] = new JObject(),
                ["clientInfo"] = new JObject { ["name"] = "patogramer", ["version"] = "1" },
            }, StartTime, ct);
            await server.transport.NotifyAsync("notifications/initialized", ct);
            var tools = new List<(string, string, JObject)>();
            string? cursor = null;
            do
            {
                var page = await server.RequestAsync("tools/list", cursor is null ? [] : new JObject { ["cursor"] = cursor }, StartTime, ct);
                foreach (var tool in (page["tools"] as JArray ?? []).OfType<JObject>().Where(t => t.Text("name") is not null))
                {
                    var schema = tool["inputSchema"] is JObject given ? (JObject)given.DeepClone() : [];
                    schema["type"] = "object";
                    tools.Add((tool.Text("name")!, tool.Text("description") ?? "", schema));
                }
                cursor = page.Text("nextCursor");
            }
            while (cursor is not null && tools.Count < 500);
            server.Tools = tools;
            return server;
        }
        catch
        {
            server.Dispose();
            throw;
        }
    }

    /// <summary>The text a tool gives back.</summary>
    public async Task<string> CallAsync(string tool, JObject arguments, CancellationToken ct)
    {
        var result = await RequestAsync("tools/call", new JObject { ["name"] = tool, ["arguments"] = arguments }, CallTime, ct);
        var text = string.Join("\n", (result["content"] as JArray ?? []).OfType<JObject>()
            .Select(part => (string?)part["text"] ?? (string?)(part["resource"] as JObject)?["text"] ?? $"({part["type"]})"));
        var all = text.Length > 0 ? text : result["structuredContent"]?.ToString(Formatting.None) ?? "(nothing)";
        return result.Value<bool?>("isError") == true ? $"Error: {all}" : all;
    }

    public void Dispose() => transport.Dispose();

    /// <summary>Names the model can use for the tools of several servers: letters, numbers, "_" and "-", up to 64, all different.</summary>
    public static Dictionary<string, McpTool> NameAll(IEnumerable<McpServer> servers, int max = 60)
    {
        var named = new Dictionary<string, McpTool>(StringComparer.Ordinal);
        foreach (var (server, tool) in servers.SelectMany(s => s.Tools.Select(t => (s, t))).Take(max))
        {
            var start = Regex.Replace($"{server.Name}__{tool.Name}", "[^A-Za-z0-9_-]", "_");
            start = start.Length > 60 ? start.Substring(0, 60) : start;
            var name = start;
            for (var i = 2; named.ContainsKey(name); i++)
            {
                name = $"{start}_{i}";
            }
            var description = tool.Description.Length > 1000 ? tool.Description.Substring(0, 1000) : tool.Description;
            named[name] = new McpTool(server, tool.Name, new ExternalTool(name, description, tool.Schema));
        }
        return named;
    }

    /// <summary>Waits for an answer, but not for ever.</summary>
    private async Task<JObject> RequestAsync(string method, JObject parameters, TimeSpan limit, CancellationToken ct)
    {
        using var stop = CancellationTokenSource.CreateLinkedTokenSource(ct);
        stop.CancelAfter(limit);
        try
        {
            return await transport.RequestAsync(method, parameters, stop.Token);
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            throw new TimeoutException(T("It took too long to answer."));
        }
    }

    private static JObject ResultOf(JObject reply) =>
        reply["error"] is JObject error ? throw new InvalidOperationException((string?)error["message"] ?? "error") : reply["result"] as JObject ?? [];

    private static JObject Parse(string text)
    {
        using var reader = new JsonTextReader(new StringReader(text)) { DateParseHandling = DateParseHandling.None };
        return JObject.Load(reader);
    }

    private static string Message(JObject message)
    {
        message["jsonrpc"] = "2.0";
        return message.ToString(Formatting.None);
    }

    /// <summary>A program on this computer: one JSON message per line.</summary>
    private sealed class ProgramTransport : ITransport
    {
        private readonly Process process;
        private readonly Dictionary<int, TaskCompletionSource<JObject>> waiting = [];
        private readonly StringBuilder errors = new();
        private readonly SemaphoreSlim writing = new(1, 1);
        private int nextId;
        private Exception? ended;

        public ProgramTransport(McpSettings settings)
        {
            if (string.IsNullOrWhiteSpace(settings.Command))
            {
                throw new InvalidOperationException(T("It needs a command or a url."));
            }
            // npx and the like are .cmd files, that only the shell can run.
            var line = string.Join(" ", new[] { settings.Command! }.Concat(settings.Args ?? []).Select(a => Quote(McpSettings.Fill(a))));
            var start = new ProcessStartInfo("cmd.exe", $"/d /s /c \"{line}\"")
            {
                RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true, UseShellExecute = false, CreateNoWindow = true,
                StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8,
                WorkingDirectory = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
            };
            foreach (var pair in settings.Env ?? new Dictionary<string, string>())
            {
                start.EnvironmentVariables[pair.Key] = McpSettings.Fill(pair.Value);
            }
            process = Process.Start(start)!;
            _ = Task.Run(ReadAsync);
            _ = Task.Run(async () =>
            {
                while (await process.StandardError.ReadLineAsync() is { } text)
                {
                    lock (errors)
                    {
                        errors.AppendLine(text);
                        errors.Remove(0, Math.Max(0, errors.Length - 500));
                    }
                }
            });
        }

        private static string Quote(string text) => text.IndexOfAny([' ', '\t', '&', '|', '<', '>', '^', '"', '%', '(', ')']) >= 0 ? $"\"{text.Replace("\"", "\"\"")}\"" : text;

        private async Task ReadAsync()
        {
            Exception? problem = null;
            try
            {
                while (await process.StandardOutput.ReadLineAsync() is { } line)
                {
                    await ReceiveAsync(line);
                }
            }
            catch (Exception ex) when (ex is IOException or ObjectDisposedException or InvalidOperationException)
            {
                problem = ex;
            }
            string code;
            try
            {
                code = process.WaitForExit(1000) ? process.ExitCode.ToString() : "?";
            }
            catch (InvalidOperationException)
            {
                code = "?"; // closed here
            }
            List<TaskCompletionSource<JObject>> left;
            lock (waiting)
            {
                string said;
                lock (errors)
                {
                    said = errors.ToString().Trim();
                }
                ended = problem ?? new InvalidOperationException(T("It ended with code {0}. {1}", code, said));
                left = [.. waiting.Values];
                waiting.Clear();
            }
            left.ForEach(w => w.TrySetException(ended));
        }

        private async Task ReceiveAsync(string line)
        {
            JObject message;
            try
            {
                message = Parse(line);
            }
            catch (JsonException)
            {
                return; // not a message
            }
            if (message["method"] is { } method && message["id"] is { } asked)
            {
                // It asks for something (a model, the folders...): nothing is offered.
                await WriteAsync((string?)method == "ping"
                    ? new JObject { ["id"] = asked, ["result"] = new JObject() }
                    : new JObject { ["id"] = asked, ["error"] = new JObject { ["code"] = -32601, ["message"] = "Not supported" } });
            }
            else if (message["id"] is { Type: JTokenType.Integer } id)
            {
                TaskCompletionSource<JObject>? found;
                lock (waiting)
                {
                    if (waiting.TryGetValue((int)id, out found))
                    {
                        waiting.Remove((int)id);
                    }
                }
                found?.TrySetResult(message);
            }
        }

        private async Task WriteAsync(JObject message)
        {
            var bytes = Encoding.UTF8.GetBytes(Message(message) + "\n");
            await writing.WaitAsync();
            try
            {
                var input = process.StandardInput.BaseStream;
                await input.WriteAsync(bytes, 0, bytes.Length);
                await input.FlushAsync();
            }
            catch (Exception ex) when (ex is IOException or ObjectDisposedException or InvalidOperationException)
            {
                // it ended: those who wait are told
            }
            finally
            {
                writing.Release();
            }
        }

        public async Task<JObject> RequestAsync(string method, JObject parameters, CancellationToken ct)
        {
            var reply = new TaskCompletionSource<JObject>(TaskCreationOptions.RunContinuationsAsynchronously);
            int id;
            lock (waiting)
            {
                if (ended is not null)
                {
                    throw ended;
                }
                id = ++nextId;
                waiting[id] = reply;
            }
            using (ct.Register(() => reply.TrySetCanceled()))
            {
                await WriteAsync(new JObject { ["id"] = id, ["method"] = method, ["params"] = parameters });
                return ResultOf(await reply.Task);
            }
        }

        public Task NotifyAsync(string method, CancellationToken ct) => WriteAsync(new JObject { ["method"] = method });

        public void Dispose()
        {
            try
            {
                if (!process.HasExited)
                {
                    Process.Start(new ProcessStartInfo("taskkill", $"/pid {process.Id} /T /F") { CreateNoWindow = true, UseShellExecute = false })?.Dispose();
                }
            }
            catch (Exception ex) when (ex is Win32Exception or InvalidOperationException)
            {
                // it ended meanwhile
            }
        }
    }

    /// <summary>A service: every message is a POST, answered with JSON or with a stream of events.</summary>
    private sealed class HttpTransport : ITransport
    {
        private readonly HttpClient http;
        private readonly Uri url;
        private readonly Dictionary<string, string> headers;
        private int nextId;

        public HttpTransport(McpSettings settings)
        {
            url = ServerClient.CheckAddress(McpSettings.Fill(settings.Url!));
            headers = (settings.Headers ?? new Dictionary<string, string>()).ToDictionary(h => h.Key, h => McpSettings.Fill(h.Value));
            http = new HttpClient(new HttpClientHandler { AllowAutoRedirect = false }) { Timeout = Timeout.InfiniteTimeSpan };
        }

        private async Task<HttpResponseMessage> PostAsync(JObject message, CancellationToken ct)
        {
            using var request = new HttpRequestMessage(HttpMethod.Post, url) { Content = new StringContent(Message(message), Encoding.UTF8, "application/json") };
            request.Headers.TryAddWithoutValidation("Accept", "application/json, text/event-stream");
            foreach (var header in headers)
            {
                request.Headers.TryAddWithoutValidation(header.Key, header.Value);
            }
            var response = await http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, ct);
            if (response.Headers.TryGetValues("Mcp-Session-Id", out var session))
            {
                headers["Mcp-Session-Id"] = session.First();
            }
            if (response.IsSuccessStatusCode)
            {
                return response;
            }
            using (response)
            {
                var text = await response.Content.ReadAsStringAsync();
                throw new InvalidOperationException($"HTTP {(int)response.StatusCode}: {(text.Length > 300 ? text.Substring(0, 300) : text)}");
            }
        }

        public async Task<JObject> RequestAsync(string method, JObject parameters, CancellationToken ct)
        {
            var id = ++nextId;
            using var response = await PostAsync(new JObject { ["id"] = id, ["method"] = method, ["params"] = parameters }, ct);
            using var closing = ct.Register(response.Dispose);
            try
            {
                var result = ResultOf(response.Content.Headers.ContentType?.MediaType == "text/event-stream"
                    ? await FromEventsAsync(response, id)
                    : Parse(await response.Content.ReadAsStringAsync()));
                if (method == "initialize")
                {
                    headers["MCP-Protocol-Version"] = (string?)result["protocolVersion"] ?? Protocol;
                }
                return result;
            }
            catch (Exception) when (ct.IsCancellationRequested)
            {
                throw new OperationCanceledException(ct);
            }
        }

        /// <summary>The answer with this id, among the events of a response.</summary>
        private static async Task<JObject> FromEventsAsync(HttpResponseMessage response, int id)
        {
            using var reader = new StreamReader(await response.Content.ReadAsStreamAsync(), Encoding.UTF8);
            var data = new List<string>();
            while (await reader.ReadLineAsync() is { } line)
            {
                if (line.StartsWith("data:", StringComparison.Ordinal))
                {
                    data.Add(line.Substring(5).Trim());
                }
                else if (line.Length == 0 && data.Count > 0)
                {
                    var message = Parse(string.Join("\n", data));
                    data.Clear();
                    if (message["method"] is null && message["id"] is { Type: JTokenType.Integer } answered && (int)answered == id)
                    {
                        return message;
                    }
                }
            }
            throw new InvalidOperationException(T("The answer was cut off before the end."));
        }

        public async Task NotifyAsync(string method, CancellationToken ct) => (await PostAsync(new JObject { ["method"] = method }, ct)).Dispose();

        public void Dispose() => http.Dispose();
    }
}
