using System.Net;
using System.Net.Http.Headers;
using System.Text;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace DevFactory.Core;

public sealed class ApiException(HttpStatusCode status, string message, bool needsSignIn = false) : Exception(message)
{
    public HttpStatusCode Status { get; } = status;

    /// <summary>The server asked for a (new) company sign-in.</summary>
    public bool NeedsSignIn { get; } = needsSignIn;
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

    Task<Proposal> ProposeAsync(ProposeRequest request, CancellationToken ct);

    Task<Review> ReviewAsync(ReviewRequest request, CancellationToken ct);

    /// <summary>Writes a part of the project guide (servers with "project_guide").</summary>
    Task<GuidePart> WriteGuideAsync(GuideRequest request, CancellationToken ct);

    /// <summary>The tokens used between two days (2026-01-31): one's own, or everybody's for the managers (servers with "usage").</summary>
    Task<UsageReport> UsageAsync(string from, string to, bool everybody, CancellationToken ct);

    /// <summary>The week that ends on a day, for the managers (servers with "summary").</summary>
    Task<WeekSummary> WeekSummaryAsync(string to, CancellationToken ct);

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

    Task<JobSummary> CreateJobAsync(JobRequest request, CancellationToken ct);

    Task<JobList> ListJobsAsync(CancellationToken ct);

    Task<Job> GetJobAsync(string id, CancellationToken ct);

    Task CancelJobAsync(string id, CancellationToken ct);

    Task<byte[]> DownloadArtifactsAsync(string id, CancellationToken ct);
}

/// <summary>
/// Gives the bearer token for the server: the developer's company sign-in, the API token
/// or nothing. <c>forceRefresh</c> is true after the server rejected the last one.
/// </summary>
public delegate Task<string?> TokenProvider(bool forceRefresh, CancellationToken cancellationToken);

/// <summary>Talks to the DevFactory server. Never logs or stores the token it sends.</summary>
public sealed class ServerClient : IDevFactoryApi
{
    private readonly HttpClient http;
    private readonly TokenProvider tokens;

    public ServerClient(string address, TokenProvider tokens, HttpMessageHandler? handler = null)
    {
        BaseUrl = CheckAddress(address).AbsoluteUri.TrimEnd('/') + "/";
        http = handler is null ? new HttpClient() : new HttpClient(handler);
        http.BaseAddress = new Uri(BaseUrl);
        http.Timeout = TimeSpan.FromMinutes(10); // a large proposal can take minutes
        this.tokens = tokens;
    }

    public string BaseUrl { get; }

    /// <summary>The model the developer chose, looked at in every request. Null: the server's usual one.</summary>
    public Func<string?> ChosenModel { get; set; } = () => null;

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

    public Task<ServerInfo> InfoAsync(CancellationToken ct) => SendAsync<ServerInfo>(HttpMethod.Get, "v1/info", null, ct, authenticate: false);

    public Task<WhoAmI> WhoAmIAsync(CancellationToken ct) => SendAsync<WhoAmI>(HttpMethod.Get, "v1/whoami", null, ct);

    public Task<AskResponse> AskAsync(AskRequest request, CancellationToken ct) => SendAsync<AskResponse>(HttpMethod.Post, "v1/assist/ask", WithModel(request), ct);

    public Task<Summary> SummarizeAsync(SummaryRequest request, CancellationToken ct) => SendAsync<Summary>(HttpMethod.Post, "v1/assist/agent/summary", WithModel(request), ct);

    public Task<Proposal> ProposeAsync(ProposeRequest request, CancellationToken ct) => SendAsync<Proposal>(HttpMethod.Post, "v1/assist/propose", WithModel(request), ct);

    public Task<Review> ReviewAsync(ReviewRequest request, CancellationToken ct) => SendAsync<Review>(HttpMethod.Post, "v1/assist/review", WithModel(request), ct);

    public Task<GuidePart> WriteGuideAsync(GuideRequest request, CancellationToken ct) => SendAsync<GuidePart>(HttpMethod.Post, "v1/assist/guide", request, ct);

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

    public Task<Completion> CompleteAsync(CompleteRequest request, CancellationToken ct) => SendAsync<Completion>(HttpMethod.Post, "v1/assist/complete", request, ct);

    public Task<NextEdit> NextEditAsync(NextEditRequest request, CancellationToken ct) => SendAsync<NextEdit>(HttpMethod.Post, "v1/assist/next-edit", request, ct);

    public Task<TeamItems> TeamAsync(CancellationToken ct) => SendAsync<TeamItems>(HttpMethod.Get, "v1/team", null, ct);

    public Task SaveTeamItemAsync(TeamItem item, bool isNew, CancellationToken ct) =>
        SendAsync<JObject>(HttpMethod.Put, TeamPath(item.Kind, item.Name), new { text = item.Text, project = item.Project, mode = item.Mode, @new = isNew }, ct);

    public Task DeleteTeamItemAsync(string kind, string name, CancellationToken ct) => SendAsync<JObject>(HttpMethod.Delete, TeamPath(kind, name), null, ct);

    private static string TeamPath(string kind, string name) => $"v1/team/{Uri.EscapeDataString(kind)}/{Uri.EscapeDataString(name)}";

    public Task<JobSummary> CreateJobAsync(JobRequest request, CancellationToken ct) => SendAsync<JobSummary>(HttpMethod.Post, "v1/jobs", request, ct);

    public Task<JobList> ListJobsAsync(CancellationToken ct) => SendAsync<JobList>(HttpMethod.Get, "v1/jobs", null, ct);

    public Task<Job> GetJobAsync(string id, CancellationToken ct) => SendAsync<Job>(HttpMethod.Get, $"v1/jobs/{Uri.EscapeDataString(id)}", null, ct);

    public Task CancelJobAsync(string id, CancellationToken ct) =>
        SendAsync<JObject>(HttpMethod.Post, $"v1/jobs/{Uri.EscapeDataString(id)}/cancel", new { }, ct);

    public async Task<byte[]> DownloadArtifactsAsync(string id, CancellationToken ct)
    {
        using var response = await SendRawAsync(HttpMethod.Get, $"v1/jobs/{Uri.EscapeDataString(id)}/artifacts.zip", null, ct, true);
        return await response.Content.ReadAsByteArrayAsync();
    }

    public Task<AskResponse> AskStreamAsync(AskRequest request, Action<string> onText, CancellationToken ct) => StreamAsync("v1/assist/ask/stream", request, onText, ct);

    public Task<AskResponse> AgentStreamAsync(AgentRequest request, Action<string> onText, CancellationToken ct) => StreamAsync("v1/assist/agent/stream", request, onText, ct);

    private async Task<AskResponse> StreamAsync(string path, AskRequest request, Action<string> onText, CancellationToken ct)
    {
        using var response = await SendRawAsync(HttpMethod.Post, path, WithModel(request), ct, true, stream: true);
        var answer = new StringBuilder();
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
                var item = JObject.Parse(line);
                if (item.Value<string>("error") is { Length: > 0 } error)
                {
                    var status = item.Value<int?>("status") ?? 502;
                    throw new ApiException((HttpStatusCode)status, $"{status}: {error}", item.Value<string>("auth") == "sign_in" || status == 401);
                }
                if (item.Value<string>("delta") is { Length: > 0 } delta)
                {
                    answer.Append(delta);
                    onText(delta);
                }
                var calls = item["calls"] is JArray asked ? asked.ToObject<List<ToolCall>>(JsonSerializer.Create(Json.Wire)) : null;
                if (calls is not null || item.Value<bool?>("done") == true)
                {
                    return new AskResponse(answer.ToString(), item.Value<int?>("tokens") ?? 0, calls);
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
        throw new ApiException(HttpStatusCode.BadGateway, T("The answer was cut off before the end."));
    }

    private async Task<TResult> SendAsync<TResult>(HttpMethod method, string path, object? body, CancellationToken ct, bool authenticate = true)
    {
        using var response = await SendRawAsync(method, path, body, ct, authenticate);
        var text = await response.Content.ReadAsStringAsync();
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

    private async Task<HttpResponseMessage> SendRawAsync(HttpMethod method, string path, object? body, CancellationToken ct, bool authenticate, bool stream = false)
    {
        for (var attempt = 0; ; attempt++)
        {
            using var request = new HttpRequestMessage(method, path);
            request.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));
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
                throw new ApiException(0, T("Cannot reach the DevFactory server at {0}: {1}", BaseUrl, (ex.InnerException ?? ex).Message));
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
