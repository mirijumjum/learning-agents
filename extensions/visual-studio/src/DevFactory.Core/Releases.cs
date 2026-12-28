namespace DevFactory.Core;

/// <summary>A newer version of the extension. <paramref name="Url"/>: where to download it, if the company says so.</summary>
public sealed record NewVersion(string Version, IReadOnlyList<string> Notes, string Url);

/// <summary>The notice of a new version. The server says which came with it: nothing is asked to anybody else.</summary>
public static class NewVersions
{
    /// <summary>The version to tell the developer about, unless they have it or already said "not now" to it.</summary>
    public static NewVersion? Find(Releases? releases, string installed, string? dismissed, string language)
    {
        if (releases?.VisualStudio is not { } latest || latest.Version == dismissed || !IsNewer(latest.Version, installed))
        {
            return null;
        }
        var notes = latest.Notes.TryGetValue(language, out var own) || latest.Notes.TryGetValue("en", out own) ? own : [];
        return new NewVersion(latest.Version, notes, SafeLink(releases.Url));
    }

    public static bool IsNewer(string version, string than) =>
        System.Version.TryParse(version, out var one) && System.Version.TryParse(than, out var other) && one > other;

    /// <summary>An address that can be opened in the browser, or nothing.</summary>
    private static string SafeLink(string? address) =>
        Uri.TryCreate(address, UriKind.Absolute, out var url) && (url.Scheme == Uri.UriSchemeHttps || (url.Scheme == Uri.UriSchemeHttp && url.IsLoopback)) ? url.AbsoluteUri : "";
}
