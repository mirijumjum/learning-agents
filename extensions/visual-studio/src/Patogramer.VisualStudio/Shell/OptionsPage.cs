using System.ComponentModel;
using System.ComponentModel.Design;
using System.Drawing.Design;
using System.Runtime.InteropServices;
using Patogramer.Core;
using Microsoft.VisualStudio.Shell;

namespace Patogramer.VisualStudio;

/// <summary>Tools > Options > Patogramer: the same settings as in VS Code, kept in one file per Windows user.</summary>
[Guid("e1f6d6c2-7b7c-4c36-8f7e-9a40b1d53f18")]
public sealed class OptionsPage : DialogPage
{
    private static ClientSettings Settings => PatogramerPackage.Current?.Settings ?? fallback;

    private static readonly ClientSettings fallback = ClientSettings.Load();

    [TSection("Server"), TName("Server address"), TText("Patolink server address, for example https://patolink.lan. http:// is only accepted for this same machine.")]
    public string ServerUrl { get; set; } = "";

    [TSection("Server"), TName("Demo mode"), TText("Works without a server or a model. The chat always gives the same answer and proposals add a comment to the open file. To try the extension.")]
    public bool DemoMode { get; set; }

    [TSection("Server"), TName("Remember the sign-in"), TText("Remember the sign-in with your company account across restarts (kept encrypted for your Windows user).")]
    public bool RememberSignIn { get; set; }

    [TSection("Server"), TName("Model"), TText("Which model answers, when the server has two. strong: the powerful one, for difficult work; it takes longer. fast: for simple questions and changes.")]
    [TypeConverter(typeof(ModelConverter))]
    public string Model { get; set; } = "";

    [TSection("Changes"), TName("Proposed changes"), TText("What to do with the changes the chat proposes (those of the agent follow its permissions). review: show them inside the file and keep or discard each one. auto: accept everything at once (Ctrl+Z undoes it).")]
    [TypeConverter(typeof(ModeConverter))]
    public string ProposalMode { get; set; } = "";

    [TSection("Changes"), TName("Save after applying"), TText("Save files when a proposal is applied. Otherwise they stay modified and unsaved, and Ctrl+Z undoes the change.")]
    public bool SaveAfterApply { get; set; }

    [TSection("Context"), TName("Send the Error List"), TText("Send the errors and warnings of the Error List in the files of the context with every message.")]
    public bool SendProblems { get; set; }

    [TSection("Context"), TName("Include related files"), TText("Also send the files the code around the cursor uses, up to 4.")]
    public bool IncludeRelatedFiles { get; set; }

    [TSection("Context"), TName("Hide passwords and keys"), TText("Passwords and keys that are written in the code are replaced before the code is sent, and put back in the changes. It finds what looks like one: a help, not a guarantee.")]
    public bool HideSecrets { get; set; }

    [TSection("Context"), TName("Send the project guide"), TText("Send with each message what Patogramer knows about the whole project, once it has read the repository (its .patogramer folder).")]
    public bool IncludeProjectGuide { get; set; }

    [TSection("Context"), TName("Let the model explore the project"), TText("The model may search and read the project's files by itself. Files that may hold secrets are never read.")]
    public bool ExploreProject { get; set; }

    [TSection("Agent"), TName("Agent: permissions"), TText("ask: you say yes or no to each change, command and external tool. auto: it works on its own in a separate copy of the project, refuses commands that look risky and writes the result into your files if the check passes. Commands run with your user: use it only with projects you trust.")]
    [TypeConverter(typeof(AutonomyConverter))]
    public string AgentPermissions { get; set; } = "";

    [TSection("Agent, advanced (its level chooses most of these)"), TName("Agent: show the plan first"), TText("When it asks for permission, the agent shows its plan and waits for your yes before changing anything. You can change the steps.")]
    public bool AgentPlan { get; set; }

    [TSection("Agent, advanced (its level chooses most of these)"), TName("Agent: review its own changes"), TText("Before it finishes, the agent reviews its own changes and fixes what it finds. It uses more tokens.")]
    public bool AgentReview { get; set; }

    [TSection("Agent, advanced (its level chooses most of these)"), TName("Agent: test first"), TText("To fix a bug, the agent first writes a test that fails because of it, and Patogramer checks that it fails without the fix and passes with it. It takes longer.")]
    public bool AgentTestFirst { get; set; }

    [TSection("Agent, advanced (its level chooses most of these)"), TName("Agent: related tests first"), TText("While it works, the agent runs only the tests of what it has changed, and all of them when it finishes. It works with dotnet, pytest, Jest, Vitest, Go and Maven.")]
    public bool AgentRelatedTests { get; set; }

    [TSection("Agent"), TName("Agent: container"), TText("To run the commands of the agent inside a container, the image to use, such as mcr.microsoft.com/dotnet/sdk:8.0 or node:22. It needs Docker, with Linux containers. They only see the agent's copy of the project. Empty: they run on this computer, with your user.")]
    public string AgentContainer { get; set; } = "";

    [TSection("Agent"), TName("Agent: network in the container"), TText("Whether the commands of the agent have network inside its container. They need it to install dependencies, and so the agent can call the applications it starts.")]
    public bool AgentContainerNetwork { get; set; }

    [TSection("Agent, advanced (its level chooses most of these)"), TName("Agent: helpers that write"), TText("In large changes, the agent may give parts to helpers that write at the same time, each in its own copy. It uses more tokens.")]
    public bool AgentHelpers { get; set; }

    [TSection("Agent, advanced (its level chooses most of these)"), TName("Agent: each model its part"), TText("If the server has two models, the powerful one plans and reviews, the fast one searches and does what is simple, and the one you choose does the rest. If you turn it off, the one you choose does everything.")]
    public bool AgentMixModels { get; set; }

    [TSection("Agent, advanced (its level chooses most of these)"), TName("Agent: model"), TText("Which model works for the agent, when the server has two. The chat has its own.")]
    [TypeConverter(typeof(ModelConverter))]
    public string AgentModel { get; set; } = "";

    [TSection("Agent"), TName("Agent: tasks at once"), TText("How many tasks of the agent run at the same time (1 to 4). The others wait in a queue.")]
    public int AgentsAtOnce { get; set; }

    [TSection("Agent, advanced (its level chooses most of these)"), TName("Agent: most steps"), TText("The most steps the agent may take in one task.")]
    public int AgentMaxRounds { get; set; }

    [TSection("Agent, advanced (its level chooses most of these)"), TName("Agent: most tokens"), TText("The most tokens the agent may use in one task. It is stopped after the step that goes over it.")]
    public int AgentMaxTokens { get; set; }

    [TSection("Agent"), TName("Agent: MCP servers"), TText("MCP servers whose tools the agent may use, by name, as JSON: {\"issues\": {\"command\": \"npx\", \"args\": [\"-y\", \"some-server\"], \"env\": {\"TOKEN\": \"${env:MY_TOKEN}\"}}, \"docs\": {\"url\": \"https://...\"}}. Write secrets as ${env:NAME}, not here.")]
    [Editor(typeof(MultilineStringEditor), typeof(UITypeEditor))]
    public string McpServers { get; set; } = "";

    [TSection("Editor"), TName("Buttons above the functions"), TText("Explain, Tests, Fix and more, above the functions of C# and Visual Basic. cursor: only at the one with the caret. all: at every one. off: no buttons.")]
    [TypeConverter(typeof(FunctionButtonsConverter))]
    public string FunctionButtons { get; set; } = "";

    [TSection("Editor"), TName("Suggest code while typing"), TText("Suggests code in grey while you type (Tab accepts it). It asks the model very often: it needs a fast model and uses many more tokens.")]
    public bool Completions { get; set; }

    [TSection("Editor"), TName("Suggestions: look at other files"), TText("To suggest code, it also sends pieces of the files yours uses or that are open, and your latest edits. Never files that may hold secrets.")]
    public bool CompletionsContext { get; set; }

    [TSection("Editor"), TName("Suggestions: not in"), TText("Extensions without suggestions while typing, separated by spaces: .md .txt")]
    public string CompletionsOffFor { get; set; } = "";

    [TSection("Editor"), TName("Suggest the next edit"), TText("When you change something, it shows where else in the file it should change: Tab goes there and then accepts it. It needs the suggestions while typing to be on.")]
    public bool NextEdits { get; set; }

    [TSection("Changes"), TName("Delicate files first"), TText("In a proposal, the delicate files go first (security, money, data, commands) and the trivial ones last, with a label that says why.")]
    public bool RiskFirst { get; set; }

    [TSection("Changes"), TName("Learn from your corrections"), TText("If you always correct the same thing in what it proposes, it offers to write it in the notes of the project. It is found on this computer, with no model.")]
    public bool LearnCorrections { get; set; }

    [TSection("Check"), TName("Check command"), TText("Command that checks the project after a change (for example dotnet test or npm test). Empty: found from the repository.")]
    public string CheckCommand { get; set; } = "";

    [TSection("Check"), TName("Database schema command"), TText("Command that writes the tables of the project's database, so the model can look at them (for example sqlite3 app.db .schema or pg_dump --schema-only mydb). It runs in the folder of the open project, with your user. Empty: the model cannot see them. Do not write passwords here.")]
    public string DatabaseSchemaCommand { get; set; } = "";

    [TSection("Check"), TName("Check after applying"), TText("Run the check by itself once every change of a round is decided and something was accepted.")]
    public bool CheckAfterApply { get; set; }

    [TSection("Check"), TName("When the build fails"), TText("panel: buttons in the panel to explain it or fix it. notice: also a notice, if the panel is not on screen. off: nothing.")]
    [TypeConverter(typeof(FailureHelpConverter))]
    public string FailureHelp { get; set; } = "";

    [TSection("Panel"), TName("Notices of the system"), TText("Give a notice of Windows when the agent finishes or needs you and you are in another window.")]
    public bool SystemNotices { get; set; }

    [TSection("Panel"), TName("First steps"), TText("Show the first steps to who has just installed Patogramer.")]
    public bool FirstSteps { get; set; }

    [TSection("Panel"), TName("Language"), TText("Language of the Patogramer panel, menus and messages: en, es, or auto (Visual Studio's language).")]
    [TypeConverter(typeof(LanguageConverter))]
    public string Language { get; set; } = "";

    public override void LoadSettingsFromStorage()
    {
        var from = Settings;
        (ServerUrl, DemoMode, RememberSignIn) = (from.ServerUrl, from.DemoMode, from.RememberSignIn);
        (ProposalMode, SaveAfterApply, SendProblems, IncludeRelatedFiles) = (from.ProposalMode, from.SaveAfterApply, from.SendProblems, from.IncludeRelatedFiles);
        (CheckCommand, DatabaseSchemaCommand, CheckAfterApply, Language) = (from.CheckCommand, from.DatabaseSchemaCommand, from.CheckAfterApply, from.Language);
        (IncludeProjectGuide, ExploreProject, McpServers) = (from.IncludeProjectGuide, from.ExploreProject, from.McpServers);
        (AgentPermissions, AgentPlan, AgentMaxRounds, AgentMaxTokens) = (from.AgentPermissions, from.AgentPlan, from.AgentMaxRounds, from.AgentMaxTokens);
        (FirstSteps, FunctionButtons, FailureHelp, SystemNotices) = (from.FirstSteps, from.FunctionButtons, from.FailureHelp, from.SystemNotices);
        (AgentTestFirst, AgentHelpers, AgentMixModels, AgentModel) = (from.AgentTestFirst, from.AgentHelpers, from.AgentMixModels, from.AgentModel);
        (AgentContainer, AgentContainerNetwork) = (from.AgentContainer, from.AgentContainerNetwork);
        (AgentReview, AgentsAtOnce, Completions, Model) = (from.AgentReview, from.AgentsAtOnce, from.Completions, from.Model);
        (CompletionsContext, CompletionsOffFor, NextEdits) = (from.CompletionsContext, from.CompletionsOffFor, from.NextEdits);
        (RiskFirst, LearnCorrections, AgentRelatedTests, HideSecrets) = (from.RiskFirst, from.LearnCorrections, from.AgentRelatedTests, from.HideSecrets);
    }

    public override void SaveSettingsToStorage()
    {
        var to = Settings;
        (to.ServerUrl, to.DemoMode, to.RememberSignIn) = (ServerUrl, DemoMode, RememberSignIn);
        (to.ProposalMode, to.SaveAfterApply, to.SendProblems, to.IncludeRelatedFiles) = (ProposalMode, SaveAfterApply, SendProblems, IncludeRelatedFiles);
        (to.CheckCommand, to.DatabaseSchemaCommand, to.CheckAfterApply, to.Language) = (CheckCommand, DatabaseSchemaCommand, CheckAfterApply, Language);
        (to.IncludeProjectGuide, to.ExploreProject, to.McpServers) = (IncludeProjectGuide, ExploreProject, McpServers);
        (to.AgentPermissions, to.AgentPlan, to.AgentMaxRounds, to.AgentMaxTokens) = (AgentPermissions, AgentPlan, AgentMaxRounds, AgentMaxTokens);
        (to.FirstSteps, to.FunctionButtons, to.FailureHelp, to.SystemNotices) = (FirstSteps, FunctionButtons, FailureHelp, SystemNotices);
        (to.AgentTestFirst, to.AgentHelpers, to.AgentMixModels, to.AgentModel) = (AgentTestFirst, AgentHelpers, AgentMixModels, AgentModel);
        (to.AgentContainer, to.AgentContainerNetwork) = (AgentContainer, AgentContainerNetwork);
        (to.AgentReview, to.AgentsAtOnce, to.Completions, to.Model) = (AgentReview, AgentsAtOnce, Completions, Model);
        (to.CompletionsContext, to.CompletionsOffFor, to.NextEdits) = (CompletionsContext, CompletionsOffFor, NextEdits);
        (to.RiskFirst, to.LearnCorrections, to.AgentRelatedTests, to.HideSecrets) = (RiskFirst, LearnCorrections, AgentRelatedTests, HideSecrets);
        to.Save();
    }

    protected override void OnActivate(CancelEventArgs e)
    {
        LoadSettingsFromStorage(); // the panel may have changed them
        base.OnActivate(e);
    }

    // Texts in the panel's language.
    private sealed class TNameAttribute(string text) : DisplayNameAttribute(text)
    {
        public override string DisplayName => T(DisplayNameValue);
    }

    private sealed class TTextAttribute(string text) : DescriptionAttribute(text)
    {
        public override string Description => T(DescriptionValue);
    }

    private sealed class TSectionAttribute(string text) : CategoryAttribute(text)
    {
        protected override string GetLocalizedString(string value) => T(value);
    }

    private class Choices(params string[] values) : StringConverter
    {
        public override bool GetStandardValuesSupported(ITypeDescriptorContext context) => true;

        public override bool GetStandardValuesExclusive(ITypeDescriptorContext context) => true;

        public override StandardValuesCollection GetStandardValues(ITypeDescriptorContext context) => new(values);
    }

    private sealed class ModeConverter() : Choices("review", "auto");

    private sealed class AutonomyConverter() : Choices("ask", "auto");

    private sealed class ModelConverter() : Choices("strong", "fast");

    private sealed class FunctionButtonsConverter() : Choices("cursor", "all", "off");

    private sealed class FailureHelpConverter() : Choices("panel", "notice", "off");

    private sealed class LanguageConverter() : Choices("auto", "en", "es");
}
