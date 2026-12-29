// The commands of the agent inside a container, if the developer chose an image: they only see its copy of the project,
// and they have no network unless it was allowed. Without a container they run with the developer's user, and can do what they can.
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { type Program, type StartProgram, run } from "./check";
import { t } from "./i18n";

export interface Container {
  image: string;
  network: boolean;
}

export interface Inside {
  /** Of this container, to stop it. */
  name: string;
  /** The copy of the project, in this computer. */
  folder: string;
  command: string;
  windows: boolean;
  /** The port of an application, to call it from outside. */
  port?: number;
  env?: Record<string, string>;
  /** Folders of dependencies that the copy links to. They can only be read. */
  linked?: string[];
  /** "1000:1000": what it writes belongs to the developer. Not in Windows, where it does by itself. */
  user?: string;
}

/** Where the copy is inside. Out of Windows it is where it is outside, so its links go on working. */
export const placeOf = (folder: string, windows: boolean) => (windows ? "/work" : folder);

/** What to say to Docker. */
export function containerArguments({ image, network }: Container, { name, folder, command, windows, port, env = {}, linked = [], user }: Inside): string[] {
  const place = placeOf(folder, windows);
  return [
    "run", "--rm", "--init", "--name", name,
    "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--pids-limit", "2048",
    ...(network ? [] : ["--network", "none"]),
    ...(network && port !== undefined ? ["-p", `127.0.0.1:${port}:${port}`] : []),
    ...(user ? ["--user", user] : []),
    "-v", `${folder}:${place}`,
    ...linked.flatMap((source) => ["-v", `${source}:${source}:ro`]),
    "-w", place,
    ...Object.entries({ HOME: "/tmp", NO_COLOR: "1", FORCE_COLOR: "0", ...env }).flatMap(([key, value]) => ["-e", `${key}=${value}`]),
    image, "sh", "-c", command,
  ];
}

/** Runs a command in a container of its own. Stopping it removes the container, with all that runs in it. */
export function startInContainer(container: Container, linked: string[]): StartProgram {
  return (command, cwd, env, port) => {
    const windows = process.platform === "win32";
    const name = `patogramer-${randomBytes(6).toString("hex")}`;
    const program = run("docker", containerArguments(container, {
      name, folder: cwd, command, windows, port, linked,
      env: Object.fromEntries(["CI", ...(windows ? [] : ["PYTHONPATH"])].flatMap((key) => (env[key] ? [[key, env[key]!]] : []))),
      user: process.getuid ? `${process.getuid()}:${process.getgid!()}` : undefined,
    }), cwd, env);
    const remove = () => new Promise<void>((resolve) => execFile("docker", ["rm", "--force", name], { windowsHide: true }, () => resolve()));
    return {
      ...program,
      stop: () => void remove().then(() => {
        program.stop();
        return program.ended.catch(() => undefined);
      }).then(remove), // again: it may have been about to start
    } satisfies Program;
  };
}

/** Fails if the agent cannot work in the container: it must not go on without it. */
export async function checkContainer({ image }: Container, signal?: AbortSignal): Promise<void> {
  if (!/^[a-z0-9][\w./:@-]*$/i.test(image)) {
    throw new Error(t("\"{0}\" is not the name of a container image: look at the setting devfactory.agentContainer.", image));
  }
  await new Promise<void>((resolve, reject) => {
    execFile("docker", ["version", "--format", "{{.Server.Os}}"], { windowsHide: true, timeout: 20_000, signal }, (error, output) =>
      (error || output.trim() !== "linux" ? reject(new Error(t("The agent has to work in a container, but Docker does not answer or does not run Linux containers. Start it, or empty the setting devfactory.agentContainer."))) : resolve()));
  });
}

/** What the model has to know about where its commands run. */
export function containerText({ image, network }: Container, folder: string, windows: boolean, linked: boolean): string {
  return [
    `Commands run in Linux, with sh, in a new container of the image ${image} each time: only what is written in the project (${placeOf(folder, windows)}) stays from one to the next.`,
    network ? "They have network. An application has to listen on 0.0.0.0, not only on localhost, so it can be called."
      : "They have no network: nothing can be downloaded, and call_app does not work. To try an application, start it and call it in the same command.",
    linked ? "Installed dependencies are shared with the project, and cannot be changed." : "The dependencies installed in the project are not there: use those of the image, or install them in the project's folder if you need them.",
  ].join("\n");
}
