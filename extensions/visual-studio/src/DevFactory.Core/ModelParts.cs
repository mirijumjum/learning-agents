namespace DevFactory.Core;

/// <summary>The parts of the agent's work. Search and Simple are what it gives to its helpers.</summary>
public enum Part
{
    Plan,
    Work,
    Review,
    Search,
    Simple,
}

/// <summary>Which of the server's two models does each part of the agent's work.</summary>
public static class ModelParts
{
    /// <summary>The powerful model plans and reviews, the fast one searches and does what is simple, and the chosen one does the rest.</summary>
    public static string For(Part part, string chosen) => part switch
    {
        Part.Plan or Part.Review => "strong",
        Part.Search or Part.Simple => "fast",
        _ => chosen,
    };
}
