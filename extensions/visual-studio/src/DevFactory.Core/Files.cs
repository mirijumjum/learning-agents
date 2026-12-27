using System.Security.Cryptography;
using System.Text;

namespace DevFactory.Core;

public static class Files
{
    public static string DataFolder => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "DevFactory");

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

/// <summary>The API token of a server in service or mixed mode, encrypted for this Windows user (DPAPI).</summary>
public sealed class ApiTokenStore(string path)
{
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
