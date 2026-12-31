using System.Net;
using System.Net.Http;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Text;

namespace Patogramer.Core;

/// <summary>A request to an application the agent has started.</summary>
public sealed record AppCall(string Url, string Method, IReadOnlyDictionary<string, string> Headers, string? Body);

/// <summary>
/// The applications the agent starts to try its work: they stay on in its copy of the project until it stops them or its
/// task ends. It can only call those, at the port each one was given.
/// </summary>
/// <param name="startTime">How long to wait for one to listen on its port.</param>
/// <param name="settleTime">Without a port to wait for: time for it to fail, if it is going to.</param>
/// <param name="launch">Where they run, if not in this computer: behind something that listens before they do (Docker).</param>
public sealed class Apps(TimeSpan? startTime = null, TimeSpan? settleTime = null, StartProgram? launch = null) : IDisposable
{
    private const int MaxApps = 3;
    private const int MaxBody = 2_000_000;
    private static readonly TimeSpan Poll = TimeSpan.FromMilliseconds(250);
    private static readonly TimeSpan CallTime = TimeSpan.FromSeconds(60);
    private static readonly string[] Methods = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"];
    private static readonly string[] LocalNames = ["localhost", "127.0.0.1", "[::1]"];
    private readonly TimeSpan startTime = startTime ?? TimeSpan.FromMinutes(2);
    private readonly TimeSpan settleTime = settleTime ?? TimeSpan.FromSeconds(3);
    private readonly List<App> all = [];

    /// <param name="Port">Where it should listen.</param>
    private sealed record App(string Id, int? Port, RunningProgram Program)
    {
        /// <summary>The address it listens on, once it does.</summary>
        public string? Host { get; set; }

        public bool IsRunning => !Program.Ended.IsCompleted;

        /// <summary>What it has written since somebody looked.</summary>
        public string News() => Workspace.Normalize(Check.Tail(Check.StripAnsi(Program.TakeOutput()))).Trim() is { Length: > 0 } text ? text : "(it has written nothing new)";
    }

    public async Task<string> StartAsync(string command, int? port, string folder, IReadOnlyDictionary<string, string> environment, CancellationToken ct)
    {
        if (all.Count(a => a.IsRunning) >= MaxApps)
        {
            throw new ToolException($"there are {MaxApps} applications running: stop one with stop_app.");
        }
        if (port > IPEndPoint.MaxPort)
        {
            throw new ToolException($"{port} is not a port.");
        }
        if (port is { } wanted && Listening(wanted) is not null)
        {
            throw new ToolException($"port {port} is already in use by another program, that is not yours: choose another port.");
        }
        var app = new App($"app{all.Count + 1}", port, (launch ?? Check.StartProgram)(command, folder, environment, Permissions.IsCredential, port));
        all.Add(app);
        var limit = port is null ? settleTime : startTime;
        var until = DateTime.UtcNow + limit;
        while (app.IsRunning && DateTime.UtcNow < until)
        {
            app.Host = port is { } own && Listening(own) is { } host && (launch is null || await StaysAsync(host, own)) ? host : null;
            if (app.Host is not null)
            {
                return $"{app.Id} listens on port {port}. Call it with call_app at http://localhost:{port}/.\n{app.News()}";
            }
            await Task.WhenAny(app.Program.Ended, Task.Delay(Poll, ct));
            ct.ThrowIfCancellationRequested();
        }
        if (!app.IsRunning)
        {
            return $"It ended by itself (exit code {await app.Program.Ended}).\n{app.News()}";
        }
        if (port is null)
        {
            return $"{app.Id} is running.\n{app.News()}";
        }
        await StopAsync(app);
        return $"It did not listen on port {port} in {limit.TotalSeconds:0} seconds, and was stopped.\n{app.News()}";
    }

    public async Task<string> OutputAsync(string? id)
    {
        var app = Find(id);
        return $"{app.Id} {(app.IsRunning ? "is running" : $"has ended (exit code {await app.Program.Ended})")}.\n{app.News()}";
    }

    public async Task<string> StopAsync(string? id)
    {
        var app = Find(id);
        await StopAsync(app);
        return $"{app.Id} is stopped.\n{app.News()}";
    }

    private static async Task StopAsync(App app)
    {
        app.Program.Stop();
        await Task.WhenAny(app.Program.Ended, Task.Delay(5000));
    }

    /// <summary>Sends a request to one of the applications, and to nothing else: neither another port nor another computer.</summary>
    public async Task<string> CallAsync(AppCall call, int limit, CancellationToken ct)
    {
        var (url, host) = Reach(call.Url);
        if (!Methods.Contains(call.Method))
        {
            throw new ToolException($"\"method\" must be one of: {string.Join(", ", Methods)}.");
        }
        return await SendAsync(call, url, new UriBuilder(url) { Host = host }.Uri, limit, ct);
    }

    /// <summary>Whether an address is of one of the applications.</summary>
    public bool IsMine(string address)
    {
        try
        {
            return Reach(address).Host.Length > 0;
        }
        catch (ToolException)
        {
            return false;
        }
    }

    /// <summary>The address of one of the applications, and where it listens.</summary>
    public (Uri Url, string Host) Reach(string address)
    {
        if (!Uri.TryCreate(address, UriKind.Absolute, out var url))
        {
            throw new ToolException($"{address} is not an address.");
        }
        var local = LocalNames.Contains(url.Host, StringComparer.OrdinalIgnoreCase) && (url.Scheme == Uri.UriSchemeHttp || url.Scheme == Uri.UriSchemeHttps);
        var callable = all.Where(a => a.Host is not null && a.IsRunning).ToList();
        if ((local ? callable.Find(a => a.Port == url.Port) : null) is not { } app)
        {
            var mine = string.Join(", ", callable.Select(a => $"http://localhost:{a.Port}/"));
            throw new ToolException($"only the applications you have started can be called{(mine.Length > 0 ? $": {mine}" : ". Start one with start_app, with its port")}.");
        }
        return (url, app.Host!);
    }

    private static async Task<string> SendAsync(AppCall call, Uri url, Uri address, int limit, CancellationToken ct)
    {
        using var handler = new HttpClientHandler
        {
            AllowAutoRedirect = false, UseProxy = false, UseCookies = false,
            // Its certificate is one for development, that nobody has signed; and it never leaves this computer.
            ServerCertificateCustomValidationCallback = (_, _, _, _) => true,
        };
        using var client = new HttpClient(handler) { Timeout = Timeout.InfiniteTimeSpan };
        using var request = new HttpRequestMessage(new HttpMethod(call.Method), address);
        request.Headers.Host = url.Authority;
        request.Headers.ExpectContinue = false;
        if (call.Body is not null)
        {
            request.Content = new ByteArrayContent(Encoding.UTF8.GetBytes(call.Body));
            request.Content.Headers.TryAddWithoutValidation(
                "Content-Type", call.Headers.FirstOrDefault(h => h.Key.Equals("content-type", StringComparison.OrdinalIgnoreCase)).Value ?? "application/json");
        }
        foreach (var header in call.Headers.Where(h => !h.Key.Equals("content-type", StringComparison.OrdinalIgnoreCase)))
        {
            request.Headers.TryAddWithoutValidation(header.Key, header.Value);
        }
        using var time = CancellationTokenSource.CreateLinkedTokenSource(ct);
        time.CancelAfter(CallTime);
        try
        {
            using var response = await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, time.Token);
            // .NET Framework cannot cancel a read that is waiting: closing the response does it.
            using var stop = time.Token.Register(response.Dispose);
            return Describe(response, await ReadAsync(await response.Content.ReadAsStreamAsync()), limit);
        }
        catch (Exception) when (time.IsCancellationRequested && !ct.IsCancellationRequested)
        {
            throw new ToolException($"it did not answer in {CallTime.TotalSeconds:0} seconds.");
        }
        catch (HttpRequestException ex)
        {
            throw new ToolException(ex.GetBaseException().Message); // the first one only says that it failed
        }
    }

    private static async Task<byte[]> ReadAsync(Stream stream)
    {
        using var content = new MemoryStream();
        var buffer = new byte[16_384];
        int read;
        while (content.Length < MaxBody && (read = await stream.ReadAsync(buffer, 0, buffer.Length)) > 0)
        {
            content.Write(buffer, 0, read);
        }
        return content.ToArray();
    }

    private static string Describe(HttpResponseMessage response, byte[] content, int limit)
    {
        var text = Array.IndexOf(content, (byte)0) < 0 ? Encoding.UTF8.GetString(content) : $"({content.Length} bytes that are not text)";
        var headers = response.Headers.Concat(response.Content.Headers).Where(h => h.Key is not ("Date" or "Connection")).Select(h => $"{h.Key}: {string.Join("; ", h.Value)}");
        var head = string.Join("\n", headers.Prepend($"{(int)response.StatusCode} {response.ReasonPhrase}".Trim()));
        var room = Math.Max(0, limit - head.Length - 60);
        return $"{head}\n\n{(text.Length > room ? $"{text.Substring(0, room)}\n(cut: {text.Length} characters)" : text.Length > 0 ? text : "(empty)")}";
    }

    /// <summary>The address of this computer where something listens on a port, if something does.</summary>
    private static string? Listening(int port)
    {
        var open = IPGlobalProperties.GetIPGlobalProperties().GetActiveTcpListeners().Where(e => e.Port == port).Select(e => e.Address).ToList();
        return open.Any(a => a.Equals(IPAddress.Loopback) || a.Equals(IPAddress.Any)) ? "127.0.0.1"
            : open.Any(a => a.Equals(IPAddress.IPv6Loopback) || a.Equals(IPAddress.IPv6Any)) ? "[::1]"
            : null;
    }

    /// <summary>Whether what listens there does not hang up at once.</summary>
    private static async Task<bool> StaysAsync(string host, int port)
    {
        var address = IPAddress.Parse(host.Trim('[', ']'));
        using var client = new TcpClient(address.AddressFamily);
        try
        {
            await client.ConnectAsync(address, port);
            var read = client.GetStream().ReadAsync(new byte[1], 0, 1);
            return await Task.WhenAny(read, Task.Delay(300)) != read;
        }
        catch (Exception ex) when (ex is SocketException or IOException)
        {
            return false;
        }
    }

    private App Find(string? id) => id is null
        ? all.LastOrDefault() ?? throw new ToolException("you have not started anything with start_app.")
        : all.Find(a => a.Id == id) ?? throw new ToolException($"there is no {id}. There are: {(all.Count > 0 ? string.Join(", ", all.Select(a => a.Id)) : "none")}.");

    /// <summary>Stops them all: the task has ended.</summary>
    public void Dispose() => all.ForEach(app => app.Program.Stop());
}
