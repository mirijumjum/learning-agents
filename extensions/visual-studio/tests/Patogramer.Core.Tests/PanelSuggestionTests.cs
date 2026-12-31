namespace Patogramer.Core.Tests;

/// <summary>Code suggested while typing, and the next edit.</summary>
public sealed class PanelSuggestionTests : PanelTests
{
    [Fact]
    public async Task Suggests_code_only_if_it_is_on_and_remembers_the_answers()
    {
        server.Features = ["ask_stream", "complete"];
        await Send(new { type = "connect" });
        Panel.Completions.Pause = TimeSpan.Zero;
        Task<string> At(string text) => Panel.Completions.SuggestAsync(calc, text, text.Length, false, default);
        Assert.Equal("", await At("int a"));
        await Send(new { type = "setting", name = "completions", value = true });
        Assert.True(State()["completions"]!.Value<bool>("on"));
        Assert.Equal(" = 1;", await At("int a"));
        Assert.Equal("1;", await At("int a = ")); // typing what was suggested asks nothing
        Assert.Single(server.Completed);
        Assert.Equal("src/Calc.cs", server.Completed[0].Path);
        Assert.Equal("", await Panel.Completions.SuggestAsync(calc, "int abc = 2;", 5, false, default)); // inside a word
        Assert.Equal("", await Panel.Completions.SuggestAsync(temp.Full(".env"), "KEY=", 4, false, default));
        server.CompletionFails = true;
        Assert.Equal("", await At("other"));
        server.CompletionFails = false;
        Assert.Equal("", await At("another")); // it rests after an error
        Assert.Equal(2, server.Completed.Count);
    }

    [Fact]
    public async Task Tells_the_model_about_the_project_and_suggests_the_next_edit()
    {
        server.Features = ["ask_stream", "complete", "next_edit"];
        settings.Completions = true;
        await Send(new { type = "connect" });
        Panel.Completions.Pause = TimeSpan.Zero;
        ide.OpenFile(temp.Write("src/Shop.cs", "class Shop { Calc calc; int Total(int amount) => calc.Add(amount, 1); }\n"));
        ide.OpenFile(calc, 2);
        Panel.Notify();
        Assert.Null(await Panel.NextEdits.AskAsync(calc, Calc, 2, default)); // nothing was changed

        var changed = Calc.Replace("int Add(", "int Sum(");
        ide.Type(calc, changed);
        var place = await Panel.NextEdits.AskAsync(calc, changed, 2, default);
        Assert.Equal((3, "    int Older() => 0;"), (place!.Line, place.New.Single()));
        Assert.Equal([new RecentEdit("src/Calc.cs", "    int Add(int a, int b) => a - b;", "    int Sum(int a, int b) => a - b;")], server.NextAsked.Single().Edits);
        Assert.Null(await Panel.NextEdits.AskAsync(calc, changed, 2, default)); // the same question
        Panel.NextEdits.Dismiss(place);
        ide.Type(calc, changed + "\n");
        Assert.Null(await Panel.NextEdits.AskAsync(calc, changed + "\n", 2, default)); // they said no
        Assert.Equal(2, server.NextAsked.Count);

        const string Writing = "class Calc { Shop shop; int All() => shop.Total(";
        Assert.Equal(" = 1;", await Panel.Completions.SuggestAsync(calc, Writing, Writing.Length, false, default));
        Panel.Completions.Accepted();
        Assert.Equal("src/Shop.cs", server.Completed.Single().Context!.Single().Path);
        Assert.NotEmpty(server.Completed.Single().Edits!);
        var week = State()["typing"]!["week"]!;
        Assert.Equal((1, 1, 1, 11), (week.Value<int>("shown"), week.Value<int>("accepted"), week.Value<int>("nextShown"), week.Value<int>("tokens")));

        await Send(new { type = "setting", name = "completionsContext", value = false });
        await Panel.Completions.SuggestAsync(calc, Writing + "1, ", Writing.Length + 3, false, default);
        Assert.Null(server.Completed.Last().Context);
    }

    [Fact]
    public async Task Suggestions_are_paused_or_off_in_a_language_from_their_page()
    {
        server.Features = ["ask_stream", "complete", "next_edit"];
        await Send(new { type = "connect" });
        await Send(new { type = "setting", name = "completions", value = true });
        await Send(new { type = "page", page = "suggestions" });
        Assert.Equal("suggestions", State()["page"]!.Value<string>("id"));
        bool Asks() => Panel.Typing.ClientFor(calc, "complete") is not null;
        Assert.True(Asks());
        await Send(new { type = "pauseSuggestions", value = true });
        Assert.False(Asks());
        Assert.NotNull(State()["typing"]!.Value<long?>("pausedUntil"));
        await Send(new { type = "pauseSuggestions", value = false });
        Assert.Equal(".cs", State()["typing"]!.Value<string>("language"));
        await Send(new { type = "suggestIn", language = ".cs", value = false });
        Assert.False(Asks());
        Assert.NotNull(Panel.Typing.ClientFor(calc, "complete", asked: true));
        await Send(new { type = "suggestIn", language = ".cs", value = true });
        Assert.True(Asks());
        await Send(new { type = "setting", name = "nextEdits", value = false });
        Assert.False(Panel.NextEdits.Ready(calc));
    }
}
