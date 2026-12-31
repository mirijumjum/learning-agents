namespace DevFactory.Core;

/// <summary>What the parts of one task share.</summary>
/// <param name="Check">The command that checks the project.</param>
/// <param name="Parts">The projects that it checks.</param>
/// <param name="Container">Where the commands run. Null: in this computer.</param>
/// <param name="Mixes">Each of the server's two models does what suits it.</param>
/// <param name="Did">Shows what is being done.</param>
/// <param name="Used">Tokens of the whole task, with those of its helpers.</param>
internal sealed record AgentJob(
    IDevFactoryApi Client, ServerInfo Info, ChatTask Task, string Root, string Project, string? Guide, string? Check, IReadOnlyList<ProjectPart> Parts, string Autonomy, Container? Container, Permissions Permissions,
    bool Chooses, bool Mixes, string Chosen, Action<string> Did, Action<int> Spent, Func<int> Used)
{
    internal const int DefaultToolChars = 60_000;

    public int ToolChars => Info.ToolChars ?? DefaultToolChars;

    /// <summary>The model for a part of the work. Null: the server has only one.</summary>
    public string? Model(Part part) => !Chooses ? null : Mixes ? ModelParts.For(part, Chosen) : Chosen;
}
