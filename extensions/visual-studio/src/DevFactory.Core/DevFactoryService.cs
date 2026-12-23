using System.Diagnostics;

namespace DevFactory.Core;

/// <summary>
/// One connection to a DevFactory server and the developer's Foundry session for it.
/// User mode: the Foundry token goes with each request. Service mode: DEVFACTORY_API_TOKEN, if set
/// in the environment (for trying a server on this machine); never saved by the extension.
/// </summary>
public sealed class DevFactoryService : IDisposable
{
    private readonly HttpMessageHandler? handler;
    private readonly Func<string, string> storePath;
    private FoundrySession? session;
    private FoundrySignIn? signIn;

    public DevFactoryService(ClientSettings settings, HttpMessageHandler? handler = null, Func<string, string>? storePath = null)
    {
        Settings = settings;
        this.handler = handler;
        this.storePath = storePath ?? FoundrySession.DefaultStorePath;
        Client = new ServerClient(new Uri(settings.ServerUrl), TokenAsync, handler);
    }

    public ClientSettings Settings { get; }

    public ServerClient Client { get; }

    public ServerInfo? Info { get; private set; }

    public bool UsesFoundrySignIn => Info?.Foundry is not null && Info.Auth is "user" or "mixed";

    public bool IsSignedIn => session?.IsSignedIn ?? false;

    public async Task<ServerInfo> ConnectAsync(CancellationToken ct)
    {
        Info = await Client.InfoAsync(ct);
        if (UsesFoundrySignIn)
        {
            signIn = new FoundrySignIn(Info.Foundry!, handler);
            session = new FoundrySession(storePath(Info.Foundry!.Url)) { Remember = Settings.RememberSignIn };
        }
        return Info;
    }

    public async Task SignInAsync(Action<string>? openBrowser, CancellationToken ct)
    {
        if (session is null || signIn is null)
        {
            throw new SignInException("This server does not use Foundry sign-in.");
        }
        session.Remember = Settings.RememberSignIn;
        await session.SignInAsync(signIn, openBrowser ?? OpenInBrowser, ct);
    }

    public void SignOut() => session?.SignOut();

    public static void OpenInBrowser(string url) => Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });

    private async Task<string?> TokenAsync(bool forceRefresh, CancellationToken ct)
    {
        if (session is not null && signIn is not null && session.IsSignedIn)
        {
            var token = await session.GetAccessTokenAsync(signIn, forceRefresh, ct);
            if (token is not null)
            {
                return token;
            }
        }
        if (Info?.Auth is "service" or "mixed")
        {
            return Environment.GetEnvironmentVariable("DEVFACTORY_API_TOKEN");
        }
        return null;
    }

    public void Dispose() => Client.Dispose();
}
