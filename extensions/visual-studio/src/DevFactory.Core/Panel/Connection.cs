using Newtonsoft.Json;

namespace DevFactory.Core;

/// <summary>The connection to the DevFactory server (or the demo): who we are, the company sign-in and the API token.</summary>
public sealed class Connection(Controller host)
{
    private SignInSession? session;
    private CompanySignIn? helper;
    private int attempt;
    private int failures;
    private bool looking;

    /// <summary>How long it waits when it looks whether the server is still there.</summary>
    private static readonly TimeSpan PulseTime = TimeSpan.FromSeconds(5);

    /// <summary>Looking for what is wrong does not wait as long as an answer.</summary>
    private static readonly TimeSpan DiagnosisTime = TimeSpan.FromMinutes(1);

    /// <summary>The model may have to load first.</summary>
    private static readonly TimeSpan LoadingTime = TimeSpan.FromMinutes(5);

    /// <summary>The same one while Visual Studio is open: what a chat has hidden keeps its placeholder.</summary>
    private readonly Secrets hidden = new();

    public IDevFactoryApi? Client { get; private set; }

    public ServerInfo? Info { get; private set; }

    public WhoAmI? Who { get; private set; }

    public string Error { get; private set; } = "";

    /// <summary>The server was there, and no longer answers.</summary>
    public bool Lost { get; private set; }

    public bool Demo => Client is DemoClient;

    public bool Streams => Info?.Can("ask_stream") == true;

    /// <summary>Somebody can already ask something.</summary>
    public bool IsReady => Client is not null && (Demo || Who is not null);

    /// <summary>The server has two models, and the developer says which.</summary>
    public bool ChoosesModel => Info?.Can("model_choice") == true;

    /// <summary>Makes the clients; the tests give their own.</summary>
    public Func<ClientSettings, TokenProvider, IDevFactoryApi> Create { get; set; } =
        (settings, tokens) => settings.DemoMode ? new DemoClient() : new ServerClient(settings.ServerUrl, tokens);

    /// <summary>What works and what does not between here and the model. It asks with its own client: there may be no connection.</summary>
    public Task<IReadOnlyList<DiagnosisStep>> DiagnoseAsync(Action<IReadOnlyList<DiagnosisStep>> onSteps, CancellationToken ct)
    {
        var (own, signIn) = (session, helper);
        async Task<string?> Token(bool force, CancellationToken stop) => own is not null && signIn is not null ? await own.GetTokenAsync(signIn, force, stop) : ApiToken();
        return new Diagnosis(host.Settings.ServerUrl, () => new ServerClient(host.Settings.ServerUrl, Token, timeout: DiagnosisTime), info =>
        {
            signIn ??= new CompanySignIn(info.SignIn!);
            own ??= new SignInSession(host.SessionPath(info.SignIn!.Issuer)) { Remember = host.Settings.RememberSignIn };
            return own.IsSignedIn;
        }, onSteps, () => new ServerClient(host.Settings.ServerUrl, Token, timeout: LoadingTime)).RunAsync(ct);
    }

    public void Disconnect()
    {
        attempt++;
        Client = null; // not disposed: an answer may still be arriving
        Info = null;
        Who = null;
        session = null;
        helper = null;
        Error = "";
        Lost = false;
        failures = 0;
    }

    /// <summary>Whether the server is there now: the panel asks every few seconds. When it comes back, so does the connection.</summary>
    public async Task LookAsync()
    {
        if (Demo || looking || (Client is null && Error.Length == 0))
        {
            return; // nothing to look at, or nobody has tried to connect yet
        }
        looking = true;
        var mine = attempt;
        IDevFactoryApi? own = null;
        try
        {
            var client = Client ?? (own = Create(host.Settings, TokenAsync));
            var gone = false;
            ServerInfo? now = null;
            try
            {
                using var stop = new CancellationTokenSource(PulseTime);
                now = await client.InfoAsync(stop.Token);
                failures = mine == attempt ? 0 : failures;
            }
            catch (Exception ex)
            {
                gone = ex is ApiException { Status: 0 }; // nobody is there
                failures += mine == attempt ? 1 : 0;
            }
            if (mine != attempt)
            {
                return; // it connected to something else meanwhile
            }
            var lost = gone || failures > 1; // a server that is only slow once is not lost
            if (Client is null)
            {
                if (failures == 0)
                {
                    await ConnectAsync(quiet: true);
                }
            }
            else
            {
                var changed = now is not null && JsonConvert.SerializeObject(now) != JsonConvert.SerializeObject(Info);
                Info = now ?? Info; // how the model is, and what fits in it
                if (lost != Lost || changed)
                {
                    Lost = lost;
                    host.Notify();
                }
            }
        }
        catch (ArgumentException)
        {
            // the address is not valid: the panel already says so
        }
        finally
        {
            own?.Dispose();
            looking = false;
        }
    }

    /// <summary>With a sign-in, never the shared token.</summary>
    private async Task<string?> TokenAsync(bool forceRefresh, CancellationToken ct) =>
        session is not null && helper is not null ? await session.GetTokenAsync(helper, forceRefresh, ct) : ApiToken();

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
            if (client is ServerClient real)
            {
                real.ChosenModel = () => ChoosesModel && host.Settings.Model == "fast" ? "fast" : null; // the other is the usual one
                real.Secrets = () => host.Settings.HideSecrets ? hidden : null;
                real.OnWaiting = host.Tasks.Waiting;
            }
            Client = client;
            Info = info;
            if (info.SignIn is { } signIn)
            {
                helper = new CompanySignIn(signIn);
                session = new SignInSession(host.SessionPath(signIn.Issuer)) { Remember = host.Settings.RememberSignIn };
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
            host.Pages.Reset();
            host.Notify();
        }
    }

    private async void OfferDemo()
    {
        if (await host.Ide.NoticeAsync($"Patogramer: {Error}", T("Try demo mode"), warning: true))
        {
            host.Preferences.SetDemo(true);
        }
    }

    private async Task RefreshWhoAsync()
    {
        Who = null;
        if (Client is null || session?.IsSignedIn == false)
        {
            return; // the panel offers the sign-in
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

    /// <summary>Counts what was used, for the limit of the month.</summary>
    public void Spent(int tokens)
    {
        if (Who is { Allowance: { } allowance })
        {
            Who = Who with { Allowance = allowance with { Used = allowance.Used + tokens } };
        }
    }

    /// <summary>Uses the server at another address, and keeps it.</summary>
    public Task SetServerAsync(string address)
    {
        var url = ServerClient.CheckAddress(address).AbsoluteUri.TrimEnd('/');
        if (url == host.Settings.ServerUrl.TrimEnd('/') && !host.Settings.DemoMode)
        {
            return ConnectAsync(quiet: true);
        }
        host.Settings.ServerUrl = url;
        host.Settings.DemoMode = false;
        host.Settings.Save(); // it reconnects
        return Task.CompletedTask;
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
                : T("This server has no company sign-in: use the API token (Patogramer: Save the API token)."));
            return;
        }
        await host.Tasks.RunAsync(T("Waiting for the sign-in in the browser…"), async task =>
        {
            await current.SignInAsync(signIn, host.Ide.OpenBrowser, task.Ct);
            try
            {
                Who = await Client!.WhoAmIAsync(task.Ct);
            }
            catch (ApiException ex) when (ex.NeedsSignIn)
            {
                current.SignOut(); // the server does not take this account: the error says why
                throw;
            }
            host.Pages.Reset();
            task.Say(T("Signed in as {0}.", Who.User));
        });
    }

    public void SignOut()
    {
        session?.SignOut();
        if (!Demo)
        {
            Who = null;
        }
        host.Pages.Reset();
        host.Tasks.Say(T("Signed out."));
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
        if (await host.Ide.NoticeAsync($"Patogramer: {message}", T("Sign in"), warning: true))
        {
            await host.GuardAsync(SignInAsync);
        }
    }

    public async Task SetApiTokenAsync()
    {
        var token = await host.Ide.InputAsync(
            T("DevFactory API token"),
            T("Only for servers without the company sign-in. It is kept in the system's secure store. Leave it empty to delete it."), "", password: true);
        if (token is not null)
        {
            host.Tokens.Save(token);
            await ConnectAsync();
        }
    }

    /// <summary>The name of a model of the company's own (Palantir's are long identifiers).</summary>
    private string ModelName =>
        Who is { Mode: "local", Models: { } models } && models.TryGetValue("strong", out var name) ? name : "";

    /// <summary>The panel's view of the connection.</summary>
    public object View() => new
    {
        server = Client?.BaseUrl ?? host.Settings.ServerUrl,
        connected = Client is not null,
        lost = Lost,
        modelState = Info?.ModelState ?? "",
        demo = Demo,
        error = Error,
        auth = Info?.Auth ?? "",
        mode = Info?.Mode ?? "",
        signIn = session is not null,
        user = Who?.User ?? "",
        manager = Who?.Manager == true,
        allowance = Who?.Allowance,
        model = ModelName,
        enabled = Info?.Enabled ?? true,
    };
}
