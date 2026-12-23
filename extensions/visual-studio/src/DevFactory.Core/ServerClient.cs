using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;

namespace DevFactory.Core;

public sealed class ApiException(HttpStatusCode status, string message, bool needsSignIn = false) : Exception(message)
{
    public HttpStatusCode Status { get; } = status;

    /// <summary>The server asked for a (new) Foundry sign-in.</summary>
    public bool NeedsSignIn { get; } = needsSignIn;
}

/// <summary>
/// Gives the bearer token for the server: the developer's Foundry token (user mode), the API token
/// (service mode) or nothing. <c>forceRefresh</c> is true after the server rejected the last one.
/// </summary>
public delegate Task<string?> TokenProvider(bool forceRefresh, CancellationToken cancellationToken);

/// <summary>Talks to the DevFactory server. Never logs or stores the token it sends.</summary>
public sealed class ServerClient : IDisposable
{
    private readonly HttpClient http;
    private readonly TokenProvider tokens;

    public ServerClient(Uri baseAddress, TokenProvider tokens, HttpMessageHandler? handler = null)
    {
        if (baseAddress.Scheme != Uri.UriSchemeHttps && !(baseAddress.Scheme == Uri.UriSchemeHttp && baseAddress.IsLoopback))
        {
            // The Foundry token travels in every request: never over plain http beyond this machine.
            throw new ArgumentException("Use https:// for a server on another machine (http:// only for localhost).");
        }
        http = handler is null ? new HttpClient() : new HttpClient(handler);
        http.BaseAddress = new Uri(baseAddress.ToString().TrimEnd('/') + "/");
        http.Timeout = TimeSpan.FromMinutes(10); // a large proposal can take minutes
        this.tokens = tokens;
        BaseAddress = baseAddress;
    }

    public Uri BaseAddress { get; }

    public Task<ServerInfo> InfoAsync(CancellationToken ct) => SendAsync<ServerInfo>(HttpMethod.Get, "v1/info", null, ct, authenticate: false);

    public Task<WhoAmI> WhoAmIAsync(CancellationToken ct) => SendAsync<WhoAmI>(HttpMethod.Get, "v1/whoami", null, ct);

    public Task<AskResponse> AskAsync(AskRequest request, CancellationToken ct) => SendAsync<AskResponse>(HttpMethod.Post, "v1/assist/ask", request, ct);

    public Task<Proposal> ProposeAsync(ProposeRequest request, CancellationToken ct) => SendAsync<Proposal>(HttpMethod.Post, "v1/assist/propose", request, ct);

    public Task<Review> ReviewAsync(ReviewRequest request, CancellationToken ct) => SendAsync<Review>(HttpMethod.Post, "v1/assist/review", request, ct);

    public Task<JobSummary> CreateJobAsync(JobRequest request, CancellationToken ct) => SendAsync<JobSummary>(HttpMethod.Post, "v1/jobs", request, ct);

    public Task<JobList> ListJobsAsync(CancellationToken ct) => SendAsync<JobList>(HttpMethod.Get, "v1/jobs", null, ct);

    public Task<Job> GetJobAsync(string id, CancellationToken ct) => SendAsync<Job>(HttpMethod.Get, $"v1/jobs/{Uri.EscapeDataString(id)}", null, ct);

    public Task<JsonElement> CancelJobAsync(string id, CancellationToken ct) =>
        SendAsync<JsonElement>(HttpMethod.Post, $"v1/jobs/{Uri.EscapeDataString(id)}/cancel", new { }, ct);

    public async Task<byte[]> DownloadArtifactsAsync(string id, CancellationToken ct)
    {
        using var response = await SendRawAsync(HttpMethod.Get, $"v1/jobs/{Uri.EscapeDataString(id)}/artifacts.zip", null, ct, true);
        return await response.Content.ReadAsByteArrayAsync(ct);
    }

    private async Task<T> SendAsync<T>(HttpMethod method, string path, object? body, CancellationToken ct, bool authenticate = true)
    {
        using var response = await SendRawAsync(method, path, body, ct, authenticate);
        var result = await response.Content.ReadFromJsonAsync<T>(Json.Options, ct);
        return result ?? throw new ApiException(response.StatusCode, "The server sent an empty answer.");
    }

    private async Task<HttpResponseMessage> SendRawAsync(HttpMethod method, string path, object? body, CancellationToken ct, bool authenticate)
    {
        for (var attempt = 0; ; attempt++)
        {
            using var request = new HttpRequestMessage(method, path);
            if (body is not null)
            {
                request.Content = JsonContent.Create(body, body.GetType(), options: Json.Options);
            }
            if (authenticate && await tokens(attempt > 0, ct) is { Length: > 0 } token)
            {
                request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
            }
            HttpResponseMessage response;
            try
            {
                response = await http.SendAsync(request, ct);
            }
            catch (HttpRequestException ex)
            {
                throw new ApiException(0, $"Cannot reach the DevFactory server at {BaseAddress}: {ex.Message}");
            }
            catch (TaskCanceledException) when (!ct.IsCancellationRequested)
            {
                throw new ApiException(HttpStatusCode.RequestTimeout, "The server took too long to answer.");
            }
            if (response.IsSuccessStatusCode)
            {
                return response;
            }
            var (message, signIn) = await ReadErrorAsync(response, ct);
            response.Dispose();
            if (response.StatusCode == HttpStatusCode.Unauthorized && authenticate && attempt == 0)
            {
                continue; // once more with a refreshed token: it may have just expired
            }
            throw new ApiException(response.StatusCode, message, signIn || response.StatusCode == HttpStatusCode.Unauthorized);
        }
    }

    private static async Task<(string Message, bool SignIn)> ReadErrorAsync(HttpResponseMessage response, CancellationToken ct)
    {
        var text = await response.Content.ReadAsStringAsync(ct);
        try
        {
            using var document = JsonDocument.Parse(text);
            var root = document.RootElement;
            var message = root.TryGetProperty("error", out var error) ? error.GetString() : null;
            var signIn = root.TryGetProperty("auth", out var auth) && auth.GetString() == "foundry";
            return ($"{(int)response.StatusCode}: {message ?? text}", signIn);
        }
        catch (JsonException)
        {
            return ($"{(int)response.StatusCode}: {(text.Length > 300 ? text[..300] : text)}", false);
        }
    }

    public void Dispose() => http.Dispose();
}
