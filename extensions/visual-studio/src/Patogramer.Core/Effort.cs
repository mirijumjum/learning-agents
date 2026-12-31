namespace Patogramer.Core;

/// <summary>How much the agent puts into a task, in one choice: each level is a value for every one of these settings.</summary>
public sealed class Effort
{
    /// <summary>The defaults of the settings are those of "balanced".</summary>
    private static readonly Dictionary<string, Effort> Levels = new()
    {
        ["quick"] = new() { Plan = false, Review = false, TestFirst = false, Helpers = false, MixModels = false, Model = "fast", MaxTokens = 500_000 },
        ["balanced"] = new() { Plan = true, Review = true, TestFirst = true, Helpers = false, MixModels = true, Model = "strong", MaxTokens = 2_000_000 },
        ["thorough"] = new() { Plan = true, Review = true, TestFirst = true, Helpers = true, MixModels = false, Model = "strong", MaxTokens = 5_000_000 },
    };

    private bool Plan { get; set; }

    private bool Review { get; set; }

    private bool TestFirst { get; set; }

    private bool Helpers { get; set; }

    private bool MixModels { get; set; }

    private string Model { get; set; } = "";

    private int MaxTokens { get; set; }

    /// <summary>The level the settings are, or "custom".</summary>
    /// <param name="plans">Whether the plan counts: it does nothing if the agent does not ask, or the server does not have it.</param>
    /// <param name="choosesModel">Whether the models count: they do nothing if the server has only one.</param>
    public static string LevelOf(ClientSettings now, bool plans = true, bool choosesModel = true) =>
        Levels.FirstOrDefault(l => (!plans || l.Value.Plan == now.AgentPlan)
            && l.Value.Review == now.AgentReview
            && l.Value.TestFirst == now.AgentTestFirst
            && l.Value.Helpers == now.AgentHelpers
            && l.Value.MaxTokens == now.AgentMaxTokens
            && (!choosesModel || (l.Value.MixModels == now.AgentMixModels && l.Value.Model == now.AgentModel))).Key ?? "custom";

    /// <summary>Puts the settings at a level; false if there is no such one.</summary>
    public static bool Set(ClientSettings settings, string level)
    {
        if (!Levels.TryGetValue(level, out var wanted))
        {
            return false;
        }
        (settings.AgentPlan, settings.AgentReview, settings.AgentTestFirst) = (wanted.Plan, wanted.Review, wanted.TestFirst);
        (settings.AgentHelpers, settings.AgentMixModels, settings.AgentModel, settings.AgentMaxTokens) = (wanted.Helpers, wanted.MixModels, wanted.Model, wanted.MaxTokens);
        return true;
    }
}
