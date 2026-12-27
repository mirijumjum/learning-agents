using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using Newtonsoft.Json.Serialization;

namespace DevFactory.Core;

/// <summary>The JSON contract of the DevFactory server (snake_case on the wire), as in extensions/vscode models.ts.</summary>
public static class Json
{
    public static readonly JsonSerializerSettings Wire = new()
    {
        ContractResolver = new DefaultContractResolver { NamingStrategy = new SnakeCaseNamingStrategy() },
        NullValueHandling = NullValueHandling.Ignore,
        DateParseHandling = DateParseHandling.None,
    };

    /// <summary>What the panel draws and the saved conversations (camelCase).</summary>
    public static readonly JsonSerializerSettings Panel = new()
    {
        ContractResolver = new DefaultContractResolver { NamingStrategy = new CamelCaseNamingStrategy() },
        NullValueHandling = NullValueHandling.Ignore,
        DateParseHandling = DateParseHandling.None,
    };
}

public sealed record FoundryInfo(string Url, string AuthorizeUrl, string TokenUrl, string ClientId, string Scopes, string RedirectUri);

/// <param name="Features">Optional abilities, such as "ask_stream" (answers sent as they are written).</param>
public sealed record ServerInfo(
    string Name, string Version, string Auth, bool Enabled, IReadOnlyList<string>? Kinds, FoundryInfo? Foundry, IReadOnlyList<string>? Features = null);

public sealed record WhoAmI(string User, string Auth, string Provider, IReadOnlyDictionary<string, string>? Models);

public sealed record SourceFile(string Path, string Content);

public sealed record Selection(string Path, string Text, int StartLine, int EndLine);

public sealed record Round(string Instruction, string Summary);

public sealed record AskRequest(string Question, IReadOnlyList<SourceFile> Files, Selection? Selection = null);

public sealed record AskResponse(string Answer, int Tokens);

public sealed record ProposeRequest(
    string Instruction, string Kind, IReadOnlyList<SourceFile> Files, Selection? Selection, IReadOnlyList<Round> History);

/// <param name="Action">create, modify or delete</param>
public sealed record Change(string Path, string Action, string Content, string Diff);

public sealed record Proposal(string Summary, IReadOnlyList<Change> Changes, int Tokens);

public sealed record ReviewRequest(string Diff, string Request, IReadOnlyList<SourceFile> Files);

public sealed record Finding(string Path, int Line, string Severity, string Message);

public sealed record Review(string Summary, IReadOnlyList<Finding> Findings, int Tokens);

public sealed record JobRequest(string Prompt, IReadOnlyList<string>? Languages);

public sealed record JobSummary(string Id, string Status, string? Created = null, string? Finished = null, string? Prompt = null, string? Error = null);

public sealed record JobList(IReadOnlyList<JobSummary> Jobs);

public sealed record Job(
    string Id, string Status, string? Created, string? Started, string? Finished, string? Prompt,
    IReadOnlyList<string>? Progress, string? Error, JObject? Result);

public static class Kinds
{
    public static readonly string[] All = ["edit", "tests", "fix", "refactor", "document"];
}
