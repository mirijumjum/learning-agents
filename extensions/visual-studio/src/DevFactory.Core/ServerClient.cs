using System.Net;
using System.Net.Http.Headers;
using System.Text;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace DevFactory.Core;

public sealed class ApiException(HttpStatusCode status, string message, bool needsSignIn = false, string code = "") : Exception(message)
{
    public HttpStatusCode Status { get; } = status;

    /// <summary>The server asked for a (new) company sign-in.</summary>
    public bool NeedsSignIn { get; } = needsSignIn;

    /// <summary>Of the system, if the request did not arrive ("ECONNREFUSED").</summary>
    public string Code { get; } = code;
}

/// <summary>What the panel needs from Patogramer: the real server (ServerClient) or the demo (DemoClient).</summary>
public interface IDevFactoryApi : IDisposable
{
    string BaseUrl { get; }

    Task<ServerInfo> InfoAsync(CancellationToken ct);

    Task<WhoAmI> WhoAmIAsync(CancellationToken ct);

    Task<AskResponse> AskAsync(AskRequest request, CancellationToken ct);

    /// <summary>Like AskAsync, calling <paramref name="onText"/> with each piece as it arrives (servers with "ask_stream").</summary>
    Task<AskResponse> AskStreamAsync(AskRequest request, Action<string> onText, CancellationToken ct);

    /// <summary>One turn of the agent mode: what it says, or what it wants to do (servers with "agent").</summary>
    Task<AskResponse> AgentStreamAsync(AgentRequest request, Action<string> onText, CancellationToken ct);

    /// <summary>Sums up what the agent has done, when it no longer fits (servers with "agent_summary").</summary>
    Task<Summary> SummarizeAsync(SummaryRequest request, CancellationToken ct);

    /// <param name="onText">Gets all the model has written so far, each time there is more, if the server can tell.</param>
    Task<Proposal> ProposeAsync(ProposeRequest request, CancellationToken ct, Action<string>? onText = null);

    Task<Review> ReviewAsync(ReviewRequest request, CancellationToken ct);

    /// <summary>Writes a part of the project guide (servers with "project_guide").</summary>
    Task<GuidePart> WriteGuideAsync(GuideRequest request, CancellationToken ct);

    /// <summary>The tokens used between two days (2026-01-31): one's own, or everybody's for the managers (servers with "usage").</summary>
    Task<UsageReport> UsageAsync(string from, string to, bool everybody, CancellationToken ct);

    /// <summary>The week that ends on a day, for the managers (servers with "summary").</summary>
    Task<WeekSummary> WeekSummaryAsync(string to, CancellationToken ct);

    /// <summary>How the server is doing, for the managers (servers with "status").</summary>
    Task<ServerStatus> StatusAsync(CancellationToken ct);

    /// <summary>The local model in use (servers with "model_settings").</summary>
    Task<ModelSettings> ModelSettingsAsync(CancellationToken ct);

    /// <summary>The models of a model server.</summary>
    Task<FoundModels> FindModelsAsync(string url, CancellationToken ct);

    /// <summary>Uses another model from now on.</summary>
    Task<ModelSettings> SaveModelAsync(string url, string strong, string fast, CancellationToken ct);

    /// <summary>The tokens a month of somebody, or of everybody (null) (servers with "limits"). Null tokens take the limit away.</summary>
    Task SetLimitAsync(string? user, long? tokens, CancellationToken ct);

    /// <summary>Says whether an answer was good (servers with "feedback").</summary>
    Task RateAsync(Rating rating, CancellationToken ct);

    /// <summary>What goes at the cursor (servers with "complete").</summary>
    Task<Completion> CompleteAsync(CompleteRequest request, CancellationToken ct);

    /// <summary>What else to change after some edits (servers with "next_edit").</summary>
    Task<NextEdit> NextEditAsync(NextEditRequest request, CancellationToken ct);

    /// <summary>The rules and commands of the team (servers with "team").</summary>
    Task<TeamItems> TeamAsync(CancellationToken ct);

    /// <summary>Adds one (<paramref name="isNew"/>: there must be none with that name) or changes it.</summary>
    Task SaveTeamItemAsync(TeamItem item, bool isNew, CancellationToken ct);

    Task DeleteTeamItemAsync(string kind, string name, CancellationToken ct);
}

/// <summary>
/// Gives the bearer token for the server: the developer's company sign-in, the API token
/// or nothing. <c>forceRefresh</c> is true after the server rejected the last one.
/// </summary>
public delegate Task<string?> TokenProvider(bool forceRefresh, CancellationToken cancellationToken);

/// <summary>Talks to the DevFactory server. Never logs or stores the token it sends.</summary>
public sealed class ServerClient : IDevFactoryApi
{
    /// <summary>One JSON object in each line.</summary>
    private const string Lines = "application/x-ndjson";
    private readonly HttpClient http;
    private readonly TokenProvider tokens;

    public ServerClient(string address, TokenProvider tokens, HttpMessageHandler? handler = null, TimeSpan? timeout = null)
    {
        BaseUrl = CheckAddress(address).AbsoluteUri.TrimEnd('/') + "/";
        http = handler is null ? new HttpClient() : new HttpClient(handler);
        http.BaseAddress = new Uri(BaseUrl);
        http.Timeout = timeout ?? TimeSpan.FromMinutes(10); // a large proposal can take minutes
        this.tokens = tokens;
    }

    public string BaseUrl { get; }

    /// <summary>The model the developer chose, looked at in every request. Null: the server's usual one.</summary>
    public Func<string?> ChosenModel { get; set; } = () => null;

    /// <summary>Hides the passwords and keys of what goes to a model. Null: everything goes as it is.</summary>
    public Func<Secrets?> Secrets { get; set; } = () => null;

    /// <summary>The request with that token waits for its turn in the server, or no longer.</summary>
    public Action<CancellationToken, bool> OnWaiting { get; set; } = (_, _) => { };

    private T WithModel<T>(T request) where T : ModelRequest => (T)((ModelRequest)request with { Model = request.Model ?? ChosenModel() });

    /// <summary>The server address, refused if the token would travel in clear text beyond this machine.</summary>
    public static Uri CheckAddress(string address)
    {
        if (!Uri.TryCreate(address.Trim(), UriKind.Absolute, out var url))
        {
            throw new ArgumentException(T("\"{0}\" is not a valid address (for example https://devfactory.lan).", address));
        }
        return url.Scheme == Uri.UriSchemeHttps || (url.Scheme == Uri.UriSchemeHttp && url.IsLoopback)
            ? url
            : throw new ArgumentException(T("Use https:// for a server on another machine (http:// only for localhost): your sign-in travels in every request."));
    }

    public Task<ServerStatus> StatusAsync(CancellationToken ct) => SendAsync<ServerStatus>(HttpMethod.Get, "v1/status", null, ct);

    public Task<ModelSettings> ModelSettingsAsync(CancellationToken ct) => SendAsync<ModelSettings>(HttpMethod.Get, "v1/model", null, ct);

    public Task<FoundModels> FindModelsAsync(string url, CancellationToken ct) => SendAsync<FoundModels>(HttpMethod.Post, "v1/model/find", new { url }, ct);

    public Task<ModelSettings> SaveModelAsync(string url, string strong, string fast, CancellationToken ct) =>
        SendAsync<ModelSettings>(HttpMethod.Put, "v1/model", new { url, strong, fast }, ct);

    public Task<ServerInfo> InfoAsync(CancellationToken ct) => SendAsync<ServerInfo>(HttpMethod.Get, "v1/info", null, ct, authenticate: false);

    public Task<WhoAmI> WhoAmIAsync(CancellationToken ct) => SendAsync<WhoAmI>(HttpMethod.Get, "v1/whoami", null, ct);

    public Task<AskResponse> AskAsync(AskRequest request, CancellationToken ct) => ModelAsync<AskResponse>("v1/assist/ask", WithModel(request), ct);

    public Task<Summary> SummarizeAsync(SummaryRequest request, CancellationToken ct) => ModelAsync<Summary>("v1/assist/agent/summary", WithModel(request), ct);

    public Task<Proposal> ProposeAsync(ProposeRequest request, CancellationToken ct, Action<string>? onText = null) =>
        ModelAsync<Proposal>("v1/assist/propose", WithModel(request) with { Stream = onText is null ? null : true }, ct, onText, "changes");

    public Task<Review> ReviewAsync(ReviewRequest request, CancellationToken ct) => ModelAsync<Review>("v1/assist/review", WithModel(request), ct);

    public Task<GuidePart> WriteGuideAsync(GuideRequest request, CancellationToken ct) => ModelAsync<GuidePart>("v1/assist/guide", request, ct);

    public Task<UsageReport> UsageAsync(string from, string to, bool everybody, CancellationToken ct) =>
        SendAsync<UsageReport>(HttpMethod.Get, $"v1/usage{(everybody ? "/team" : "")}?from={Uri.EscapeDataString(from)}&to={Uri.EscapeDataString(to)}", null, ct);

    public Task<WeekSummary> WeekSummaryAsync(string to, CancellationToken ct) =>
        SendAsync<WeekSummary>(HttpMethod.Get, $"v1/usage/summary?to={Uri.EscapeDataString(to)}", null, ct);

    /// <summary>A JObject, so the nulls are sent: they mean something.</summary>
    public Task SetLimitAsync(string? user, long? tokens, CancellationToken ct) =>
        SendAsync<JObject>(HttpMethod.Put, "v1/usage/limits", new JObject { ["user"] = user, ["tokens"] = tokens }, ct);

    /// <summary>A JObject too: null takes the rating back.</summary>
    public Task RateAsync(Rating rating, CancellationToken ct) =>
        SendAsync<JObject>(HttpMethod.Post, "v1/feedback", new JObject { ["kind"] = rating.Kind, ["good"] = rating.Good, ["before"] = rating.Before }, ct);

    public Task<Completion> CompleteAsync(CompleteRequest request, CancellationToken ct) => ModelAsync<Completion>("v1/assist/complete", request, ct, "text");

    public Task<NextEdit> NextEditAsync(NextEditRequest request, CancellationToken ct) => ModelAsync<NextEdit>("v1/assist/next-edit", request, ct, "old", "new");

    public Task<TeamItems> TeamAsync(CancellationToken ct) => SendAsync<TeamItems>(HttpMethod.Get, "v1/team", null, ct);

    public Task SaveTeamItemAsync(TeamItem item, bool isNew, CancellationToken ct) =>
        SendAsync<JObject>(HttpMethod.Put, TeamPath(item.Kind, item.Name), new { text = item.Text, project = item.Project, mode = item.Mode, @new = isNew }, ct);

    public Task DeleteTeamItemAsync(string kind, string name, CancellationToken ct) => SendAsync<JObject>(HttpMethod.Delete, TeamPath(kind, name), null, ct);

    private static string TeamPath(string kind, string name) => $"v1/team/{Uri.EscapeDataString(kind)}/{Uri.EscapeDataString(name)}";

    public Task<AskResponse> AskStreamAsync(AskRequest request, Action<string> onText, CancellationToken ct) => StreamAsync("v1/assist/ask/stream", request, onText, ct);

    public Task<AskResponse> AgentStreamAsync(AgentRequest request, Action<string> onText, CancellationToken ct) => StreamAsync("v1/assist/agent/stream", request, onText, ct);

    private async Task<AskResponse> StreamAsync(string path, AskRequest request, Action<string> onText, CancellationToken ct)
    {
        var secrets = Secrets();
        using var response = await SendRawAsync(HttpMethod.Post, path, Hidden(WithModel(request), secrets), ct, true, stream: true);
        var answer = new StringBuilder();
        var last = await LinesAsync(response, item =>
        {
            if (item.Value<string>("delta") is { Length: > 0 } delta)
            {
                answer.Append(delta);
                onText(delta);
            }
            return item["calls"] is JArray || item.Value<bool?>("done") == true;
        }, ct);
        var calls = (last["calls"] as JArray)?.ToObject<List<ToolCall>>(JsonSerializer.Create(Json.Wire));
        secrets?.Written(new JArray(answer.ToString(), last["calls"] ?? ""));
        return new AskResponse(answer.ToString(), last.Value<int?>("tokens") ?? 0, calls is null ? null : secrets?.ShowInCalls(calls) ?? calls);
    }

    /// <summary>Reads an answer that comes in lines, each a JSON object, until <paramref name="isLast"/>. The server may first say that others go before.</summary>
    private async Task<JObject> LinesAsync(HttpResponseMessage response, Func<JObject, bool> isLast, CancellationToken ct)
    {
        var waiting = false;
        void Wait(bool now)
        {
            if (now != waiting)
            {
                waiting = now;
                OnWaiting(ct, now);
            }
        }
        // .NET Framework cannot cancel a read that is waiting: closing the response does it.
        using var stop = ct.Register(response.Dispose);
        try
        {
            using var reader = new StreamReader(await response.Content.ReadAsStreamAsync(), Encoding.UTF8);
            while (await reader.ReadLineAsync() is { } line)
            {
                if (line.Trim().Length == 0)
                {
                    continue;
                }
                var item = JsonConvert.DeserializeObject<JObject>(line, Json.Wire) ?? [];
                Wait(item.Value<bool?>("waiting") == true);
                if (item.Value<string>("error") is { Length: > 0 } error)
                {
                    var status = item.Value<int?>("status") ?? 502;
                    throw new ApiException((HttpStatusCode)status, $"{status}: {error}", item.Value<string>("auth") == "sign_in" || status == 401);
                }
                if (isLast(item))
                {
                    return item;
                }
            }
        }
        catch (Exception ex) when (ex is not ApiException && ct.IsCancellationRequested)
        {
            throw new OperationCanceledException(ct);
        }
        catch (Exception ex) when (ex is IOException or WebException or JsonException)
        {
            throw new ApiException(HttpStatusCode.BadGateway, T("The answer was cut off before the end."));
        }
        finally
        {
            Wait(false);
        }
        throw new ApiException(HttpStatusCode.BadGateway, T("The answer was cut off before the end."));
    }

    private static object Hidden(object request, Secrets? secrets) =>
        secrets is null ? request : secrets.Hide(JObject.FromObject(request, JsonSerializer.Create(Json.Wire)));

    /// <summary>Asks a model for something: without the passwords and keys of the code, and maybe after waiting for a turn.</summary>
    /// <param name="code">The parts of the answer that go to a file, where the real passwords and keys are put back.</param>
    private Task<TResult> ModelAsync<TResult>(string path, object request, CancellationToken ct, params string[] code) => ModelAsync<TResult>(path, request, ct, null, code);

    /// <param name="onText">Gets all the model has written so far, each time there is more.</param>
    private async Task<TResult> ModelAsync<TResult>(string path, object request, CancellationToken ct, Action<string>? onText, params string[] code)
    {
        var written = "";
        bool IsResult(JObject item)
        {
            var again = item.Value<bool?>("again") == true;
            if (again || item.Value<string>("delta") is { Length: > 0 })
            {
                written = again ? "" : written + item.Value<string>("delta");
                onText?.Invoke(written);
            }
            return item["result"] is JObject;
        }
        var secrets = Secrets();
        using var response = await SendRawAsync(HttpMethod.Post, path, Hidden(request, secrets), ct, true, stream: true, lines: true);
        var result = response.Content.Headers.ContentType?.MediaType == Lines
            ? (JObject)(await LinesAsync(response, IsResult, ct))["result"]!
            : Read<JObject>(response, await TextAsync(response, ct));
        if (secrets is not null)
        {
            secrets.Written(result);
            foreach (var name in code.Where(name => result[name] is not null))
            {
                result[name] = secrets.Show(result[name]!);
            }
        }
        return result.ToObject<TResult>(JsonSerializer.Create(Json.Wire))!;
    }

    private static async Task<string> TextAsync(HttpResponseMessage response, CancellationToken ct)
    {
        using var stop = ct.Register(response.Dispose);
        try
        {
            return await response.Content.ReadAsStringAsync();
        }
        catch (Exception) when (ct.IsCancellationRequested)
        {
            throw new OperationCanceledException(ct);
        }
        catch (Exception ex) when (ex is IOException or WebException or HttpRequestException)
        {
            throw new ApiException(HttpStatusCode.BadGateway, T("The answer was cut off before the end."));
        }
    }

    private async Task<TResult> SendAsync<TResult>(HttpMethod method, string path, object? body, CancellationToken ct, bool authenticate = true)
    {
        using var response = await SendRawAsync(method, path, body, ct, authenticate);
        return Read<TResult>(response, await response.Content.ReadAsStringAsync());
    }

    private TResult Read<TResult>(HttpResponseMessage response, string text)
    {
        try
        {
            return JsonConvert.DeserializeObject<TResult>(text, Json.Wire) ?? throw new ApiException(response.StatusCode, T("The server sent an empty answer."));
        }
        catch (JsonException)
        {
            // Another program on that port, or a proxy's page.
            throw new ApiException(response.StatusCode, T("What answers at {0} is not a DevFactory server.", BaseUrl));
        }
    }

    private async Task<HttpResponseMessage> SendRawAsync(HttpMethod method, string path, object? body, CancellationToken ct, bool authenticate, bool stream = false, bool lines = false)
    {
        for (var attempt = 0; ; attempt++)
        {
            using var request = new HttpRequestMessage(method, path);
            request.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));
            if (lines)
            {
                request.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue(Lines));
            }
            if (body is not null)
            {
                request.Content = new StringContent(JsonConvert.SerializeObject(body, Json.Wire), Encoding.UTF8, "application/json");
            }
            if (authenticate && await tokens(attempt > 0, ct) is { Length: > 0 } token)
            {
                request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
            }
            HttpResponseMessage response;
            try
            {
                response = await http.SendAsync(request, stream ? HttpCompletionOption.ResponseHeadersRead : HttpCompletionOption.ResponseContentRead, ct);
            }
            catch (HttpRequestException ex)
            {
                throw new ApiException(0, T("Cannot reach the DevFactory server at {0}: {1}", BaseUrl, (ex.InnerException ?? ex).Message), code: Diagnosis.CodeOf(ex));
            }
            catch (TaskCanceledException) when (!ct.IsCancellationRequested)
            {
                throw new ApiException(HttpStatusCode.RequestTimeout, T("The server took too long to answer."));
            }
            if (response.IsSuccessStatusCode)
            {
                return response;
            }
            var (message, signIn) = await ReadErrorAsync(response);
            var status = response.StatusCode;
            response.Dispose();
            if (status == HttpStatusCode.Unauthorized && authenticate && attempt == 0)
            {
                continue; // once more with a refreshed token: it may have just expired
            }
            throw new ApiException(status, message, signIn || status == HttpStatusCode.Unauthorized);
        }
    }

    private static async Task<(string Message, bool SignIn)> ReadErrorAsync(HttpResponseMessage response)
    {
        var text = await response.Content.ReadAsStringAsync();
        var status = (int)response.StatusCode;
        try
        {
            var body = JObject.Parse(text);
            return ($"{status}: {body.Value<string>("error") ?? text}", body.Value<string>("auth") == "sign_in");
        }
        catch (JsonException)
        {
            return ($"{status}: {(text.Length > 300 ? text.Substring(0, 300) : text)}", false);
        }
    }

    public void Dispose() => http.Dispose();
}
