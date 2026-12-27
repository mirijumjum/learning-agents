using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

namespace DevFactory.Core;

/// <summary>Links to folders that need no special rights on Windows (junctions).</summary>
public static class Junction
{
    /// <summary>Makes <paramref name="link"/> an entry to the folder <paramref name="target"/>. Deleting the link leaves the target alone.</summary>
    public static void Create(string link, string target)
    {
        Directory.CreateDirectory(link);
        using var handle = Open(link, 0x40000000, 0x02200000); // GENERIC_WRITE; the link itself, not what it points at
        var print = Path.GetFullPath(target);
        byte[] substitute = Encoding.Unicode.GetBytes(@"\??\" + print), name = Encoding.Unicode.GetBytes(print);
        using var data = new MemoryStream();
        using var writer = new BinaryWriter(data);
        writer.Write(0xA0000003u); // IO_REPARSE_TAG_MOUNT_POINT
        writer.Write((ushort)(8 + substitute.Length + 2 + name.Length + 2));
        writer.Write((ushort)0);
        writer.Write((ushort)0);
        writer.Write((ushort)substitute.Length);
        writer.Write((ushort)(substitute.Length + 2));
        writer.Write((ushort)name.Length);
        writer.Write(substitute);
        writer.Write((ushort)0);
        writer.Write(name);
        writer.Write((ushort)0);
        var bytes = data.ToArray();
        if (!DeviceIoControl(handle, 0x900A4, bytes, bytes.Length, IntPtr.Zero, 0, out _, IntPtr.Zero)) // FSCTL_SET_REPARSE_POINT
        {
            var error = Marshal.GetLastWin32Error();
            handle.Dispose();
            Directory.Delete(link);
            throw new Win32Exception(error);
        }
    }

    /// <summary>Where a path really is, once its links are followed; null if it leads nowhere.</summary>
    public static string? RealPath(string path)
    {
        try
        {
            using var handle = Open(path, 0, 0x02000000); // FILE_FLAG_BACKUP_SEMANTICS, to open folders
            var text = new StringBuilder(1024);
            var length = GetFinalPathNameByHandle(handle, text, text.Capacity, 0);
            if (length > text.Capacity)
            {
                text.Capacity = length;
                length = GetFinalPathNameByHandle(handle, text, text.Capacity, 0);
            }
            var real = text.ToString();
            return length == 0 ? null
                : real.StartsWith(@"\\?\UNC\", StringComparison.Ordinal) ? @"\\" + real.Substring(8)
                : real.StartsWith(@"\\?\", StringComparison.Ordinal) ? real.Substring(4) : real;
        }
        catch (Win32Exception)
        {
            return null; // a broken link
        }
    }

    private static SafeFileHandle Open(string path, uint access, uint flags)
    {
        var handle = CreateFile(path, access, 7, IntPtr.Zero, 3, flags, IntPtr.Zero); // shared with everybody; it has to exist
        return handle.IsInvalid ? throw new Win32Exception(Marshal.GetLastWin32Error()) : handle;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern SafeFileHandle CreateFile(string name, uint access, uint share, IntPtr security, uint creation, uint flags, IntPtr template);

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool DeviceIoControl(SafeFileHandle device, uint code, byte[] input, int inputSize, IntPtr output, int outputSize, out int returned, IntPtr overlapped);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern int GetFinalPathNameByHandle(SafeFileHandle file, StringBuilder path, int size, uint flags);
}
