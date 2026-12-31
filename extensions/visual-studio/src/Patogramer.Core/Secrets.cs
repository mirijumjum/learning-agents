using System.Security.Cryptography;
using System.Text.RegularExpressions;
using Newtonsoft.Json.Linq;

namespace Patogramer.Core;

/// <summary>
/// Passwords and keys written in the code do not leave this computer: the model gets a placeholder instead of each one,
/// and what it writes back in a file gets the real value again. It finds what looks like one: a help, not a guarantee.
/// </summary>
public sealed class Secrets(string? salt = null)
{
    private const string Quoted = @"(?<quote>[""'`])(?<value>(?:(?!\k<quote>)[^\s\\]|\\\\){6,300})(?=\\?\k<quote>)";
    private const string Names = "(?<name>password|passwd|passphrase|passwort|contrase(?:ñ|n)a|pwd|secret|credential|api[_-]?key|access[_-]?key|account[_-]?key|private[_-]?key|token)";
    private const string Bare = @"(?<value>[^\s""'`#;,(){}\[\]<>$%]{8,300})(?=[ \t]*(?:[\r\n]|$))";

    private enum Looks
    {
        /// <summary>The pattern is enough.</summary>
        Any,
        Strong,

        /// <summary>Strong, or after the name of a password.</summary>
        Named,
    }

    /// <summary>In each one, "value" is what to hide and "before" what goes before it. NotNames: not when it could be the name of a variable.</summary>
    private static readonly (Regex Pattern, Looks Looks, bool NotNames)[] Rules =
    [
        Rule(@"(?<value>\b(?:AKIA|ASIA)[A-Z0-9]{16}\b)", ignoreCase: false),
        Rule(@"(?<value>\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,}|glpat-[A-Za-z0-9_-]{20,}|npm_[A-Za-z0-9]{36}|xox[abprs]-[A-Za-z0-9-]{10,}|AIza[A-Za-z0-9_-]{35}|[sr]k_live_[A-Za-z0-9]{16,}))", ignoreCase: false),
        Rule(@"(?<value>\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})", ignoreCase: false),
        Rule(@"(?<value>\bsk-[A-Za-z0-9_-]{20,})", Looks.Strong, ignoreCase: false),
        // user:password@ of an address
        Rule(@"(?<before>\b[a-z][a-z0-9+.-]{1,20}://[^\s:@/""'<>]{0,100}:)(?<value>[^\s@/""'<>]{3,200})(?=@)"),
        // connection strings
        Rule(@"(?<before>\b(?:AccountKey|SharedAccessKey)=)(?<value>[A-Za-z0-9+/=]{20,})"),
        Rule(@"(?<before>;[ \t]*(?:password|pwd)[ \t]*=[ \t]*)(?<value>[^\s;""'<>]{4,200})(?=[;""'])", notNames: true),
        Rule(@"(?<before>\b(?:password|pwd)=)(?<value>[^\s;""'<>]{4,200})(?=;[ \t]*[a-z][a-z ]*=)"),
        Rule(@"(?<before>\b(?:Bearer|Basic)[ \t]+)(?<value>[A-Za-z0-9._~+/=-]{16,})", Looks.Strong),
        Rule(@"(?<before>--?(?:password|passwd|token|secret|api-key)[ =][""']?)(?<value>[^\s""']{6,200})", Looks.Strong),
        // password = "...", "password": "...", const token: string = "...", key="password" value="..."
        Rule($@"(?<before>{Names}[\\""'\]]*\s*(?::\s*[A-Za-z]+\s*)?(?:=>|:=|:|=" + "{1,3}" + @"|!==?|value\s*=)\s*[@$bruf]{0,2}\\?)" + Quoted, Looks.Named),
        Rule(@"(?<before><[a-z0-9_.-]{0,40}" + Names + @">\s*)(?<value>[^\s<>]{6,300})(?=\s*</)", Looks.Named),
        // DB_PASSWORD=..., password: ...
        Rule($@"(?<before>{Names}[""']?(?:=|[ \t]*:[ \t]*))" + Bare, Looks.Strong),
        Rule($@"(?<before>{Names}[""']?[ \t]*=[ \t]*)" + Bare, Looks.Strong, notNames: true),
    ];

    private static readonly Regex Placeholder = new("HIDDEN_SECRET_[0-9a-f]{6}_[0-9]{5}");

    /// <summary>The lines after the first one of a private key, also inside a JSON text ("\n").</summary>
    private static readonly Regex Key = new(
        @"(?<before>-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----)(?<body>(?:[ \t]*(?:\r?\n|\\r\\n|\\n)[ \t+-]*(?:[A-Za-z-]+: [^\r\n\\]*|[A-Za-z0-9+/=]*)(?=[ \t]*(?:[\r\n""'\\]|$)))*)");

    private static readonly Regex KeyBreak = new(@"(\r?\n|\\r\\n|\\n)");
    private static readonly Regex KeyLine = new(@"^(?<start>[ \t+-]*)(?<value>[A-Za-z0-9+/=]{4,})$");

    /// <summary>Texts that say what goes there: ${password}, %PASSWORD%, &lt;your key&gt;, ****.</summary>
    private static readonly Regex NotOne = new(@"\$\{|\{\{|#\{|^\$\(|^\$[A-Za-z_][A-Za-z0-9_]*$|^%[A-Za-z0-9_]+%$|^\{.*\}$|^<.*>$|^(.)\1*$");

    /// <summary>A variable, or a property of one.</summary>
    private static readonly Regex Name = new(@"^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$");

    /// <summary>Words that go where a password would, in a form or in a translation.</summary>
    private static readonly Regex Words = new("pass|pwd|secret|token|key|user|field|input|string|required|hidden|text|example|optional|^[A-Z][a-zà-ÿ]+$|^[a-z]+([./_-][a-z]+)+$");
    private static readonly Regex ForPasswords = new("^(pass|contrase|pwd)", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

    /// <summary>What the model did not say in a file nor to an application of its own is not given back: it stays as a placeholder.</summary>
    private static readonly Dictionary<string, string[]> GivenBack = new() { ["edit_file"] = ["old_text", "new_text"], ["write_file"] = ["content"], ["call_app"] = ["headers", "body"] };

    /// <summary>What the server needs as it is.</summary>
    private static readonly string[] AsItIs = ["id", "name", "path", "kind", "model", "project", "image"];

    private readonly string salt = salt ?? NewSalt();
    private readonly object padlock = new();
    private readonly Dictionary<string, string> placeholders = [];
    private readonly Dictionary<string, string> values = [];

    /// <summary>The model wrote them: there is nothing to hide from it.</summary>
    private readonly HashSet<string> known = [];
    private Regex? everywhere;

    private static string NewSalt()
    {
        var bytes = new byte[3];
        using var random = RandomNumberGenerator.Create();
        random.GetBytes(bytes);
        return string.Concat(bytes.Select(b => b.ToString("x2")));
    }

    private static (Regex, Looks, bool) Rule(string pattern, Looks looks = Looks.Any, bool notNames = false, bool ignoreCase = true) =>
        (new Regex(pattern, RegexOptions.CultureInvariant | (ignoreCase ? RegexOptions.IgnoreCase : RegexOptions.None)), looks, notNames);

    /// <summary>The same text or object, with placeholders.</summary>
    public JToken Hide(JToken what)
    {
        lock (padlock)
        {
            Each(what, Replace); // first all of them: one may be named in a text and not in another
            return Each(what, text =>
            {
                var hidden = Replace(text);
                return everywhere?.Replace(hidden, m => placeholders.TryGetValue(m.Value, out var placeholder) ? placeholder : m.Value) ?? hidden;
            });
        }
    }

    /// <summary>The same text or object, with the real values.</summary>
    public JToken Show(JToken what)
    {
        lock (padlock)
        {
            return Each(what, text => Placeholder.Replace(text, m => values.TryGetValue(m.Value, out var value) ? value : m.Value));
        }
    }

    /// <summary>Something the model wrote: the passwords in it are its own, such as those of a test.</summary>
    public void Written(JToken what)
    {
        lock (padlock)
        {
            Each(what, text => Find(text, value =>
            {
                if (!placeholders.ContainsKey(value))
                {
                    known.Add(value);
                }
                return value;
            }));
        }
    }

    /// <summary>What the model asks for, ready to be done.</summary>
    public List<ToolCall> ShowInCalls(IEnumerable<ToolCall> calls) => calls.Select(call =>
    {
        var given = GivenBack.TryGetValue(call.Name, out var names) ? names : [];
        return call with { Arguments = new JObject((call.Arguments ?? []).Properties().Select(p => new JProperty(p.Name, given.Contains(p.Name) ? Show(p.Value) : p.Value))) };
    }).ToList();

    private static JToken Each(JToken what, Func<string, string> change) => what switch
    {
        JValue { Type: JTokenType.String } text => new JValue(change((string)text!)),
        JArray list => new JArray(list.Select(item => Each(item, change))),
        JObject item => new JObject(item.Properties().Select(p => new JProperty(p.Name, AsItIs.Contains(p.Name) ? p.Value : Each(p.Value, change)))),
        _ => what,
    };

    private string Replace(string text) => Find(text, value => known.Contains(value) ? value : PlaceholderOf(value));

    private static bool IsStrong(string value) =>
        value.Length >= 8 && value.Any(c => c is (>= 'a' and <= 'z') or (>= 'A' and <= 'Z')) && value.Any(c => c is >= '0' and <= '9');

    private static string Find(string text, Func<string, string> change)
    {
        text = Key.Replace(text, m => m.Groups["before"].Value + string.Concat(
            KeyBreak.Split(m.Groups["body"].Value).Select(line => KeyLine.Replace(line, l => l.Groups["start"].Value + change(l.Groups["value"].Value)))));
        foreach (var (pattern, looks, notNames) in Rules)
        {
            text = pattern.Replace(text, m =>
            {
                var value = m.Groups["value"].Value;
                var isOne = !Placeholder.IsMatch(value) && !NotOne.IsMatch(value) && !(notNames && Name.IsMatch(value))
                    && (looks == Looks.Any || IsStrong(value) || (looks == Looks.Named && ForPasswords.IsMatch(m.Groups["name"].Value) && !Words.IsMatch(value)));
                return isOne ? m.Groups["before"].Value + m.Groups["quote"].Value + change(value) : m.Value;
            });
        }
        return text;
    }

    private string PlaceholderOf(string value)
    {
        if (!placeholders.TryGetValue(value, out var placeholder))
        {
            placeholder = $"HIDDEN_SECRET_{salt}_{placeholders.Count + 1:00000}";
            placeholders[value] = placeholder;
            values[placeholder] = value;
            if (IsStrong(value))
            {
                everywhere = new Regex(string.Join("|", placeholders.Keys.Where(IsStrong).OrderByDescending(v => v.Length).Select(Regex.Escape).Prepend(Placeholder.ToString())));
            }
        }
        return placeholder;
    }
}
