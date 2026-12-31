namespace DevFactory.Core;

/// <summary>The tools that look at the copy where the agent works, and those that need Visual Studio.</summary>
internal sealed class AgentToolbox(Controller host, string root, WorkCopy copy)
{
    private IIde Ide => host.Ide;

    /// <summary>Reading and searching happen in the copy, with what the agent changed; the commits are those of the project.</summary>
    public Toolbox Create()
    {
        var editor = new ProjectEditor(
            relative => Task.FromResult(copy.Read(relative)), () => [], (relative, content, ct) => ProjectTools.OutlineAsync(Ide, Workspace.ToFull(root, relative), content, ct));
        var box = new Toolbox(copy.Folder, editor);
        var project = new Toolbox(root, editor);
        var mine = box.Tools["git_changes"];
        box.Tools.Remove("git_history");
        if (project.Tools.TryGetValue("git_history", out var commits))
        {
            box.Tools["git_history"] = commits;
            box.Tools["git_changes"] = (args, limit, ct) => (args.Text("commit") is null ? mine : project.Tools["git_changes"])(args, limit, ct);
        }
        return box;
    }

    /// <summary>What Visual Studio knows about the code, with what the agent changed in its copy.</summary>
    public void AddIdeTools(Toolbox box, AgentTools tools)
    {
        var project = ProjectTools.Create(Ide, host.Previews, root, AgentJob.DefaultToolChars, [], _ => { }, host.Settings.DatabaseSchemaCommand);
        Tool AsItWas(string name) => async (args, limit, ct) =>
            $"(In the project as it was before your changes)\n{(await project.RunAsync(new ToolCall("", name, args), limit - 60, ct)).Text}";
        box.Tools["find_definition"] = AsItWas("find_definition");
        box.Tools["find_references"] = AsItWas("find_references");
        box.Tools["find_implementations"] = AsItWas("find_implementations");
        box.Tools["find_calls"] = AsItWas("find_calls");
        if (host.Settings.DatabaseSchemaCommand.Length > 0)
        {
            box.Tools["database_schema"] = (args, limit, ct) => project.RunAsync(new ToolCall("", "database_schema", args), limit, ct);
        }
        box.Tools["list_problems"] = async (args, _, ct) => await ProblemsAsync(args.Text("path") is { } path ? await box.ResolveAsync(path) : null, ct);
        box.Tools["rename_symbol"] = async (args, _, ct) => await RenameAsync(
            tools, await box.ResolveAsync(args.Required("path")), args.Required("name"), args.Required("new_name"), args.Number("line") ?? 1, ct);
    }

    /// <summary>What the agent has changed, as Visual Studio would see it in the project.</summary>
    private async Task<List<WantedFile>> ChangedAsync() =>
        (await copy.ChangesAsync()).Changes.Select(c => new WantedFile(Workspace.ToFull(root, c.Path), c.After)).ToList();

    /// <summary>The problems that Visual Studio sees in a file of the copy, or in all those that changed.</summary>
    private async Task<string> ProblemsAsync(string? file, CancellationToken ct)
    {
        var only = file is null ? null : Workspace.ToFull(root, file);
        var changed = await ChangedAsync();
        if (only is not null && !changed.Any(c => Workspace.SamePath(c.Path, only)))
        {
            changed.Add(new WantedFile(only, copy.Read(Workspace.ToRelative(root, only))));
        }
        var problems = (await Ide.ProblemsWithAsync(changed, ct))?.Where(p => Workspace.IsInside(root, p.Path) && (only is null || Workspace.SamePath(p.Path, only)))
            .Select(p => p with { Path = Workspace.ToRelative(root, p.Path) }).OrderByDescending(p => p.IsError).ToList();
        return problems is { Count: > 0 }
            ? ContextText.Problems(problems)
            : $"The IDE {(problems is null ? "does not check" : "shows no problems in")} those files. Not every language is checked in the copy: run_check is what counts.";
    }

    /// <summary>Renames in the whole copy: every file it touches is asked for as a change.</summary>
    private async Task<string> RenameAsync(AgentTools tools, string file, string name, string next, int line, CancellationToken ct)
    {
        var near = ProjectTools.NearestLine(copy.Read(file) ?? "", name, line) ?? throw new ToolException($"{name} is not in {file}:{line}.");
        if (await Ide.RenameAsync(await ChangedAsync(), Workspace.ToFull(root, file), near, name, next, ct) is not { Count: > 0 } touched)
        {
            throw new ToolException($"The IDE cannot rename {name} in this language: use search_code and edit_file.");
        }
        if (touched.Any(f => !Workspace.IsInside(root, f.Path)))
        {
            throw new ToolException($"{name} is also used outside the project: it cannot be renamed.");
        }
        var written = new List<string>();
        foreach (var (full, content) in touched)
        {
            var relative = Workspace.ToRelative(root, full);
            await tools.ChangeAsync(relative, copy.Read(relative), content);
            written.Add(relative);
        }
        var left = (await Git.RunAsync(copy.Folder, ct, 1, "grep", "--untracked", "-lwF", "-e", name)).Trim();
        return $"Renamed in: {string.Join(", ", written)}." + (left.Length == 0 ? ""
            : $"\n{name} is still written in these files. See whether they mean the same thing, and change them too if so:\n{string.Join("\n", left.Split('\n').Take(30))}");
    }
}
