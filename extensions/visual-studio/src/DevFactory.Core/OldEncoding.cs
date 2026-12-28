using System.Text;

namespace DevFactory.Core;

/// <param name="Old">It is in the old encoding, not in UTF-8.</param>
public sealed record Decoded(string Text, bool Old);

/// <summary>
/// Files saved in the old encoding of Windows (Windows-1252, "ANSI"), as many old projects have. They are read and
/// written back in it: nobody has to convert them. Every byte has a character, so what is not changed stays the same.
/// </summary>
public static class OldEncoding
{
    private static readonly UTF8Encoding Utf8 = new(false, throwOnInvalidBytes: true);
    private static readonly Encoding Old = Encoding.GetEncoding(1252, EncoderFallback.ExceptionFallback, DecoderFallback.ExceptionFallback);

    /// <summary>The control characters a text may have.</summary>
    private static readonly byte[] Controls = [9, 10, 11, 12, 13, 26, 27];

    /// <summary>Of the bytes that are not UTF-8, what a text cannot have: control characters, or hardly anything but special letters.</summary>
    private static bool LooksLikeText(byte[] raw) =>
        raw.Count(b => b >= 0x80) <= raw.Length / 2 && !raw.Any(b => b < 32 && Array.IndexOf(Controls, b) < 0);

    /// <summary>The text of a file, or null if it is not text.</summary>
    public static Decoded? Decode(byte[] raw)
    {
        if (Array.IndexOf(raw, (byte)0) >= 0)
        {
            return null;
        }
        var found = ToText(raw);
        return found.Old && !LooksLikeText(raw) ? null : found;
    }

    /// <summary>Bytes that are known to be text, in one encoding or the other.</summary>
    public static Decoded ToText(byte[] raw)
    {
        try
        {
            return new Decoded(Utf8.GetString(raw), false);
        }
        catch (DecoderFallbackException)
        {
            return new Decoded(Old.GetString(raw), true);
        }
    }

    /// <summary>The bytes of a text. In the old encoding, it throws with the first character that does not exist there.</summary>
    public static byte[] Encode(string text, bool old)
    {
        try
        {
            return old ? Old.GetBytes(text) : new UTF8Encoding(false).GetBytes(text);
        }
        catch (EncoderFallbackException ex)
        {
            throw new MissingCharacterException(ex.CharUnknownHigh != 0 ? $"{ex.CharUnknownHigh}{ex.CharUnknownLow}" : $"{ex.CharUnknown}");
        }
    }

    /// <summary>The text of a file in either encoding. Null: there is none, or it is not text.</summary>
    public static string? ReadFile(string fullPath)
    {
        try
        {
            return Decode(File.ReadAllBytes(fullPath))?.Text;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return null;
        }
    }
}

public sealed class MissingCharacterException(string character) : Exception($"\"{character}\" does not exist in Windows-1252")
{
    public string Character { get; } = character;
}
