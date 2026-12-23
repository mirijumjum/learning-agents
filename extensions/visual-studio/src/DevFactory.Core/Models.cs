using System.Text.Json;
using System.Text.Json.Serialization;

namespace DevFactory.Core;

/// <summary>The JSON contract of the DevFactory server (snake_case on the wire).</summary>
public static class Json
{
    public static readonly JsonSerializerOptions Options = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    };
}

public sealed record ServerInfo(string Name, string Version, string Mode, string Auth, bool Enabled, IReadOnlyList<string> Kinds, SignInInfo? SignIn);

/// <summary>How to sign in with the company account (OpenID Connect).</summary>
public sealed record SignInInfo(string Issuer, string AuthorizeUrl, string TokenUrl, string ClientId, string Scopes, string RedirectUri);

public sealed record WhoAmI(string User, string Auth, string Mode, IReadOnlyDictionary<string, string> Models);

public sealed record SourceFile(string Path, string Content);

public sealed record Selection(string Path, string Text, int StartLine, int EndLine);

public sealed record Round(string Instruction, string Summary);

public sealed record AskRequest(string Question, IReadOnlyList<SourceFile> Files, Selection? Selection);

public sealed record AskResponse(string Answer, int Tokens);

public sealed record ProposeRequest(
    string Instruction, string Kind, IReadOnlyList<SourceFile> Files, Selection? Selection, IReadOnlyList<Round> History);

public sealed record Change(string Path, string Action, string Content, string Diff);

public sealed record Proposal(string Summary, IReadOnlyList<Change> Changes, int Tokens);

public sealed record ReviewRequest(string Diff, string Request, IReadOnlyList<SourceFile> Files);

public sealed record Finding(string Path, int Line, string Severity, string Message);

public sealed record Review(string Summary, IReadOnlyList<Finding> Findings, int Tokens);

public sealed record JobRequest(string Prompt, IReadOnlyList<string>? Languages);

public sealed record JobSummary(string Id, string Status, string Created, string? Finished, string Prompt, string? Error);

public sealed record JobList(IReadOnlyList<JobSummary> Jobs);

public sealed record Job(
    string Id, string Status, string Created, string? Started, string? Finished, string Prompt,
    IReadOnlyList<string> Progress, string? Error, JsonElement? Result);

public static class Kinds
{
    public const string Edit = "edit";
    public const string Tests = "tests";
    public const string Fix = "fix";
    public const string Refactor = "refactor";
    public const string Document = "document";
}
