namespace DevFactory.Core;

/// <summary>The connection to the DevFactory server (or the demo): who we are, the Foundry sign-in and the API token.</summary>
public sealed class Connection(Controller host)
{
    private FoundrySession? session;
    private FoundrySignIn? helper;
    private int attempt;

    public IDevFactoryApi? Client { get; private set; }

    public ServerInfo? Info { get; private set; }

    public WhoAmI? Who { get; private set; }

    public string Error { get; private set; } = "";

    public bool Demo => Client is DemoClient;

    public bool Streams => Info?.Features?.Contains("ask_stream") == true;

    /// <summary>Makes the clients; the tests give their own.</summary>
    public Func<ClientSettings, TokenProvider, IDevFactoryApi> Create { get; set; } =
        (settings, tokens) => settings.DemoMode ? new DemoClient() : new ServerClient(settings.ServerUrl, tokens);

    public void Disconnect()
    {
        attempt++;
        Client = null; // not disposed: an answer may still be arriving
        Info = null;
        Who = null;
        session = null;
        helper = null;
        Error = "";
    }

    private async Task<string?> TokenAsync(bool forceRefresh, CancellationToken ct)
    {
        if (session is not null && helper is not null && await session.GetAccessTokenAsync(helper, forceRefresh, ct) is { } token)
        {
            return token;
        }
        return Info?.Auth == "user" ? null : ApiToken();
    }

    private string? ApiToken() => host.Tokens.Read() ?? Environment.GetEnvironmentVariable("DEVFACTORY_API_TOKEN");

    /// <summary>Reads the server's settings and who we are (or starts the demo). Quiet keeps errors in the panel only.</summary>
    public async Task<bool> ConnectAsync(bool quiet = false)
    {
        Disconnect();
        var mine = attempt;
        try
        {
            var client = Create(host.Settings, TokenAsync);
            var info = await client.InfoAsync(CancellationToken.None);
            if (mine != attempt)
            {
                return Client is not null; // the settings changed while waiting: another attempt is on its way
            }
            Client = client;
            Info = info;
            if (info.Foundry is { } foundry)
            {
                helper = new FoundrySignIn(foundry);
                session = new FoundrySession(host.SessionPath(foundry.Url)) { Remember = host.Settings.RememberSignIn };
            }
            await RefreshWhoAsync();
            return true;
        }
        catch (Exception ex) when (mine == attempt)
        {
            Error = ex.Message;
            if (!quiet)
            {
                OfferDemo();
            }
            return false;
        }
        finally
        {
            host.Notify();
        }
    }

    private async void OfferDemo()
    {
        if (await host.Ide.NoticeAsync($"DevFactory: {Error}", T("Try demo mode"), warning: true))
        {
            host.SetDemo(true);
        }
    }

    private async Task RefreshWhoAsync()
    {
        Who = null;
        var canSend = session?.IsSignedIn == true || (Info?.Auth != "user" && !string.IsNullOrEmpty(ApiToken()));
        if (Client is null || (!canSend && Info?.Foundry is not null))
        {
            return; // nothing to send yet: the panel offers the Foundry sign-in
        }
        try
        {
            Who = await Client.WhoAmIAsync(CancellationToken.None);
        }
        catch (ApiException ex) when (ex.NeedsSignIn)
        {
            // the panel offers the sign-in
        }
    }

    public async Task<IDevFactoryApi> EnsureAsync()
    {
        if (Client is null && !await ConnectAsync())
        {
            throw new InvalidOperationException(Error.Length > 0 ? Error : T("There is no connection to the server."));
        }
        return Client!;
    }

    public async Task SignInAsync()
    {
        await EnsureAsync();
        if (session is not { } current || helper is not { } signIn)
        {
            _ = host.Ide.NoticeAsync(Demo
                ? T("Demo mode does not need a sign-in.")
                : T("This server does not use the Foundry sign-in: use the API token (DevFactory: Save the API token)."));
            return;
        }
        await host.WithBusyAsync(T("Waiting for the sign-in in the browser…"), async ct =>
        {
            await current.SignInAsync(signIn, host.Ide.OpenBrowser, ct);
            await RefreshWhoAsync();
            host.Say(Who is null ? T("Signed in.") : T("Signed in as {0}.", Who.User));
        });
    }

    public void SignOut()
    {
        session?.SignOut();
        if (!Demo)
        {
            Who = null;
        }
        host.Say(T("Signed out of Foundry."));
        host.Notify();
    }

    /// <summary>The server says the sign-in expired: offer to sign in again.</summary>
    public async void SignInExpired(string message)
    {
        if (session is null)
        {
            return;
        }
        Who = null;
        if (await host.Ide.NoticeAsync($"DevFactory: {message}", T("Sign in to Foundry"), warning: true))
        {
            await host.GuardAsync(SignInAsync);
        }
    }

    public async Task SetApiTokenAsync()
    {
        var token = await host.Ide.InputAsync(
            T("DevFactory API token"),
            T("Only for servers in service or mixed mode. It is kept in the system's secure store. Leave it empty to delete it."), "", password: true);
        if (token is not null)
        {
            host.Tokens.Save(token);
            await ConnectAsync();
        }
    }

    /// <summary>The model's name when it says something: the team's own models. Foundry's are long identifiers.</summary>
    private string ModelName =>
        Who is { Provider: not "foundry", Models: { } models } && models.TryGetValue("strong", out var name) ? name : "";

    /// <summary>The panel's view of the connection.</summary>
    public object View() => new
    {
        server = Client?.BaseUrl ?? host.Settings.ServerUrl,
        connected = Client is not null,
        demo = Demo,
        error = Error,
        auth = Info?.Auth ?? "",
        foundry = Info?.Foundry is not null,
        user = Who?.User ?? "",
        model = ModelName,
        enabled = Info?.Enabled ?? true,
    };
}
