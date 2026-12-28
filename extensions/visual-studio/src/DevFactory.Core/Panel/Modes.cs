namespace DevFactory.Core;

/// <summary>What the panel can do. The kind is what the server calls it, for the ones that change code.</summary>
/// <param name="Optional">Can be sent with an empty text box.</param>
public sealed record Mode(string Id, string? Kind = null, bool Optional = false)
{
    public static readonly IReadOnlyList<Mode> All =
    [
        new("ask"),
        new("agent"),
        new("edit", "edit"),
        new("tests", "tests", true),
        new("fix", "fix"),
        new("refactor", "refactor", true),
        new("document", "document", true),
        new("review", Optional: true),
        new("job"),
    ];

    /// <summary>Of the Agent tab.</summary>
    public bool Agent => Id is "agent" or "job";

    /// <summary>A button of the chat, instead of one of its modes.</summary>
    public bool Quick => Id is "tests" or "fix" or "refactor" or "document";

    public bool SendsFiles => Id is not ("review" or "job");

    public (string Label, string Placeholder, string Working) Texts => Id switch
    {
        "ask" => (T("Ask"), T("What do you want to know about this code?"), T("Thinking about the answer…")),
        "agent" => (T("Agent"), T("Describe the task: it does it, tries it and fixes it…"), T("Working on the task…")),
        "edit" => (T("Edit"), T("Describe the change you want…"), T("Preparing the proposal…")),
        "tests" => (T("Tests"), T("(Optional) which cases to test…"), T("Writing the tests…")),
        "fix" => (T("Fix"), T("Describe the bug or paste the error…"), T("Looking for the fix…")),
        "refactor" => (T("Refactor"), T("(Optional) what to improve…"), T("Preparing the refactoring…")),
        "document" => (T("Document"), T("(Optional) what to document…"), T("Writing the documentation…")),
        "review" => (T("Review changes"), T("(Optional) what to look at…"), T("Reviewing the changes…")),
        _ => (T("Full task"), T("Describe the full task (it runs on the server)…"), T("Sending the task…")),
    };
}
