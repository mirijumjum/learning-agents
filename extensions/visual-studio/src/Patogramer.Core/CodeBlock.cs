namespace Patogramer.Core;

/// <summary>A function, method or class, with its lines (0-based, both included).</summary>
/// <param name="Line">The line of the name: the buttons go above it.</param>
public sealed record CodeBlock(string Name, int Line, int Start, int End)
{
    /// <summary>The smallest one around a line.</summary>
    public static CodeBlock? At(IEnumerable<CodeBlock> blocks, int line) =>
        blocks.Where(b => b.Start <= line && line <= b.End).OrderBy(b => b.End - b.Start).FirstOrDefault();
}
