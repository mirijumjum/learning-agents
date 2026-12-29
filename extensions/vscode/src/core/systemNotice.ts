// A notice of the system, for when the developer is in another window. VS Code cannot give one, so the system's own command does.
import { execFile } from "node:child_process";

interface NoticeCommand {
  file: string;
  args: string[];
  env?: Record<string, string>;
}

/** Shows it as Windows PowerShell, that every Windows has registered. The texts come apart, so nothing in them is run. */
const WINDOWS = [
  "$m = [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]",
  "$x = $m::GetTemplateContent('ToastText02')",
  "$n = $x.GetElementsByTagName('text')",
  "[void]$n.Item(0).AppendChild($x.CreateTextNode($env:PATOGRAMER_TITLE))",
  "[void]$n.Item(1).AppendChild($x.CreateTextNode($env:PATOGRAMER_TEXT))",
  "$t = [Windows.UI.Notifications.ToastNotification, Windows.UI.Notifications, ContentType = WindowsRuntime]::new($x)",
  "$m::CreateToastNotifier('{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe').Show($t)",
].join("; ");

/** What shows a notice in each system. The texts go apart from the commands. */
export function noticeCommand(platform: NodeJS.Platform, title: string, text: string): NoticeCommand | undefined {
  switch (platform) {
    case "win32":
      return { file: "powershell.exe", args: ["-NoProfile", "-NonInteractive", "-Command", WINDOWS], env: { PATOGRAMER_TITLE: title, PATOGRAMER_TEXT: text } };
    case "darwin":
      return { file: "osascript", args: ["-e", "on run argv", "-e", "display notification (item 2 of argv) with title (item 1 of argv)", "-e", "end run", "--", title, text] };
    case "linux":
      return { file: "notify-send", args: ["--app-name=Patogramer", "--", title, text] };
    default:
      return undefined;
  }
}

/** It never fails: at worst there is no notice, and the one inside VS Code is still there. */
export function systemNotice(title: string, text: string): Promise<boolean> {
  const command = noticeCommand(process.platform, title, text);
  return new Promise((resolve) => {
    if (!command) {
      resolve(false);
      return;
    }
    execFile(command.file, command.args, { windowsHide: true, timeout: 15_000, env: { ...process.env, ...command.env } }, (error) => resolve(!error));
  });
}
