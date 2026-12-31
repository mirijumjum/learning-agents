using System.Security.Cryptography;
using System.Text;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace Patogramer.Core;

public static class Files
{
    public static string DataFolder => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Patogramer");

    /// <summary>The folders this extension used when the server was called DevFactory: they are kept, with their new name.</summary>
    public static void AdoptOldFolders() => AdoptOldFolders(
        Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData));

    public static void AdoptOldFolders(params string[] parents)
    {
        foreach (var parent in parents)
        {
            var (old, current) = (Path.Combine(parent, "DevFactory"), Path.Combine(parent, "Patogramer"));
            try
            {
                if (Directory.Exists(old) && !Directory.Exists(current))
                {
                    Directory.Move(old, current);
                }
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                // in use by the old extension: this one starts from nothing, and the old folder stays
            }
        }
    }

    /// <summary>Writes a file so that a crash leaves the old one or the new one, never half.</summary>
    public static void WriteAtomic(string path, byte[] content)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        var temporary = path + ".tmp";
        File.WriteAllBytes(temporary, content);
        if (File.Exists(path))
        {
            File.Replace(temporary, path, null);
        }
        else
        {
            File.Move(temporary, path);
        }
    }
}

/// <summary>Small things to remember between sessions (what the agent may do, how fast a server reads), in one JSON file.</summary>
public sealed class Memory(string path)
{
    private JObject? values;

    private JObject Values
    {
        get
        {
            if (values is null)
            {
                try
                {
                    values = File.Exists(path) ? JObject.Parse(File.ReadAllText(path)) : [];
                }
                catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or JsonException)
                {
                    values = []; // damaged: start again
                }
            }
            return values;
        }
    }

    public T? Get<T>(string key) => Values[key] is { } value ? value.ToObject<T>() : default;

    /// <summary>Null forgets it.</summary>
    public void Set(string key, object? value)
    {
        values = null; // another Visual Studio may have written meanwhile
        if (value is null)
        {
            Values.Remove(key);
        }
        else
        {
            Values[key] = JToken.FromObject(value);
        }
        Files.WriteAtomic(path, Encoding.UTF8.GetBytes(Values.ToString()));
    }
}

/// <summary>The API token of a server without the company sign-in, encrypted for this Windows user (DPAPI).</summary>
public sealed class ApiTokenStore(string path)
{
    // The old name of the server: with another text, what is already saved could not be read.
    private static readonly byte[] Entropy = Encoding.UTF8.GetBytes("DevFactory.ApiToken.v1");

    public string? Read()
    {
        try
        {
            return File.Exists(path) ? Encoding.UTF8.GetString(Dpapi.Unprotect(File.ReadAllBytes(path), Entropy)) : null;
        }
        catch (Exception ex) when (ex is CryptographicException or IOException)
        {
            return null;
        }
    }

    public void Save(string? token)
    {
        if (string.IsNullOrWhiteSpace(token))
        {
            File.Delete(path);
        }
        else
        {
            Files.WriteAtomic(path, Dpapi.Protect(Encoding.UTF8.GetBytes(token!.Trim()), Entropy));
        }
    }
}
