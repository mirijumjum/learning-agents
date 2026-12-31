using System.Net;
using System.Net.Security;
using System.Net.Sockets;
using System.Security.Cryptography.X509Certificates;
using System.Text.RegularExpressions;
using Newtonsoft.Json;

namespace DevFactory.Core;

/// <param name="Id">address, server, certificate, session or model</param>
/// <param name="State">running, ok, warn, fail or skip</param>
/// <param name="Detail">What was found, as it is.</param>
/// <param name="Fix">What to do about it.</param>
public sealed record DiagnosisStep(string Id, string Title, string State, string? Detail = null, string? Fix = null);

/// <summary>
/// Finds out why there is no connection, step by step, and says how to fix it: the address, the server, its certificate,
/// the session and the model.
/// </summary>
/// <param name="client">Makes a client that gives up soon.</param>
/// <param name="signedIn">Whether there is a session of the company sign-in.</param>
/// <param name="onSteps">Called every time a step changes.</param>
/// <param name="patient">Makes one that waits for longer, for the model: a local one may have to load first.</param>
public sealed class Diagnosis(string address, Func<IDevFactoryApi> client, Func<ServerInfo, bool> signedIn, Action<IReadOnlyList<DiagnosisStep>> onSteps,
    Func<IDevFactoryApi>? patient = null)
{
    private const int SlowSeconds = 20;

    /// <summary>The same as in the other extension (diagnosis.ts), with the codes of <see cref="CodeOf"/>.</summary>
    private static readonly (Regex Text, string Trouble)[] Troubles =
    [
        (new("ERR_INTERNET_DISCONNECTED|ENETUNREACH|ENETDOWN"), "offline"),
        (new("ENOTFOUND|EAI_AGAIN|ERR_NAME_NOT_RESOLVED"), "name"),
        (new("PROXY|ERR_TUNNEL", RegexOptions.IgnoreCase), "proxy"),
        (new("ECONNREFUSED|ERR_CONNECTION_REFUSED"), "refused"),
        (new("CERT_HAS_EXPIRED|CERT_NOT_YET_VALID|ERR_CERT_DATE_INVALID"), "expired"),
        (new("ERR_TLS_CERT_ALTNAME_INVALID|ERR_CERT_COMMON_NAME_INVALID"), "otherName"),
        (new("SELF_SIGNED|UNABLE_TO_VERIFY|UNABLE_TO_GET_ISSUER|CERT_UNTRUSTED|CERT_SIGNATURE_FAILURE|ERR_CERT_|self.signed certificate|unable to (verify|get)", RegexOptions.IgnoreCase), "untrusted"),
        (new("EPROTO|ERR_SSL|WRONG_VERSION_NUMBER"), "notSecure"),
        (new("TIMEDOUT|TIMED_OUT|TIMEOUT", RegexOptions.IgnoreCase), "slow"),
    ];

    private static readonly string[] OfCertificate = ["untrusted", "expired", "otherName", "notSecure"];

    private readonly List<DiagnosisStep> steps =
    [
        new("address", T("The address"), "running"),
        new("server", T("The server"), "skip"),
        new("certificate", T("The certificate"), "skip"),
        new("session", T("Your session"), "skip"),
        new("model", T("The model"), "skip"),
    ];

    /// <summary>Why a request did not arrive: offline, name, proxy, refused, expired, otherName, untrusted, notSecure, slow or other.</summary>
    public static string TroubleOf(int status, string text) =>
        Troubles.FirstOrDefault(t => t.Text.IsMatch(text)).Trouble ?? (status == 408 ? "slow" : "other");

    /// <summary>The error of the system, with the names it has everywhere: the messages of .NET are in the language of Windows.</summary>
    public static string CodeOf(Exception? ex)
    {
        for (; ex is not null; ex = ex.InnerException)
        {
            switch (ex)
            {
                case SocketException socket:
                    return socket.SocketErrorCode switch
                    {
                        SocketError.ConnectionRefused => "ECONNREFUSED",
                        SocketError.HostNotFound or SocketError.TryAgain or SocketError.NoData => "ENOTFOUND",
                        SocketError.TimedOut => "ETIMEDOUT",
                        SocketError.NetworkDown or SocketError.NetworkUnreachable or SocketError.HostUnreachable => "ENETUNREACH",
                        _ => socket.SocketErrorCode.ToString(),
                    };
                case WebException web:
                    switch (web.Status)
                    {
                        case WebExceptionStatus.NameResolutionFailure:
                            return "ENOTFOUND";
                        case WebExceptionStatus.ProxyNameResolutionFailure or WebExceptionStatus.RequestProhibitedByProxy:
                            return "PROXY";
                        case WebExceptionStatus.Timeout:
                            return "ETIMEDOUT";
                        case WebExceptionStatus.TrustFailure:
                            return "CERT_UNTRUSTED";
                        case WebExceptionStatus.SecureChannelFailure:
                            return "EPROTO";
                    }
                    break;
            }
        }
        return "";
    }

    /// <summary>What is wrong with a certificate that is not accepted: .NET does not say it. Nothing is sent.</summary>
    public static async Task<string> CertificateTroubleAsync(Uri url)
    {
        var errors = SslPolicyErrors.None;
        var dates = false;
        try
        {
            using var tcp = new TcpClient();
            await tcp.ConnectAsync(url.DnsSafeHost, url.Port);
            using var secure = new SslStream(tcp.GetStream(), false, (_, _, chain, found) =>
            {
                errors = found;
                var states = chain?.ChainStatus.Select(s => s.Status).ToList() ?? [];
                dates = states.Count > 0 && states.All(s => s is X509ChainStatusFlags.NotTimeValid);
                return true;
            });
            await secure.AuthenticateAsClientAsync(url.DnsSafeHost);
        }
        catch (Exception)
        {
            return "untrusted"; // the first try already said so
        }
        return dates ? "expired" : (errors & SslPolicyErrors.RemoteCertificateChainErrors) == 0 && (errors & SslPolicyErrors.RemoteCertificateNameMismatch) != 0 ? "otherName" : "untrusted";
    }

    private static string FixOf(string trouble, Uri url) => trouble switch
    {
        "offline" => T("This computer has no network. Check the cable, the Wi-Fi or the VPN."),
        "name" => T("No computer is called {0}. Check that the address is well written and, if it is a name of the company, that the VPN is on.", url.Host),
        "refused" => T("The computer {0} answers, but no server listens there. Check the port and that the DevFactory server is started.", url.Host),
        "slow" => T("{0} does not answer. A firewall may be in the way, the VPN may be off or the server may be stopped.", url.Authority),
        "proxy" => T("The proxy of Windows does not let it through. Check it in the settings of Windows, or ask for {0} to go without a proxy.", url.Host),
        "untrusted" => T("This computer does not know who signed the certificate. Ask for the root certificate of your company and install it in the system, then open the editor again."),
        "expired" => T("The certificate of the server is out of date, or the clock of this computer is wrong. Whoever takes care of the server has to renew it."),
        "otherName" => T("The certificate is for another name, not {0}. Write in the settings the name that the certificate has.", url.Host),
        "notSecure" => T("Something answers there without https. Check the port of the address: DevFactory may be behind another one."),
        _ => T("Send this to whoever takes care of the server."),
    };

    private void Set(string id, string state, string? detail = null, string? fix = null)
    {
        var at = steps.FindIndex(s => s.Id == id);
        steps[at] = steps[at] with { State = state, Detail = detail, Fix = fix };
        onSteps(steps.ToList());
    }

    private void Failed(string id, string detail, string fix) => Set(id, "fail", detail, fix);

    /// <summary>Looks at each thing in order, and stops at the first that does not work: the rest depend on it.</summary>
    public async Task<IReadOnlyList<DiagnosisStep>> RunAsync(CancellationToken ct)
    {
        if (LookAtAddress() is not { } url)
        {
            return steps;
        }
        using var api = client();
        if (await LookAtServerAsync(url, api, ct) is { } info && await LookAtSessionAsync(info, api, ct) && LookAtSettings(info))
        {
            await LookAtModelAsync(info, ct);
        }
        return steps;
    }

    private Uri? LookAtAddress()
    {
        try
        {
            var url = ServerClient.CheckAddress(address);
            Set("address", "ok", url.AbsoluteUri);
            return url;
        }
        catch (ArgumentException ex)
        {
            Failed("address", ex.Message, T("Write it in the settings, as whoever takes care of the server gave it to you."));
            return null;
        }
    }

    private async Task<ServerInfo?> LookAtServerAsync(Uri url, IDevFactoryApi api, CancellationToken ct)
    {
        Set("server", "running");
        var notDevFactory = T("What answers there is not DevFactory.");
        var checkAddress = T("Something answers there, but it is not DevFactory. Check the address: it may need another port or name.");
        try
        {
            var info = await api.InfoAsync(ct);
            if (info?.Name is null || string.IsNullOrEmpty(info.Auth))
            {
                Failed("server", notDevFactory, checkAddress);
                return null;
            }
            var secure = url.Scheme == Uri.UriSchemeHttps;
            Set("server", "ok", $"{info.Name} {info.Version}");
            Set("certificate", secure ? "ok" : "skip", secure ? null : T("Not needed: the server is in this computer."));
            return info;
        }
        catch (ApiException ex) when (ex.Status is 0 or HttpStatusCode.RequestTimeout)
        {
            await NotReachedAsync(url, ex);
        }
        catch (ApiException ex)
        {
            Failed("server", ex.Message, (int)ex.Status >= 500
                ? T("The way to the server works, but DevFactory does not answer behind it. Whoever takes care of it has to see whether it is started.") : checkAddress);
        }
        catch (JsonException)
        {
            Failed("server", notDevFactory, checkAddress);
        }
        return null;
    }

    private async Task NotReachedAsync(Uri url, ApiException ex)
    {
        var trouble = TroubleOf((int)ex.Status, ex.Code) is var known and not "other" ? known : TroubleOf((int)ex.Status, ex.Message);
        if (!OfCertificate.Contains(trouble))
        {
            Failed("server", ex.Message, FixOf(trouble, url));
            return;
        }
        Set("server", "ok", T("Something answers there."));
        Failed("certificate", ex.Message, FixOf(trouble == "untrusted" ? await CertificateTroubleAsync(url) : trouble, url));
    }

    private async Task<bool> LookAtSessionAsync(ServerInfo info, IDevFactoryApi api, CancellationToken ct)
    {
        Set("session", "running");
        var signIn = info.SignIn is not null ? T("Sign in with your company account, with the button of the panel.") : T("Save the API token again: command “Patogramer: Save the API token”.");
        if (info.SignIn is not null && !signedIn(info))
        {
            Failed("session", T("You have not signed in."), signIn);
            return false;
        }
        try
        {
            Set("session", "ok", (await api.WhoAmIAsync(ct)).User);
            return true;
        }
        catch (Exception ex) when (!ct.IsCancellationRequested)
        {
            Failed("session", ex.Message, ex is ApiException { NeedsSignIn: true } ? signIn
                : ex is ApiException { Status: HttpStatusCode.Forbidden } ? T("The server knows you, but does not let you in. Ask whoever takes care of it for access.")
                : T("Send this to whoever takes care of the server."));
            return false;
        }
    }

    /// <summary>What the server itself says of its model.</summary>
    private bool LookAtSettings(ServerInfo info)
    {
        if (!info.Enabled)
        {
            Failed("model", T("The agents are switched off on the server."), T("Whoever takes care of the server has switched them off. Ask when they will be back."));
            return false;
        }
        switch (info.ModelState)
        {
            case "down":
                Failed("model", T("The server works, but its model server does not answer."), T("Start it (Ollama, vLLM, LM Studio…), or change its address in “Connection and model”."));
                return false;
            case "missing":
                Failed("model", T("The model server does not have the model that is set."), T("Download that model there, or choose another in “Connection and model”."));
                return false;
            default:
                return true;
        }
    }

    private async Task LookAtModelAsync(ServerInfo info, CancellationToken ct)
    {
        Set("model", "running", info.Mode == "local" ? T("If it has to load first, it can take a few minutes.") : null);
        using var loading = (patient ?? client)();
        try
        {
            var began = DateTime.UtcNow;
            await loading.AskAsync(new AskRequest("Reply only with the word OK.", []) { Activity = "helper" }, ct);
            var seconds = Math.Max(1, (int)Math.Round((DateTime.UtcNow - began).TotalSeconds));
            var slow = seconds > SlowSeconds;
            Set("model", slow ? "warn" : "ok", T("It answers in {0} s.", seconds), slow ? T("It is slow: there may be many people using it, or it was asleep. Try again in a while.") : null);
        }
        catch (Exception ex) when (!ct.IsCancellationRequested)
        {
            Failed("model", ex.Message, ex is ApiException { Status: (HttpStatusCode)429 }
                ? T("You have used all your tokens of this month, or there are too many requests. If it goes on, ask for a higher limit.")
                : T("The server works, but the model behind it does not answer. Send this to whoever takes care of the server."));
        }
    }
}
