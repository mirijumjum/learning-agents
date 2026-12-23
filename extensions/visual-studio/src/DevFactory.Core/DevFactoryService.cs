using System.Diagnostics;

namespace DevFactory.Core;

/// <summary>
/// One connection to a DevFactory server and the developer's sign-in for it.
/// With a company sign-in, its token goes with each request. Without one: DEVFACTORY_API_TOKEN, if set
/// in the environment (for trying a server on this machine); never saved by the extension.
/// </summary>
public sealed class DevFactoryService : IDisposable
{
    private readonly HttpMessageHandler? handler;
    private readonly Func<string, string> storePath;
    private SignInSession? session;
    private CompanySignIn? signIn;

    public DevFactoryService(ClientSettings settings, HttpMessageHandler? handler = null, Func<string, string>? storePath = null)
    {
        Settings = settings;
        this.handler = handler;
        this.storePath = storePath ?? SignInSession.DefaultStorePath;
        Client = new ServerClient(new Uri(settings.ServerUrl), TokenAsync, handler);
    }

    public ClientSettings Settings { get; }

    public ServerClient Client { get; }

    public ServerInfo? Info { get; private set; }

    public bool UsesCompanySignIn => Info?.SignIn is not null;

    public bool IsSignedIn => session?.IsSignedIn ?? false;

    public async Task<ServerInfo> ConnectAsync(CancellationToken ct)
    {
        Info = await Client.InfoAsync(ct);
        if (UsesCompanySignIn)
        {
            signIn = new CompanySignIn(Info!.SignIn!, handler);
            session = new SignInSession(storePath(Info.SignIn!.Issuer)) { Remember = Settings.RememberSignIn };
        }
        return Info;
    }

    public async Task SignInAsync(Action<string>? openBrowser, CancellationToken ct)
    {
        if (session is null || signIn is null)
        {
            throw new SignInException("This server has no company sign-in.");
        }
        session.Remember = Settings.RememberSignIn;
        await session.SignInAsync(signIn, openBrowser ?? OpenInBrowser, ct);
    }

    public void SignOut() => session?.SignOut();

    public static void OpenInBrowser(string url) => Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });

    private async Task<string?> TokenAsync(bool forceRefresh, CancellationToken ct)
    {
        if (session is not null && signIn is not null)
        {
            return await session.GetTokenAsync(signIn, forceRefresh, ct); // with a sign-in, never the shared token
        }
        return Environment.GetEnvironmentVariable("DEVFACTORY_API_TOKEN");
    }

    public void Dispose() => Client.Dispose();
}
