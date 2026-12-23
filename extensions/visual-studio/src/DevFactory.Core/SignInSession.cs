using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace DevFactory.Core;

/// <summary>
/// Keeps the developer's sign-in. The ID token lives in memory; the refresh token, if the
/// developer chose "remember", is stored encrypted for this Windows user only (DPAPI).
/// Refresh tokens rotate, so renewals are serialised and the newest one is always saved.
/// </summary>
public sealed class SignInSession
{
    private static readonly byte[] Entropy = Encoding.UTF8.GetBytes("DevFactory.SignInSession.v1");
    private static readonly TimeSpan RenewBefore = TimeSpan.FromMinutes(2);
    private readonly SemaphoreSlim gate = new(1, 1);
    private readonly string storePath;
    private SignInTokens? tokens;

    public SignInSession(string storePath)
    {
        this.storePath = storePath;
    }

    public static string DefaultStorePath(string issuer)
    {
        var name = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(issuer.TrimEnd('/').ToLowerInvariant())))[..16];
        return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "DevFactory", $"signin-{name}.bin");
    }

    public bool Remember { get; set; } = true;

    public bool IsSignedIn => tokens is not null || File.Exists(storePath);

    public async Task SignInAsync(CompanySignIn signIn, Action<string> openBrowser, CancellationToken ct)
    {
        var fresh = await signIn.SignInAsync(openBrowser, ct);
        await gate.WaitAsync(ct);
        try
        {
            Keep(fresh);
        }
        finally
        {
            gate.Release();
        }
    }

    /// <summary>A valid token, renewed with the refresh token when needed; null if not signed in.</summary>
    public async Task<string?> GetTokenAsync(CompanySignIn signIn, bool forceRefresh, CancellationToken ct)
    {
        await gate.WaitAsync(ct);
        try
        {
            tokens ??= Load();
            if (tokens is null)
            {
                return null;
            }
            if (!forceRefresh && tokens.ExpiresAt - DateTimeOffset.UtcNow > RenewBefore)
            {
                return tokens.Token;
            }
            if (tokens.RefreshToken is null)
            {
                SignOutLocked();
                return null; // expired and nothing to renew it with: sign in again
            }
            try
            {
                Keep(await signIn.RefreshAsync(tokens.RefreshToken, ct));
            }
            catch (SignInException)
            {
                SignOutLocked(); // the refresh token was revoked, expired or already used
                return null;
            }
            return tokens!.Token;
        }
        finally
        {
            gate.Release();
        }
    }

    public void SignOut()
    {
        gate.Wait();
        try
        {
            SignOutLocked();
        }
        finally
        {
            gate.Release();
        }
    }

    private void SignOutLocked()
    {
        tokens = null;
        if (File.Exists(storePath))
        {
            File.Delete(storePath);
        }
    }

    private void Keep(SignInTokens fresh)
    {
        // The issuer may not return a new refresh token on every renewal: keep the previous one then.
        tokens = fresh with { RefreshToken = fresh.RefreshToken ?? tokens?.RefreshToken };
        if (Remember && tokens.RefreshToken is not null)
        {
            Directory.CreateDirectory(Path.GetDirectoryName(storePath)!);
            var plain = JsonSerializer.SerializeToUtf8Bytes(new Stored(tokens.RefreshToken));
            var temporary = storePath + ".tmp";
            File.WriteAllBytes(temporary, Dpapi.Protect(plain, Entropy));
            File.Move(temporary, storePath, overwrite: true);
        }
        else if (File.Exists(storePath))
        {
            File.Delete(storePath);
        }
    }

    private SignInTokens? Load()
    {
        if (!File.Exists(storePath))
        {
            return null;
        }
        try
        {
            var plain = Dpapi.Unprotect(File.ReadAllBytes(storePath), Entropy);
            var stored = JsonSerializer.Deserialize<Stored>(plain);
            // An already expired token: the first call renews it with the refresh token.
            return stored?.RefreshToken is { Length: > 0 } refresh ? new SignInTokens("", DateTimeOffset.MinValue, refresh) : null;
        }
        catch (Exception ex) when (ex is CryptographicException or JsonException or IOException)
        {
            File.Delete(storePath);
            return null;
        }
    }

    private sealed record Stored(string RefreshToken);
}
