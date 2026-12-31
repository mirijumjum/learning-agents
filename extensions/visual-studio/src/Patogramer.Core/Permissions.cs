using System.Text.RegularExpressions;

namespace Patogramer.Core;

/// <param name="Kind">"edit" changes a file of the copy; "command" runs something; "external" uses a tool of an MCP server; "page" reads a web page; "note" writes a note of the project.</param>
/// <param name="Title">What it wants, in the developer's words.</param>
/// <param name="Detail">Exactly what would run or change.</param>
/// <param name="Key">Names what "always" allows: this very command, this very tool.</param>
/// <param name="Reason">Why, in the model's words.</param>
/// <param name="Chosen">The project's check: the developer chose that command, so it is not looked at for risks.</param>
/// <param name="Risk">Why it deserves a second look, when it is known. That of a command is worked out here.</param>
public sealed record PermissionRequest(string Kind, string Title, string Detail, string Key = "", string? Reason = null, bool Chosen = false, string? Risk = null);

/// <param name="Answer">once, always or no</param>
public sealed record PermissionReply(string Answer, string? Comment = null);

/// <summary>
/// What the agent may do without asking. With "ask", the developer says yes to each thing, and may say yes for good;
/// with "auto" nobody is asked, so what could do harm beyond the copy of the project is refused.
/// </summary>
/// <param name="ask">Asks the developer: the request, whether "always" can be offered (never for what could do harm) and the risk, if any.</param>
/// <param name="remembered">What the developer allowed for good in this project; <paramref name="remember"/> adds to it.</param>
public sealed class Permissions(string autonomy, Func<PermissionRequest, bool, string?, Task<PermissionReply>> ask, Func<string, bool> remembered, Action<string> remember)
{
    private const string Begins = @"(^|[&|;(]\s*)";

    private static readonly (Regex Pattern, string Risk)[] Risks = new (string, string)[]
    {
        (@"\bgit\b[^&|;]*\b(push|remote)\b", "it publishes or connects to a repository"),
        (@"\b(npm|pnpm|yarn|cargo|poetry|gem|vsce|ovsx)\b[^&|;]*\bpublish\b|\btwine\s+upload\b|\bnuget\b[^&|;]*\bpush\b|\bdocker\b[^&|;]*\bpush\b|\bgh\s+(pr|release|repo|api|workflow|secret)\b", "it publishes something"),
        (Begins + @"(kubectl|helm|terraform|pulumi|ansible|aws|az|gcloud|ssh|scp|rsync|ftp|sftp)\b", "it reaches other systems"),
        (Begins + @"(sudo|runas|su|doas|gsudo)\b|-Verb\s+RunAs", "it asks for administrator rights"),
        (Begins + @"(shutdown|reboot|mkfs|diskpart|fdisk|reg|regedit|schtasks|crontab|setx|systemctl|sc|bcdedit|cipher|vssadmin|icacls|takeown|chown)(\.exe)?(\s|$)|\bformat\s+[a-z]:", "it changes this computer"),
        (@"\b(curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod|bitsadmin|certutil)\b", "it downloads or sends data"),
        (@"\b(iex|invoke-expression|encodedcommand)\b|-enc\b|\|\s*(sh|bash|zsh|cmd|powershell|pwsh|python|node)\b", "it runs code that cannot be read here"),
        (@"\bgit\s+clean\b|\b(rm|rmdir|rd|del|erase|remove-item|ri)\b[^&|;]*(\s[""']?([a-z]:|~|\\|/(?![a-z]\b)|\$|%)|\.\.)", "it could delete things outside the copy of the project"),
        (@"(^|[\s""'=>])(~[\\/]|\$home\b|%userprofile%|%appdata%|\$env:|/etc/|/home/|/users/|[a-z]:[\\/])", "it uses files outside the copy of the project"),
        (@"(^|[\s""'=\\/])(\.ssh|\.aws|\.env|\.npmrc|\.netrc|id_rsa|credentials)\b", "it touches files that may hold secrets"),
    }.Select(r => (new Regex(r.Item1, RegexOptions.IgnoreCase | RegexOptions.CultureInvariant), r.Item2)).ToArray();

    private static readonly Regex Credential = new("token|secret|passw(or)?d|credential|api_?key|private_?key|access_?key", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

    /// <summary>Helpers work at the same time, but the developer is asked for one thing at a time.</summary>
    private readonly SemaphoreSlim asking = new(1, 1);
    private bool editsAllowed;

    /// <summary>Why a command deserves a second look. A help, not a barrier: a program can do anything the developer can.</summary>
    public static string? RiskOf(string command) => Risks.FirstOrDefault(r => r.Pattern.IsMatch(command)).Risk;

    /// <summary>A variable of Visual Studio's environment that commands do not get.</summary>
    public static bool IsCredential(string variable) => Credential.IsMatch(variable);

    /// <summary>Null if it may go on, or what to tell the model.</summary>
    public async Task<string?> RefusalAsync(PermissionRequest request)
    {
        await asking.WaitAsync();
        try
        {
            return await DecideAsync(request);
        }
        finally
        {
            asking.Release();
        }
    }

    private async Task<string?> DecideAsync(PermissionRequest request)
    {
        var risk = request is { Kind: "command", Chosen: false } ? RiskOf(request.Detail) : request.Risk;
        var key = $"{request.Kind}:{request.Key}";
        if (autonomy == "auto" && request.Kind == "page")
        {
            // Never without the developer's yes: here, the one they gave for good to that site.
            return risk is null && remembered(key)
                ? null
                : "Refused: the developer has not allowed this site, and nobody is being asked now. Go on without it, and say in the final answer which page you needed.";
        }
        if (autonomy == "auto")
        {
            return risk is null
                ? null
                : $"Refused: {risk}, and nobody is being asked for permission. Do it another way within the project, or tell the developer to run it.";
        }
        if (request.Kind == "edit" ? editsAllowed : risk is null && remembered(key))
        {
            return null;
        }
        var (answer, comment) = await ask(request, risk is null && request.Kind != "note", risk);
        if (answer == "always" && request.Kind == "edit")
        {
            editsAllowed = true;
        }
        else if (answer == "always" && risk is null)
        {
            remember(key);
        }
        return answer is "once" or "always"
            ? null
            : $"The developer said no.{(string.IsNullOrEmpty(comment) ? "" : $" They say: {comment}")} Do not try to get it another way.";
    }
}
