namespace Patogramer.Core.Tests;

public class OldFoldersTests
{
    [Fact]
    public void What_was_saved_when_it_was_called_DevFactory_is_kept()
    {
        using var folder = new TempFolder();
        folder.Write("DevFactory/settings.json", """{"ServerUrl":"https://old.lan"}""");

        Files.AdoptOldFolders(folder.Path);

        Assert.Equal("https://old.lan", ClientSettings.Load(folder.Full("Patogramer/settings.json")).ServerUrl);
        Assert.False(Directory.Exists(folder.Full("DevFactory")));
    }

    [Fact]
    public void What_is_already_saved_with_the_new_name_wins()
    {
        using var folder = new TempFolder();
        folder.Write("DevFactory/settings.json", "old");
        folder.Write("Patogramer/settings.json", "new");

        Files.AdoptOldFolders(folder.Path);

        Assert.Equal("new", File.ReadAllText(folder.Full("Patogramer/settings.json")));
        Assert.Equal("old", File.ReadAllText(folder.Full("DevFactory/settings.json")));
    }
}
