using System.Text.RegularExpressions;

namespace Patogramer.Core;

/// <summary>What the agent asks the developer, and what it tells the model of where it works.</summary>
internal static class AgentPrompts
{
    /// <summary>Tells the model that the steps it sees are of an earlier time.</summary>
    private const string GoesOn =
        "(This task stopped half way and the developer now wants you to go on with it. The steps below are what you had done. They may have changed files " +
        "since, or kept only part of your changes: read a file again before changing it.)";

    /// <summary>Tells the model that some of what it did is gone.</summary>
    private const string GoesBack =
        "(The developer has gone back to this moment of your work: what you did after the steps below no longer exists. From here they want something else: {0})";

    private static readonly Regex Bullet = new(@"^\s*(\d+[.)]|[-*])\s+");

    /// <summary>The question of a task that goes on, with what the model has to know of that.</summary>
    /// <param name="instead">What is wanted now, if it goes back to an earlier step.</param>
    public static string GoesOnWith(string question, string? instead) =>
        $"{question.Replace(GoesOn, "").TrimEnd()}\n\n{(instead is null ? GoesOn : string.Format(GoesBack, instead))}";

    /// <summary>What is not text is not kept between one time and the next.</summary>
    public static string MadeAgain(IReadOnlyList<string> names) =>
        $"(These files that you had made or changed are not text and are now as they were before your work: {string.Join(", ", names)}. If they are still needed, make them again.)";

    /// <summary>Shows the plan before anything is changed: the developer can correct it, or ask for another.</summary>
    public static async Task<PlanReply> ApprovePlanAsync(ChatTask task, IReadOnlyList<string> steps, string? notes)
    {
        var reply = await task.PromptAsync(new Prompt(
            "plan", T("This is my plan. Is it all right?"), [new PromptOption("ok", T("Go ahead")), new PromptOption("other", T("Another plan"))], notes, Steps: steps));
        if (reply.Value != "ok")
        {
            return new PlanReply(false, [], reply.Text);
        }
        var wanted = reply.Text.Split('\n').Select(line => Bullet.Replace(line, "").Trim()).Where(line => line.Length > 0).ToList();
        return new PlanReply(true, wanted.Count > 0 ? wanted : steps);
    }

    /// <summary>Asks for permission for one thing, and offers to allow it for longer if it can be.</summary>
    public static Prompt Permission(PermissionRequest request, bool always, bool risky)
    {
        var lasting = request.Kind switch
        {
            "edit" => T("Allow all changes in this task"),
            "page" => T("Always this site, in this project"),
            _ => T("Always in this project"),
        };
        return new Prompt(
            "permission", request.Title,
            [new PromptOption("once", T("Allow")), .. always ? new[] { new PromptOption("always", lasting) } : [], new PromptOption("no", T("No"))],
            request.Reason, request.Detail, request.Kind == "edit",
            request.Kind == "external" ? T("This tool belongs to another program: it gets what is shown here, and may act outside this project.")
                : !risky ? null
                : request.Kind == "page" ? T("This address is inside your computer or your network, and what it says goes to the model.")
                : T("Look at it twice: it could affect things outside this project."));
    }

    /// <summary>Where the agent works and what is around it, for the model.</summary>
    public static string Environment(string? check, string autonomy, Container? container) => string.Join("\n",
        container?.Text ?? "System: Windows, commands run in cmd.exe.",
        check is null ? "No tests or build were found, so there is no run_check: check your work in another way if you can." : $"run_check runs: {check}",
        $"{(container is null ? "Installed dependencies are shared with the project. " : "")}Files that Git ignores are not in the copy.",
        autonomy == "ask"
            ? "The developer is asked for permission for each change and command."
            : "Nobody is watching: decide by yourself, and say in the final answer what you assumed. Risky commands are refused.");

    /// <summary>What the developer should know about the check, whatever the model says.</summary>
    public static string EndText(AgentFinished done)
    {
        var why = done.Stopped switch
        {
            "rounds" => T("Stopped: it reached the most steps a task may take (Tools > Options > Patogramer, Agent: most steps)."),
            "tokens" => T("Stopped: it reached the most tokens a task may use (Tools > Options > Patogramer, Agent: most tokens)."),
            _ => "",
        };
        return string.Join("\n\n", new[] { done.Text, why }.Where(t => t.Length > 0));
    }
}
