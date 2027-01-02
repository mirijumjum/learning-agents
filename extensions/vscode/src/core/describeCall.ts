// How the chat names each thing the model looks at or does.
import { t } from "./i18n";
import type { ToolCall } from "./models";
import { numberArg, textArg } from "./toolbox";

/** What the model is looking at or doing, for the chat. */
export function describeCall({ name, arguments: args }: ToolCall): string {
  const file = textArg(args, "path") ?? textArg(args, "folder") ?? "";
  switch (name) {
    case "list_files":
      return file ? t("Listed the files of {0}", file) : t("Listed the project's files");
    case "search_code":
      return t("Searched for “{0}”", textArg(args, "query") ?? "");
    case "read_file": {
      const start = numberArg(args, "start_line");
      const end = numberArg(args, "end_line");
      return start || end ? t("Read {0}, lines {1}–{2}", file, start ?? 1, end ?? "…") : t("Read {0}", file);
    }
    case "find_definition":
      return t("Looked for where {0} is defined", textArg(args, "name") ?? "");
    case "find_references":
      return t("Looked for where {0} is used", textArg(args, "name") ?? "");
    case "file_outline":
      return t("Looked at what {0} has", file);
    case "find_implementations":
      return t("Looked for what implements {0}", textArg(args, "name") ?? "");
    case "find_calls":
      return args.direction === "callees" ? t("Looked for what {0} calls", textArg(args, "name") ?? "") : t("Looked for who calls {0}", textArg(args, "name") ?? "");
    case "database_schema":
      return t("Looked at the tables of the database");
    case "list_problems":
      return t("Looked at the errors and warnings");
    case "git_history":
      return file ? t("Looked at the commits of {0}", file) : t("Looked at the latest commits");
    case "git_changes": {
      const commit = textArg(args, "commit");
      return commit ? t("Looked at commit {0}", commit) : t("Looked at the uncommitted changes");
    }
    case "edit_file":
    case "write_file":
      return t("Writing {0}", file);
    case "delete_file":
      return t("Deleting {0}", file);
    case "rename_symbol":
      return t("Renaming {0} to {1}", textArg(args, "name") ?? "", textArg(args, "new_name") ?? "");
    case "run_check":
      return t("Running the project's check");
    case "run_tests":
      return t("Running some tests: {0}", [...(Array.isArray(args.files) ? args.files.map(String) : []), textArg(args, "name") ?? ""].filter(Boolean).join(", "));
    case "run_command":
      return t("Running {0}", textArg(args, "command") ?? "");
    case "prove_fix":
      return t("Trying the test of the fix, without it and with it");
    case "start_app":
      return t("Starting {0}", textArg(args, "command") ?? "");
    case "call_app":
      return t("Called {0}", `${textArg(args, "method") ?? "GET"} ${textArg(args, "url") ?? ""}`);
    case "look_at_page":
      return t("Opened {0} in a browser", textArg(args, "url") ?? "");
    case "app_output":
      return t("Looked at what the application writes");
    case "stop_app":
      return t("Stopped the application");
    case "share_work":
      return t("Sharing the work with {0} helpers", Array.isArray(args.parts) ? args.parts.length : 0);
    case "read_page":
      return t("Read the page {0}", textArg(args, "url") ?? "");
    case "ask_developer":
      return t("Asked you: {0}", textArg(args, "question") ?? "");
    case "remember":
      return t("Writing down: {0}", textArg(args, "note") ?? "");
    case "ask_helpers":
      return t("Asking its helpers");
    default:
      return name;
  }
}
