using System.Net;
using System.Text;
using System.Text.RegularExpressions;

namespace Patogramer.Core;

/// <summary>
/// What a web page says, from its HTML, in something like Markdown: it goes over it once, from tag to tag.
/// As extensions/vscode/src/core/htmlText.ts.
/// </summary>
public sealed class HtmlText
{
    /// <summary>With less text than this, what was left out was probably the page itself.</summary>
    private const int MinText = 200;

    private const RegexOptions Loose = RegexOptions.IgnoreCase | RegexOptions.CultureInvariant;

    /// <summary>What a page has around its text.</summary>
    private static readonly HashSet<string> Around = ["nav", "footer", "aside", "svg", "noscript", "template", "iframe", "form", "button", "select", "dialog"];

    /// <summary>Their content is not HTML.</summary>
    private static readonly HashSet<string> Raw = ["script", "style", "title", "textarea"];

    private static readonly HashSet<string> Blocks =
    [
        "p", "div", "section", "article", "main", "header", "ul", "ol", "dl", "dt", "dd", "table", "tr", "blockquote", "figure", "figcaption", "hr", "br", "details", "summary",
    ];

    private readonly string html;
    private readonly Uri address;
    private readonly HashSet<string> left;
    private readonly StringBuilder text = new();
    private int at;
    private int pre;
    private (int At, string Href)? link;
    private string skipping = "";
    private int depth;

    /// <param name="left">The elements that are left out.</param>
    private HtmlText(string html, Uri address, HashSet<string> left)
    {
        this.html = html;
        this.address = address;
        this.left = left;
    }

    /// <param name="Ends">It closes the element.</param>
    /// <param name="Text">As it is written, up to a length.</param>
    private sealed record Tag(string Name, bool Ends, string Text);

    /// <summary>What a page says, in something like Markdown.</summary>
    public static string Of(string html, Uri address)
    {
        var title = new HtmlText(Regex.Match(html, "<title[^>]{0,200}>([^<]{0,500})", Loose).Groups[1].Value, address, []).Read();
        var start = Regex.Match(html, @"<main[\s>]", Loose);
        var end = Regex.Match(html, @"</main\s*>", Loose);
        var text = start.Success && end.Success && end.Index > start.Index ? new HtmlText(html.Substring(start.Index, end.Index - start.Index), address, Around).Read() : "";
        if (text.Length < MinText)
        {
            text = new HtmlText(html, address, Around).Read();
        }
        if (text.Length < MinText)
        {
            text = new HtmlText(html, address, []).Read();
        }
        return title.Length > 0 && !text.Contains(title) ? $"# {title}\n\n{text}" : text;
    }

    private string Read()
    {
        var lastClose = html.LastIndexOf('>');
        while (at < html.Length)
        {
            var open = html.IndexOf('<', at);
            if (open < 0 || open > lastClose)
            {
                Add(html.Substring(at));
                break;
            }
            Add(html.Substring(at, open - at));
            if (TagAt(open) is { } tag && IsWanted(tag))
            {
                Take(tag);
            }
        }
        var lines = string.Join("\n", text.ToString().Replace("\r", "").Split('\n').Select(l => l.TrimEnd()));
        return Regex.Replace(lines, "\n{3,}", "\n\n").Trim();
    }

    /// <summary>The tag that starts there, and goes on after it. Null: it was a comment, a mark or a loose "&lt;".</summary>
    private Tag? TagAt(int open)
    {
        if (string.CompareOrdinal(html, open, "<!--", 0, 4) == 0)
        {
            var end = html.IndexOf("-->", open + 4, StringComparison.Ordinal);
            at = end < 0 ? html.Length : end + 3;
            return null;
        }
        var close = html.IndexOf('>', open);
        var tag = Regex.Match(html.Substring(open, Math.Min(close - open, 40)), "^<(/?)([a-z][a-z0-9-]*)", Loose);
        if (!tag.Success)
        {
            var isMark = html[open + 1] is '!' or '?' or '/';
            Add(isMark ? "" : "<");
            at = isMark ? close + 1 : open + 1;
            return null;
        }
        at = close + 1;
        return new Tag(tag.Groups[2].Value.ToLowerInvariant(), tag.Groups[1].Length > 0, html.Substring(open, Math.Min(close - open, 4000)));
    }

    /// <summary>False for what is left out, with everything inside it, and for what is not HTML.</summary>
    private bool IsWanted(Tag tag)
    {
        var inside = skipping.Length > 0;
        if (inside && tag.Name == skipping)
        {
            depth += tag.Ends ? -1 : 1;
            skipping = depth == 0 ? "" : skipping;
        }
        if (Raw.Contains(tag.Name))
        {
            if (!tag.Ends)
            {
                var end = html.IndexOf($"</{tag.Name}", at, StringComparison.OrdinalIgnoreCase);
                at = end < 0 ? html.Length : end;
            }
            return false;
        }
        if (inside)
        {
            return false;
        }
        if (left.Contains(tag.Name))
        {
            if (!tag.Ends && html[at - 2] != '/')
            {
                (skipping, depth) = (tag.Name, 1);
            }
            return false;
        }
        return true;
    }

    private void Take(Tag tag)
    {
        var (name, ends, _) = tag;
        switch (name)
        {
            case "h1" or "h2" or "h3" or "h4" or "h5" or "h6":
                Line(ends ? "\n\n" : $"\n\n{new string('#', name[1] - '0')} ");
                break;
            case "pre":
                Line("\n```\n");
                pre = Math.Max(0, pre + (ends ? -1 : 1));
                break;
            case "code" when pre == 0:
                Add("`");
                break;
            case "li":
                Line(ends ? "\n" : "\n- ");
                break;
            case "td" or "th":
                Add(ends ? " | " : "");
                break;
            case "a":
                TakeLink(tag);
                break;
            default:
                if (Blocks.Contains(name))
                {
                    Line(name == "p" ? "\n\n" : "\n");
                }
                break;
        }
    }

    private void TakeLink(Tag tag)
    {
        if (!tag.Ends)
        {
            link = (text.Length, Target(tag.Text, address));
        }
        else if (link is { } opened)
        {
            var label = opened.At < text.Length ? text.ToString(opened.At, text.Length - opened.At).Trim() : "";
            if (opened.Href.Length > 0 && label.Length > 0 && pre == 0 && label.IndexOf('\n') < 0)
            {
                text.Length = opened.At;
                text.Append($"[{label}]({opened.Href})");
            }
            link = null;
        }
    }

    private void Add(string piece)
    {
        if (skipping.Length > 0 || piece.Length == 0)
        {
            return;
        }
        var plain = WebUtility.HtmlDecode(piece);
        if (pre == 0)
        {
            plain = Regex.Replace(plain, @"\s+", " ");
            plain = text.Length == 0 || char.IsWhiteSpace(text[text.Length - 1]) ? plain.TrimStart() : plain;
        }
        text.Append(plain);
    }

    private void Line(string end)
    {
        while (pre == 0 && text.Length > 0 && char.IsWhiteSpace(text[text.Length - 1]))
        {
            text.Length--;
        }
        text.Append(end);
    }

    /// <summary>Where a link goes, or nothing if it is only to another place of the same page.</summary>
    private static string Target(string tag, Uri address)
    {
        var href = Regex.Match(tag, @"\shref\s*=\s*(?:""([^""]*)""|'([^']*)'|([^\s""'>]+))", Loose);
        var value = WebUtility.HtmlDecode(string.Concat(href.Groups[1].Value, href.Groups[2].Value, href.Groups[3].Value));
        if (!href.Success || !Uri.TryCreate(address, value, out var url) || (url.Scheme != Uri.UriSchemeHttps && url.Scheme != Uri.UriSchemeHttp))
        {
            return "";
        }
        var target = url.GetLeftPart(UriPartial.Query);
        return target == address.AbsoluteUri ? "" : target;
    }
}
