using System.Text.RegularExpressions;

namespace Patogramer.Core;

/// <summary>What the developer changed in a line that a proposal wrote.</summary>
public sealed record Correction(string From, string To);

/// <summary>The corrections in one file of one proposal.</summary>
public sealed record Corrected(string Proposal, string Path, IReadOnlyList<Correction> Found);

/// <summary>A correction that repeats.</summary>
public sealed record Lesson(string From, string To, int Times);

/// <summary>
/// What the developer always corrects in the changes they accept ("var" becomes "int"), to offer it as a rule of the
/// project. It is found here, with no model, and stays on this computer until they say yes.
/// </summary>
public static class Corrections
{
    private const int MaxText = 60;
    private const int Kept = 100;

    /// <summary>The same correction this many times, in this many proposals, is a habit.</summary>
    private const int Times = 3;
    private const int Proposals = 2;
    private static readonly Regex Token = new(@"[\p{L}\p{N}_]+|\s+|[^\p{L}\p{N}_\s]");
    private static readonly Regex Identifier = new(@"^[\p{L}_][\p{L}\p{N}_]*$");
    private static readonly Regex Word = new(@"[\p{L}_]");

    /// <summary>What was corrected in the lines that a proposal wrote.</summary>
    /// <param name="before">The file without the proposal; <paramref name="accepted"/>, with it; <paramref name="now"/>, as the developer left it.</param>
    public static IReadOnlyList<Correction> In(string? before, string accepted, string now)
    {
        var own = new HashSet<string>(LineDiff.Compute(before, accepted).Where(op => op.Kind == '+').Select(op => op.Text));
        var found = new List<Correction>();
        List<string> removed = [], added = [];
        void Pair()
        {
            if (removed.Count == added.Count) // line by line: otherwise it was written again
            {
                found.AddRange(removed.Zip(added, (from, to) => own.Contains(from) ? Between(from, to) : null).OfType<Correction>().Where(c => !IsOwnName(c.From, accepted)));
            }
            removed.Clear();
            added.Clear();
        }
        foreach (var op in LineDiff.Compute(accepted, now))
        {
            if (op.Kind == ' ')
            {
                Pair();
            }
            else
            {
                (op.Kind == '-' ? removed : added).Add(op.Text);
            }
        }
        Pair();
        return found;
    }

    /// <summary>Keeps what was corrected in a file, in place of what was known of it for that proposal.</summary>
    public static List<Corrected> Keep(IEnumerable<Corrected> all, Corrected one)
    {
        var kept = all.Where(c => c.Proposal != one.Proposal || c.Path != one.Path).ToList();
        if (one.Found.Count > 0)
        {
            kept.Add(one);
        }
        return kept.Skip(kept.Count - Kept).ToList();
    }

    /// <summary>The correction that is a habit and was not offered yet.</summary>
    public static Lesson? LessonIn(IReadOnlyList<Corrected> all, IReadOnlyList<Correction> answered)
    {
        var seen = all.SelectMany(c => c.Found.Select(found => (Correction: found, c.Proposal))).GroupBy(c => c.Correction).ToList();
        // Somebody who corrects it both ways has no habit.
        var habit = seen.Where(g => g.Count() >= Times && g.Select(c => c.Proposal).Distinct().Count() >= Proposals
            && !answered.Contains(g.Key) && !seen.Any(other => other.Key == new Correction(g.Key.To, g.Key.From))).OrderByDescending(g => g.Count()).FirstOrDefault();
        return habit is null ? null : new Lesson(habit.Key.From, habit.Key.To, habit.Count());
    }

    /// <summary>
    /// A name that the code itself gives to something ("total" in "var total = 1"). Calling it another way is about that
    /// code; a habit is about the words that all the code shares, like "var" or "println".
    /// </summary>
    private static bool IsOwnName(string word, string code) => Identifier.IsMatch(word) && Regex.IsMatch(
        code,
        $@"(?<![.\w]|:\s*){word}\s*(=(?![=>])|:(?!:))|\b(def|function|func|fn|class|interface|struct|enum|record)\s+{word}\b"
        + $@"|\b(?!(return|as|is|in|of|new|await|yield|else|not|and|or|throw|typeof|case)\b)\w+[>\]?]*\s+{word}\s*[;,)=]",
        RegexOptions.Multiline);

    /// <summary>What one line was changed to in another, if it is a single piece with words.</summary>
    private static Correction? Between(string before, string after)
    {
        var a = Token.Matches(before).Cast<Match>().Select(m => m.Value).ToList();
        var b = Token.Matches(after).Cast<Match>().Select(m => m.Value).ToList();
        var swapped = a.Count == b.Count ? a.Zip(b, (from, to) => (from, to)).Where(p => p.from != p.to).Distinct().ToList() : [];
        if (swapped.Count == 1) // the same word, maybe several times
        {
            return WorthKeeping(swapped[0].from, swapped[0].to, a.Where((token, i) => token == b[i]));
        }
        var start = 0;
        while (start < a.Count && start < b.Count && a[start] == b[start])
        {
            start++;
        }
        var end = 0;
        while (end < a.Count - start && end < b.Count - start && a[a.Count - 1 - end] == b[b.Count - 1 - end])
        {
            end++;
        }
        return WorthKeeping(
            string.Concat(a.Skip(start).Take(a.Count - end - start)).Trim(),
            string.Concat(b.Skip(start).Take(b.Count - end - start)).Trim(),
            a.Take(start).Concat(a.Skip(a.Count - end)));
    }

    /// <param name="same">The rest of the line. Without words in it, the line is another one.</param>
    private static Correction? WorthKeeping(string from, string to, IEnumerable<string> same) =>
        same.Any(Word.IsMatch) && Word.IsMatch(from) && Word.IsMatch(to) && from.Length <= MaxText && to.Length <= MaxText ? new Correction(from, to) : null;
}
