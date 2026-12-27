using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Web;
using Newtonsoft.Json.Linq;

namespace DevFactory.Core;

/// <summary>What Foundry gave after a sign-in. The refresh token changes every time it is used.</summary>
public sealed record FoundryTokens(string AccessToken, DateTimeOffset ExpiresAt, string? RefreshToken);

public sealed class SignInException(string message) : Exception(message);

/// <summary>
/// Foundry sign-in for a public client: OAuth 2.0 authorization code with PKCE (RFC 7636) and a
/// loopback redirect (RFC 8252). No client secret exists anywhere: the browser signs the developer
/// in on Foundry's own page, and this code only sees the resulting tokens.
/// </summary>
public sealed class FoundrySignIn(FoundryInfo foundry, HttpMessageHandler? handler = null)
{
    public static (string Verifier, string Challenge) CreatePkce()
    {
        var verifier = Base64Url(RandomBytes(32));
        return (verifier, Challenge(verifier));
    }

    public static string Challenge(string verifier)
    {
        using var sha = SHA256.Create();
        return Base64Url(sha.ComputeHash(Encoding.ASCII.GetBytes(verifier)));
    }

    private static byte[] RandomBytes(int count)
    {
        var bytes = new byte[count];
        using var random = RandomNumberGenerator.Create();
        random.GetBytes(bytes);
        return bytes;
    }

    public string AuthorizeUrl(string state, string challenge)
    {
        var query = HttpUtility.ParseQueryString(string.Empty);
        query["response_type"] = "code";
        query["client_id"] = foundry.ClientId;
        query["redirect_uri"] = foundry.RedirectUri;
        query["scope"] = foundry.Scopes;
        query["state"] = state;
        query["code_challenge"] = challenge;
        query["code_challenge_method"] = "S256";
        return $"{foundry.AuthorizeUrl}?{query}";
    }

    /// <summary>
    /// Opens Foundry's sign-in page with <paramref name="openBrowser"/> and waits for it to come back to
    /// the loopback address. Only the request that carries our random <c>state</c> is accepted.
    /// </summary>
    public async Task<FoundryTokens> SignInAsync(Action<string> openBrowser, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(foundry.ClientId))
        {
            throw new SignInException(T("The server has no Foundry application configured (DEVFACTORY_FOUNDRY_OAUTH_CLIENT_ID)."));
        }
        var redirect = new Uri(foundry.RedirectUri);
        if (redirect.Scheme != Uri.UriSchemeHttp || !redirect.IsLoopback)
        {
            throw new SignInException(T("The redirect address must be http://127.0.0.1:<port>/... or http://localhost:<port>/..., not {0}.", redirect));
        }
        var (verifier, challenge) = CreatePkce();
        var state = Base64Url(RandomBytes(16));

        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(TimeSpan.FromMinutes(5));
        using var listener = new LoopbackListener(redirect);
        openBrowser(AuthorizeUrl(state, challenge));
        var code = await listener.WaitForCodeAsync(state, timeout.Token);

        return await PostAsync(new Dictionary<string, string>
        {
            ["grant_type"] = "authorization_code",
            ["code"] = code,
            ["redirect_uri"] = foundry.RedirectUri,
            ["client_id"] = foundry.ClientId,
            ["code_verifier"] = verifier,
        }, ct);
    }

    public Task<FoundryTokens> RefreshAsync(string refreshToken, CancellationToken ct) =>
        PostAsync(new Dictionary<string, string>
        {
            ["grant_type"] = "refresh_token",
            ["refresh_token"] = refreshToken,
            ["client_id"] = foundry.ClientId,
        }, ct);

    private async Task<FoundryTokens> PostAsync(Dictionary<string, string> form, CancellationToken ct)
    {
        using var http = handler is null ? new HttpClient() : new HttpClient(handler, disposeHandler: false);
        HttpResponseMessage response;
        try
        {
            response = await http.PostAsync(foundry.TokenUrl, new FormUrlEncodedContent(form), ct);
        }
        catch (HttpRequestException ex)
        {
            // Not a SignInException: without a network the session is still good.
            throw new ApiException(0, T("Cannot reach Foundry: {0}", (ex.InnerException ?? ex).Message));
        }
        using (response)
        {
            if (!response.IsSuccessStatusCode)
            {
                // Never show the body: it may echo what was sent.
                throw new SignInException(T("Foundry refused the sign-in (HTTP {0}).", (int)response.StatusCode));
            }
            var body = JObject.Parse(await response.Content.ReadAsStringAsync());
            var access = body.Value<string>("access_token") ?? throw new SignInException(T("Foundry sent no access token."));
            return new FoundryTokens(access, DateTimeOffset.UtcNow.AddSeconds(body.Value<int?>("expires_in") ?? 3600), body.Value<string>("refresh_token"));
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
                    throw new SignInException(T("Port {0} is busy ({1}): close the other program or change the redirect address.", redirect.Port, ex.SocketErrorCode));
                }
            }
        }

        public async Task<string> WaitForCodeAsync(string state, CancellationToken ct)
        {
            using var stop = ct.Register(() => listeners.ForEach(l => l.Stop()));
            var pending = listeners.Select(l => l.AcceptTcpClientAsync()).ToList();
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
                    throw new SignInException(T("The sign-in was cancelled or took longer than 5 minutes."));
                }
                var index = pending.IndexOf(done);
                using var client = done.Result;
                pending[index] = listeners[index].AcceptTcpClientAsync();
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
            var stream = client.GetStream();
            var buffer = new byte[8192];
            var read = 0;
            // Browsers open connections they may never use: do not wait long for one (closing it ends the read).
            using (var limit = CancellationTokenSource.CreateLinkedTokenSource(ct))
            using (limit.Token.Register(client.Close))
            {
                limit.CancelAfter(TimeSpan.FromSeconds(3));
                try
                {
                    int n;
                    while (read < buffer.Length && (n = await stream.ReadAsync(buffer, read, buffer.Length - read)) > 0)
                    {
                        read += n;
                        if (Encoding.ASCII.GetString(buffer, 0, read).Contains("\r\n\r\n"))
                        {
                            break;
                        }
                    }
                }
                catch (Exception ex) when (ex is IOException or ObjectDisposedException)
                {
                    return null;
                }
            }
            var requestLine = Encoding.ASCII.GetString(buffer, 0, read).Split('\r')[0].Split(' ');
            if (requestLine.Length < 2 || requestLine[0] != "GET")
            {
                await RespondAsync(stream, 405, T("Method not allowed."), ct);
                return null;
            }
            var target = new Uri(redirect, requestLine[1]);
            if (!string.Equals(target.AbsolutePath, redirect.AbsolutePath, StringComparison.Ordinal))
            {
                await RespondAsync(stream, 404, T("Not found."), ct);
                return null;
            }
            var query = HttpUtility.ParseQueryString(target.Query);
            if (!SameText(query["state"] ?? "", state))
            {
                await RespondAsync(stream, 400, T("This sign-in link is not the one DevFactory opened. Start the sign-in again from Visual Studio."), ct);
                return null;
            }
            if (query["error"] is { } error)
            {
                await RespondAsync(stream, 400, T("Foundry did not sign you in. You can close this tab."), ct);
                throw new SignInException(T("Foundry did not sign you in: {0}.", error));
            }
            if (query["code"] is not { Length: > 0 } code)
            {
                await RespondAsync(stream, 400, T("Foundry sent no code."), ct);
                return null;
            }
            await RespondAsync(stream, 200, T("You are signed in to Foundry. You can close this tab and go back to Visual Studio."), ct);
            return code;
        }

        /// <summary>Compares in the same time whatever the difference.</summary>
        private static bool SameText(string a, string b)
        {
            var difference = a.Length ^ b.Length;
            for (var i = 0; i < a.Length && i < b.Length; i++)
            {
                difference |= a[i] ^ b[i];
            }
            return difference == 0;
        }

        private static async Task RespondAsync(NetworkStream stream, int status, string message, CancellationToken ct)
        {
            var html = $"<!DOCTYPE html><html><head><meta charset=\"utf-8\"><title>DevFactory</title></head>" +
                       $"<body style=\"font-family:Segoe UI,sans-serif;margin:3em\"><h2>DevFactory</h2><p>{WebUtility.HtmlEncode(message)}</p></body></html>";
            var body = Encoding.UTF8.GetBytes(html);
            var header = $"HTTP/1.1 {status} {(status == 200 ? "OK" : "Error")}\r\nContent-Type: text/html; charset=utf-8\r\n" +
                         $"Content-Length: {body.Length}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n";
            var head = Encoding.ASCII.GetBytes(header);
            await stream.WriteAsync(head, 0, head.Length, ct);
            await stream.WriteAsync(body, 0, body.Length, ct);
        }

        public void Dispose() => listeners.ForEach(l => l.Stop());
    }
}
