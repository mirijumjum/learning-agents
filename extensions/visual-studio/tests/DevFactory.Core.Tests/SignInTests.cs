using System.Net;
using System.Net.Sockets;
using System.Web;

namespace DevFactory.Core.Tests;

public class SignInTests
{
    private static SignInInfo Company(int port) => new(
        "https://login.company.com",
        "https://login.company.com/authorize",
        "https://login.company.com/token",
        "public-client", "openid email offline_access", $"http://127.0.0.1:{port}/callback");

    /// <summary>Below the ports Windows gives to outgoing connections: nothing takes it meanwhile.</summary>
    private static int FreePort()
    {
        var used = System.Net.NetworkInformation.IPGlobalProperties.GetIPGlobalProperties().GetActiveTcpListeners().Select(l => l.Port).ToList();
        var random = new Random();
        return Enumerable.Range(0, 100).Select(_ => random.Next(20000, 40000)).First(p => !used.Contains(p));
    }

    [Fact]
    public void Pkce_matches_the_rfc_7636_example()
    {
        Assert.Equal("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM", CompanySignIn.Challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"));
        var (verifier, challenge) = CompanySignIn.CreatePkce();
        Assert.Equal(43, verifier.Length);
        Assert.Equal(CompanySignIn.Challenge(verifier), challenge);
    }

    [Fact]
    public async Task Sign_in_uses_pkce_ignores_foreign_requests_and_sends_no_secret()
    {
        var info = Company(FreePort());
        var token = new FakeHttp((_, _) => FakeHttp.Json("""{"id_token":"token-1","expires_in":3600,"refresh_token":"refresh-1"}"""));
        var signIn = new CompanySignIn(info, token);
        string? authorize = null;
        var pages = new List<HttpStatusCode>();

        async Task Browser(string url)
        {
            authorize = url;
            var query = HttpUtility.ParseQueryString(new Uri(url).Query);
            using var browser = new HttpClient();
            // Browsers open connections they never use.
            using var idle = new TcpClient();
            await idle.ConnectAsync("127.0.0.1", new Uri(info.RedirectUri).Port);
            // Another page tries its luck first: wrong state, then an unrelated path.
            pages.Add((await browser.GetAsync($"{info.RedirectUri}?code=evil&state=guess")).StatusCode);
            pages.Add((await browser.GetAsync(info.RedirectUri.Replace("/callback", "/other"))).StatusCode);
            pages.Add((await browser.GetAsync($"{query["redirect_uri"]}?code=the-code&state={Uri.EscapeDataString(query["state"]!)}")).StatusCode);
        }

        Task? browsing = null;
        var tokens = await signIn.SignInAsync(url => browsing = Browser(url), CancellationToken.None);
        await browsing!;

        Assert.Equal(("token-1", "refresh-1"), (tokens.Token, tokens.RefreshToken));
        Assert.Equal([HttpStatusCode.BadRequest, HttpStatusCode.NotFound, HttpStatusCode.OK], pages);
        var query = HttpUtility.ParseQueryString(new Uri(authorize!).Query);
        Assert.Equal(("code", "S256", "public-client"), (query["response_type"], query["code_challenge_method"], query["client_id"]));
        var form = HttpUtility.ParseQueryString(token.Requests.Single().Body);
        Assert.Equal("the-code", form["code"]);
        Assert.Equal(query["code_challenge"], CompanySignIn.Challenge(form["code_verifier"]!));
        Assert.Null(form["client_secret"]);
    }

    [Fact]
    public async Task Cancelling_the_sign_in_stops_waiting_and_frees_the_port()
    {
        var info = Company(FreePort());
        using var stop = new CancellationTokenSource();
        var waiting = new CompanySignIn(info).SignInAsync(_ => stop.CancelAfter(50), stop.Token);
        await Assert.ThrowsAsync<SignInException>(() => waiting);
        // A program that another test starts at this moment may hold the port until it ends.
        for (var tries = 0; ; tries++)
        {
            var again = new TcpListener(IPAddress.Loopback, new Uri(info.RedirectUri).Port);
            try
            {
                again.Start();
                again.Stop();
                return;
            }
            catch (SocketException) when (tries < 50)
            {
                await Task.Delay(100);
            }
        }
    }

    [Fact]
    public async Task Refresh_tokens_rotate_are_saved_encrypted_and_a_rejected_one_signs_out()
    {
        var store = Path.Combine(Path.GetTempPath(), $"devfactory-test-{Guid.NewGuid():N}.bin");
        var calls = 0;
        var token = new FakeHttp((_, body) =>
        {
            var form = HttpUtility.ParseQueryString(body);
            calls++;
            return form["refresh_token"] switch
            {
                "refresh-1" => FakeHttp.Json("""{"id_token":"token-2","expires_in":3600,"refresh_token":"refresh-2"}"""),
                _ => FakeHttp.Json("{}", HttpStatusCode.BadRequest),
            };
        });
        var signIn = new CompanySignIn(Company(1), token);
        try
        {
            // A sign-in made earlier left refresh-1 on disk.
            var first = new SignInSession(store);
            typeof(SignInSession).GetMethod("Keep", System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Instance)!
                .Invoke(first, [new SignInTokens("token-1", DateTimeOffset.UtcNow.AddHours(1), "refresh-1")]);
            Assert.DoesNotContain("refresh-1", File.ReadAllText(store));

            var restarted = new SignInSession(store);
            Assert.Equal("token-2", await restarted.GetTokenAsync(signIn, false, CancellationToken.None));
            Assert.Equal("token-2", await restarted.GetTokenAsync(signIn, false, CancellationToken.None));
            Assert.Equal(1, calls); // cached until it is about to expire

            // The used refresh-1 was replaced by refresh-2 on disk; refresh-2 is refused here: signed out.
            var again = new SignInSession(store);
            Assert.Null(await again.GetTokenAsync(signIn, false, CancellationToken.None));
            Assert.False(File.Exists(store));
            Assert.False(again.IsSignedIn);
        }
        finally
        {
            File.Delete(store);
        }
    }

    [Fact]
    public async Task A_token_is_renewed_by_its_own_date_and_an_unavailable_service_does_not_sign_out()
    {
        static string IdToken(DateTimeOffset expires) =>
            $"e30.{Convert.ToBase64String(System.Text.Encoding.UTF8.GetBytes($$"""{"exp":{{expires.ToUnixTimeSeconds()}}}""")).TrimEnd('=')}.x";
        var soon = IdToken(DateTimeOffset.UtcNow.AddSeconds(30));
        var later = IdToken(DateTimeOffset.UtcNow.AddHours(1));
        var calls = 0;
        var service = new FakeHttp((_, _) => ++calls switch
        {
            1 => FakeHttp.Json($$"""{"id_token":"{{soon}}","expires_in":3600,"refresh_token":"r"}"""),
            2 => FakeHttp.Json("{}", HttpStatusCode.ServiceUnavailable),
            _ => FakeHttp.Json($$"""{"id_token":"{{later}}","expires_in":1}"""),
        });
        var signIn = new CompanySignIn(Company(1), service);
        var session = new SignInSession(Path.Combine(Path.GetTempPath(), $"devfactory-test-{Guid.NewGuid():N}.bin")) { Remember = false };
        typeof(SignInSession).GetMethod("Keep", System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Instance)!
            .Invoke(session, [await signIn.RefreshAsync("code", CancellationToken.None)]);

        await Assert.ThrowsAsync<ApiException>(() => session.GetTokenAsync(signIn, false, CancellationToken.None));
        Assert.Equal(later, await session.GetTokenAsync(signIn, false, CancellationToken.None));
        Assert.Equal(later, await session.GetTokenAsync(signIn, false, CancellationToken.None));
        Assert.Equal(3, calls);
    }

    [Fact]
    public async Task Server_client_retries_once_with_a_fresh_token_after_401()
    {
        var server = new FakeHttp((request, _) => request.Headers.Authorization!.Parameter == "new"
            ? FakeHttp.Json("""{"user":"ana","auth":"company","mode":"palantir","models":{}}""")
            : FakeHttp.Json("""{"error":"Your sign-in expired","auth":"sign_in"}""", HttpStatusCode.Unauthorized));
        var asked = new List<bool>();
        using var client = new ServerClient("http://localhost:8080", (force, _) =>
        {
            asked.Add(force);
            return Task.FromResult<string?>(force ? "new" : "old");
        }, server);

        Assert.Equal("ana", (await client.WhoAmIAsync(CancellationToken.None)).User);
        Assert.Equal([false, true], asked);
    }

    [Fact]
    public async Task Server_client_reports_a_needed_sign_in()
    {
        var server = new FakeHttp((_, _) => FakeHttp.Json("""{"error":"Sign in with your company account.","auth":"sign_in"}""", HttpStatusCode.Unauthorized));
        using var client = new ServerClient("http://localhost:8080", (_, _) => Task.FromResult<string?>(null), server);
        var error = await Assert.ThrowsAsync<ApiException>(() => client.WhoAmIAsync(CancellationToken.None));
        Assert.True(error.NeedsSignIn);
        Assert.Contains("company account", error.Message);
    }

    [Fact]
    public void Plain_http_is_only_allowed_to_this_machine()
    {
        Assert.Throws<ArgumentException>(() => new ServerClient("http://devfactory.lan:8080", (_, _) => Task.FromResult<string?>(null)));
        using var https = new ServerClient("https://devfactory.lan", (_, _) => Task.FromResult<string?>(null));
        using var local = new ServerClient("http://127.0.0.1:8080", (_, _) => Task.FromResult<string?>(null));
    }
}
