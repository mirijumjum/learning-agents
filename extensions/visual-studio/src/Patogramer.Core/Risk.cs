using System.Text.RegularExpressions;

namespace Patogramer.Core;

/// <summary>
/// How closely a change deserves to be looked at, so the delicate ones go first. By simple rules that can be read here:
/// a help to choose the order, not a judgement of the code.
/// </summary>
/// <param name="Level">high, normal or low</param>
/// <param name="Reason">security, money, data, commands, deleted, settings, docs, tests or comments; null: nothing special.</param>
public sealed record Risk(string Level, string? Reason = null)
{
    private const RegexOptions AnyCase = RegexOptions.IgnoreCase;
    private static readonly string[] Order = ["high", "normal", "low"];

    private static readonly (Regex Path, string Reason)[] Paths =
    [
        (new(@"(^|[/_.-])(auth(?!or(?!i[sz]))|oauth|login|signin|security|permissions?|crypto|password)", AnyCase), "security"),
        (new(@"(^|[/_.-])migrations?[/_.-]|\.sql$", AnyCase), "data"),
        (new("(^|[/_.-])(payments?|billing|invoices?|checkout)", AnyCase), "money"),
    ];

    private static readonly (Regex Line, string Reason)[] Lines =
    [
        (new(@"passw(or)?d|\bsecret(?!ar)|api_?key|(access|auth|bearer|refresh)_?token|encrypt|decrypt|authori[sz]|authenticat|(check|has|grant|require|revoke|deny|allow)\w{0,20}permissions?(?![a-z])|verify_?(ssl|cert)", AnyCase), "security"),
        (new(@"\b(drop|truncate|alter)\s+(table|column|database)\b|\bdelete\s+from\b|(File|Directory)\.Delete\(|\brm\s+-\w*r|\b(rmSync|unlinkSync|unlink|rmtree|deleteMany|DropTable|DropColumn)\(", AnyCase), "data"),
        (new(@"(?<![.\w])(eval|exec|execSync|spawn|spawnSync|system|popen)\(|\b(child_process|cp|os|getRuntime\(\))\.(exec|execSync|spawn|spawnSync|system|popen)\(|Process\.Start\(|subprocess\.|innerHTML\b"), "commands"),
        (AsWords("price", "amount", "currency", "vat", "discount", "invoice", "payment", "precio", "importe", "iva", "descuento", "factura"), "money"),
    ];

    /// <summary>How something looks, whatever its name says.</summary>
    private static readonly Regex Style = new(@"\.(css|scss|sass|less|svg)$", AnyCase);
    private static readonly Regex Docs = new(@"\.(md|markdown|txt|rst|adoc)$", AnyCase);
    private static readonly Regex Comment = new(@"^\s*(//|/\*|\*|#(?!\s*(include|define|if|else|endif|pragma|region|nullable)\b)|<!--|--\s|'''|"""""")");

    public static Risk Of(string path, string action, string? before, string? after)
    {
        if (Docs.IsMatch(path))
        {
            return new Risk("low", "docs");
        }
        if (Workspace.IsSensitive(path))
        {
            return new Risk("high", "settings");
        }
        if (action == "delete")
        {
            return new Risk("high", "deleted");
        }
        if (RelatedTests.IsTest(path))
        {
            return new Risk("low", "tests");
        }
        if (Documents.Is(path))
        {
            return new Risk("normal");
        }
        var changed = LineDiff.Compute(before, after).Where(op => op.Kind != ' ' && op.Text.Trim().Length > 0).Select(op => op.Text).ToList();
        if (action == "modify" && changed.All(Comment.IsMatch))
        {
            return new Risk("low", "comments");
        }
        if (Style.IsMatch(path))
        {
            return new Risk("normal");
        }
        var reason = Paths.FirstOrDefault(p => p.Path.IsMatch(path)).Reason
            ?? Lines.FirstOrDefault(l => changed.Any(line => !Comment.IsMatch(line) && l.Line.IsMatch(line))).Reason;
        return reason is null ? new Risk("normal") : new Risk("high", reason);
    }

    /// <summary>Words of a line, alone or inside a name: "price" is in unitPrice, total_price and PRICE, but not in priceless.</summary>
    private static Regex AsWords(params string[] words)
    {
        string All(Func<string, string> written) => string.Join("|", words.Select(written));
        var capital = All(word => char.ToUpperInvariant(word[0]) + word.Substring(1));
        return new Regex($"((?<![A-Za-z])({All(word => word)})|({capital}))s?(?![a-z]|Of[A-Z])|(?<![A-Z])({All(word => word.ToUpperInvariant())})(?![A-Z]{{2}})");
    }

    /// <summary>The delicate ones first and the trivial ones last; those alike, as they were.</summary>
    public static IReadOnlyList<PendingChange> Sort(IEnumerable<PendingChange> changes) => changes.OrderBy(c => Array.IndexOf(Order, c.Risk.Level)).ToList();
}
