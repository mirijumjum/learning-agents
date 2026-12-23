using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Web;

namespace DevFactory.Core;

/// <summary>What the company's identity service gave after a sign-in. <c>Token</c> is the ID token, which says who the developer is.</summary>
public sealed record SignInTokens(string Token, DateTimeOffset ExpiresAt, string? RefreshToken);

public sealed class SignInException(string message) : Exception(message);

/// <summary>
/// Sign-in with the company account: OpenID Connect for a public client, with an authorization code, PKCE
/// (RFC 7636) and a loopback redirect (RFC 8252). No client secret exists anywhere: the browser signs the
/// developer in on the company's own page, and this code only sees the resulting tokens.
/// </summary>
public sealed class CompanySignIn(SignInInfo info, HttpMessageHandler? handler = null)
{
    public static (string Verifier, string Challenge) CreatePkce()
    {
        var verifier = Base64Url(RandomNumberGenerator.GetBytes(32));
        return (verifier, Challenge(verifier));
    }

    public static string Challenge(string verifier) => Base64Url(SHA256.HashData(Encoding.ASCII.GetBytes(verifier)));

    public string AuthorizeUrl(string state, string challenge)
    {
        var query = HttpUtility.ParseQueryString(string.Empty);
        query["response_type"] = "code";
        query["client_id"] = info.ClientId;
        query["redirect_uri"] = info.RedirectUri;
        query["scope"] = info.Scopes;
        query["state"] = state;
        query["code_challenge"] = challenge;
        query["code_challenge_method"] = "S256";
        return $"{info.AuthorizeUrl}?{query}";
    }

    /// <summary>
    /// Opens the company's sign-in page with <paramref name="openBrowser"/> and waits for it to come back to
    /// the loopback address. Only the request that carries our random <c>state</c> is accepted.
    /// </summary>
    public async Task<SignInTokens> SignInAsync(Action<string> openBrowser, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(info.ClientId))
        {
            throw new SignInException("The server has no sign-in application configured (DEVFACTORY_SIGNIN_CLIENT_ID).");
        }
        var redirect = new Uri(info.RedirectUri);
        if (redirect.Scheme != Uri.UriSchemeHttp || !redirect.IsLoopback)
        {
            throw new SignInException($"The redirect address must be http://127.0.0.1:<port>/... or http://localhost:<port>/..., not {redirect}.");
        }
        var (verifier, challenge) = CreatePkce();
        var state = Base64Url(RandomNumberGenerator.GetBytes(16));

        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(TimeSpan.FromMinutes(5));
        using var listener = new LoopbackListener(redirect);
        openBrowser(AuthorizeUrl(state, challenge));
        var code = await listener.WaitForCodeAsync(state, timeout.Token);

        return await PostAsync(new Dictionary<string, string>
        {
            ["grant_type"] = "authorization_code",
            ["code"] = code,
            ["redirect_uri"] = info.RedirectUri,
            ["client_id"] = info.ClientId,
            ["code_verifier"] = verifier,
        }, ct);
    }

    public Task<SignInTokens> RefreshAsync(string refreshToken, CancellationToken ct) =>
        PostAsync(new Dictionary<string, string>
        {
            ["grant_type"] = "refresh_token",
            ["refresh_token"] = refreshToken,
            ["client_id"] = info.ClientId,
            ["scope"] = info.Scopes,
        }, ct);

    private async Task<SignInTokens> PostAsync(Dictionary<string, string> form, CancellationToken ct)
    {
        using var http = handler is null ? new HttpClient() : new HttpClient(handler, disposeHandler: false);
        using var response = await http.PostAsync(info.TokenUrl, new FormUrlEncodedContent(form), ct);
        if ((int)response.StatusCode >= 500)
        {
            throw new HttpRequestException($"Cannot reach the sign-in service (HTTP {(int)response.StatusCode}).");
        }
        if (!response.IsSuccessStatusCode)
        {
            // Never show the body: it may echo what was sent.
            throw new SignInException($"The sign-in was refused (HTTP {(int)response.StatusCode}).");
        }
        using var body = JsonDocument.Parse(await response.Content.ReadAsStringAsync(ct));
        var root = body.RootElement;
        var token = (root.TryGetProperty("id_token", out var id) ? id.GetString() : null)
            ?? throw new SignInException("The sign-in service sent no ID token: the scopes must include openid.");
        var seconds = root.TryGetProperty("expires_in", out var expires) && expires.TryGetInt32(out var value) ? value : 3600;
        var refresh = root.TryGetProperty("refresh_token", out var r) ? r.GetString() : null;
        return new SignInTokens(token, ExpiryOf(token) ?? DateTimeOffset.UtcNow.AddSeconds(seconds), refresh);
    }

    /// <summary>When a token says it expires. Only to renew it in time: the server verifies it.</summary>
    private static DateTimeOffset? ExpiryOf(string token)
    {
        try
        {
            var payload = token.Split('.')[1].Replace('-', '+').Replace('_', '/');
            using var claims = JsonDocument.Parse(Convert.FromBase64String(payload.PadRight((payload.Length + 3) / 4 * 4, '=')));
            return DateTimeOffset.FromUnixTimeSeconds(claims.RootElement.GetProperty("exp").GetInt64());
        }
        catch (Exception ex) when (ex is IndexOutOfRangeException or FormatException or JsonException or KeyNotFoundException or InvalidOperationException or ArgumentOutOfRangeException)
        {
            return null;
        }
    }

    private static string Base64Url(byte[] bytes) => Convert.ToBase64String(bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_');

    /// <summary>A minimal HTTP listener on the loopback address (no admin rights or URL ACL needed).</summary>
    private sealed class LoopbackListener : IDisposable
    {
        private readonly Uri redirect;
        private readonly List<TcpListener> listeners = [];

        public LoopbackListener(Uri redirect)
        {
            this.redirect = redirect;
            var addresses = redirect.Host is "localhost" ? new[] { IPAddress.Loopback, IPAddress.IPv6Loopback } : [IPAddress.Parse(redirect.Host.Trim('[', ']'))];
            foreach (var address in addresses)
            {
                try
                {
                    var listener = new TcpListener(address, redirect.Port);
                    listener.Start();
                    listeners.Add(listener);
                }
                catch (SocketException) when (listeners.Count > 0 || address.Equals(IPAddress.IPv6Loopback))
                {
                    // IPv6 may be off: IPv4 is enough.
                }
                catch (SocketException ex)
                {
                    throw new SignInException($"Port {redirect.Port} is busy ({ex.SocketErrorCode}): close the other program or change the redirect address.");
                }
            }
        }

        public async Task<string> WaitForCodeAsync(string state, CancellationToken ct)
        {
            using var stop = ct.Register(() => listeners.ForEach(l => l.Stop()));
            var pending = listeners.Select(l => l.AcceptTcpClientAsync(ct).AsTask()).ToList();
            while (true)
            {
                Task<TcpClient> done;
                try
                {
                    done = await Task.WhenAny(pending);
                    _ = await done;
                }
                catch (Exception) when (ct.IsCancellationRequested)
                {
                    throw new SignInException("The sign-in was cancelled or took longer than 5 minutes.");
                }
                var index = pending.IndexOf(done);
                using var client = done.Result;
                pending[index] = listeners[index].AcceptTcpClientAsync(ct).AsTask();
                var result = await HandleAsync(client, state, ct);
                if (result is not null)
                {
                    return result;
                }
            }
        }

        /// <summary>Returns the code, or null for any other request (a favicon, a stale tab...).</summary>
        private async Task<string?> HandleAsync(TcpClient client, string state, CancellationToken ct)
        {
            client.ReceiveTimeout = 10_000;
            var stream = client.GetStream();
            var buffer = new byte[8192];
            var read = 0;
            while (read < buffer.Length)
            {
                var n = await stream.ReadAsync(buffer.AsMemory(read), ct);
                if (n == 0)
                {
                    break;
                }
                read += n;
                if (Encoding.ASCII.GetString(buffer, 0, read).Contains("\r\n\r\n", StringComparison.Ordinal))
                {
                    break;
                }
            }
            var requestLine = Encoding.ASCII.GetString(buffer, 0, read).Split("\r\n")[0].Split(' ');
            if (requestLine.Length < 2 || requestLine[0] != "GET")
            {
                await RespondAsync(stream, 405, "Method not allowed.", ct);
                return null;
            }
            var target = new Uri(redirect, requestLine[1]);
            if (!string.Equals(target.AbsolutePath, redirect.AbsolutePath, StringComparison.Ordinal))
            {
                await RespondAsync(stream, 404, "Not found.", ct);
                return null;
            }
            var query = HttpUtility.ParseQueryString(target.Query);
            if (!CryptographicOperations.FixedTimeEquals(Encoding.UTF8.GetBytes(query["state"] ?? ""), Encoding.UTF8.GetBytes(state)))
            {
                await RespondAsync(stream, 400, "This sign-in link is not the one DevFactory opened. Start the sign-in again from Visual Studio.", ct);
                return null;
            }
            if (query["error"] is { } error)
            {
                await RespondAsync(stream, 400, "You are not signed in. You can close this tab.", ct);
                throw new SignInException($"The company did not sign you in: {error}.");
            }
            if (query["code"] is not { Length: > 0 } code)
            {
                await RespondAsync(stream, 400, "The sign-in service sent no code.", ct);
                return null;
            }
            await RespondAsync(stream, 200, "You are signed in. You can close this tab and go back to Visual Studio.", ct);
            return code;
        }

        private static async Task RespondAsync(NetworkStream stream, int status, string message, CancellationToken ct)
        {
            var html = $"<!DOCTYPE html><html><head><meta charset=\"utf-8\"><title>DevFactory</title></head>" +
                       $"<body style=\"font-family:Segoe UI,sans-serif;margin:3em\"><h2>DevFactory</h2><p>{WebUtility.HtmlEncode(message)}</p></body></html>";
            var body = Encoding.UTF8.GetBytes(html);
            var header = $"HTTP/1.1 {status} {(status == 200 ? "OK" : "Error")}\r\nContent-Type: text/html; charset=utf-8\r\n" +
                         $"Content-Length: {body.Length}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n";
            await stream.WriteAsync(Encoding.ASCII.GetBytes(header), ct);
            await stream.WriteAsync(body, ct);
        }

        public void Dispose() => listeners.ForEach(l => l.Stop());
    }
}
