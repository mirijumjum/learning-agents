using System.Net;
using System.Net.Sockets;
using System.Web;

namespace DevFactory.Core.Tests;

public class SignInTests
{
    private static FoundryInfo Foundry(int port) => new(
        "https://example.palantirfoundry.com",
        "https://example.palantirfoundry.com/multipass/api/oauth2/authorize",
        "https://example.palantirfoundry.com/multipass/api/oauth2/token",
        "public-client", "api:use-language-models-execute offline_access", $"http://127.0.0.1:{port}/callback");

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
        Assert.Equal("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM", FoundrySignIn.Challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"));
        var (verifier, challenge) = FoundrySignIn.CreatePkce();
        Assert.Equal(43, verifier.Length);
        Assert.Equal(FoundrySignIn.Challenge(verifier), challenge);
    }

    [Fact]
    public async Task Sign_in_uses_pkce_ignores_foreign_requests_and_sends_no_secret()
    {
        var foundry = Foundry(FreePort());
        var token = new FakeHttp((_, _) => FakeHttp.Json("""{"access_token":"access-1","expires_in":3600,"refresh_token":"refresh-1"}"""));
        var signIn = new FoundrySignIn(foundry, token);
        string? authorize = null;
        var pages = new List<HttpStatusCode>();

        async Task Browser(string url)
        {
            authorize = url;
            var query = HttpUtility.ParseQueryString(new Uri(url).Query);
            using var browser = new HttpClient();
            // Browsers open connections they never use.
            using var idle = new TcpClient();
            await idle.ConnectAsync("127.0.0.1", new Uri(foundry.RedirectUri).Port);
            // Another page tries its luck first: wrong state, then an unrelated path.
            pages.Add((await browser.GetAsync($"{foundry.RedirectUri}?code=evil&state=guess")).StatusCode);
            pages.Add((await browser.GetAsync(foundry.RedirectUri.Replace("/callback", "/other"))).StatusCode);
            pages.Add((await browser.GetAsync($"{query["redirect_uri"]}?code=the-code&state={Uri.EscapeDataString(query["state"]!)}")).StatusCode);
        }

        Task? browsing = null;
        var tokens = await signIn.SignInAsync(url => browsing = Browser(url), CancellationToken.None);
        await browsing!;

        Assert.Equal(("access-1", "refresh-1"), (tokens.AccessToken, tokens.RefreshToken));
        Assert.Equal([HttpStatusCode.BadRequest, HttpStatusCode.NotFound, HttpStatusCode.OK], pages);
        var query = HttpUtility.ParseQueryString(new Uri(authorize!).Query);
        Assert.Equal(("code", "S256", "public-client"), (query["response_type"], query["code_challenge_method"], query["client_id"]));
        var form = HttpUtility.ParseQueryString(token.Requests.Single().Body);
        Assert.Equal("the-code", form["code"]);
        Assert.Equal(query["code_challenge"], FoundrySignIn.Challenge(form["code_verifier"]!));
        Assert.Null(form["client_secret"]);
    }

    [Fact]
    public async Task Cancelling_the_sign_in_stops_waiting_and_frees_the_port()
    {
        var foundry = Foundry(FreePort());
        using var stop = new CancellationTokenSource();
        var waiting = new FoundrySignIn(foundry).SignInAsync(_ => stop.CancelAfter(50), stop.Token);
        await Assert.ThrowsAsync<SignInException>(() => waiting);
        var again = new TcpListener(IPAddress.Loopback, new Uri(foundry.RedirectUri).Port);
        again.Start();
        again.Stop();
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
                "refresh-1" => FakeHttp.Json("""{"access_token":"access-2","expires_in":3600,"refresh_token":"refresh-2"}"""),
                _ => FakeHttp.Json("{}", HttpStatusCode.BadRequest),
            };
        });
        var signIn = new FoundrySignIn(Foundry(1), token);
        try
        {
            // A sign-in made earlier left refresh-1 on disk.
            var first = new FoundrySession(store);
            typeof(FoundrySession).GetMethod("Keep", System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Instance)!
                .Invoke(first, [new FoundryTokens("access-1", DateTimeOffset.UtcNow.AddHours(1), "refresh-1")]);
            Assert.DoesNotContain("refresh-1", File.ReadAllText(store));

            var restarted = new FoundrySession(store);
            Assert.Equal("access-2", await restarted.GetAccessTokenAsync(signIn, false, CancellationToken.None));
            Assert.Equal("access-2", await restarted.GetAccessTokenAsync(signIn, false, CancellationToken.None));
            Assert.Equal(1, calls); // cached until it is about to expire

            // The used refresh-1 was replaced by refresh-2 on disk; refresh-2 is refused here: signed out.
            var again = new FoundrySession(store);
            Assert.Null(await again.GetAccessTokenAsync(signIn, false, CancellationToken.None));
            Assert.False(File.Exists(store));
            Assert.False(again.IsSignedIn);
        }
        finally
        {
            File.Delete(store);
        }
    }

    [Fact]
    public async Task Server_client_retries_once_with_a_fresh_token_after_401()
    {
        var server = new FakeHttp((request, _) => request.Headers.Authorization!.Parameter == "new"
            ? FakeHttp.Json("""{"user":"ana","auth":"foundry","provider":"foundry","models":{}}""")
            : FakeHttp.Json("""{"error":"Foundry rejected your sign-in","auth":"foundry"}""", HttpStatusCode.Unauthorized));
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
        var server = new FakeHttp((_, _) => FakeHttp.Json("""{"error":"Sign in to Foundry from the IDE.","auth":"foundry"}""", HttpStatusCode.Unauthorized));
        using var client = new ServerClient("http://localhost:8080", (_, _) => Task.FromResult<string?>(null), server);
        var error = await Assert.ThrowsAsync<ApiException>(() => client.WhoAmIAsync(CancellationToken.None));
        Assert.True(error.NeedsSignIn);
        Assert.Contains("Sign in to Foundry", error.Message);
    }

    [Fact]
    public void Plain_http_is_only_allowed_to_this_machine()
    {
        Assert.Throws<ArgumentException>(() => new ServerClient("http://devfactory.lan:8080", (_, _) => Task.FromResult<string?>(null)));
        using var https = new ServerClient("https://devfactory.lan", (_, _) => Task.FromResult<string?>(null));
        using var local = new ServerClient("http://127.0.0.1:8080", (_, _) => Task.FromResult<string?>(null));
    }
}
