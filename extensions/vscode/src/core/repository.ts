// Which files of a repository may be read without asking the developer about each one: to write the project
// guide, or when the model looks at the project with its tools.
import * as fs from "node:fs";
import * as path from "node:path";
import { GUIDE_FOLDER, git, mayHoldSecrets } from "./workspace";

/** Folders of installed or built things, for projects without Git to say what to ignore. */
const BUILT = new Set(["node_modules", "bin", "obj", "out", "dist", "build", "target", "packages", "venv", "__pycache__", "vendor"]);
const GENERATED = [
  /(^|\/)(node_modules|vendor|third_party)\//,
  /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|poetry\.lock|uv\.lock|pipfile\.lock|cargo\.lock|composer\.lock|gemfile\.lock|go\.sum|packages\.lock\.json)$/,
  /\.(min\.js|min\.css|map|snap|designer\.cs|g\.cs|g\.i\.cs|pb\.go|svg|csv|tsv|jsonl|log|lock)$/,
  /_pb2(_grpc)?\.py$/,
];
const MORE_SECRETS = /^(appsettings.*\.json|credentials.*|.*\.(tfvars|tfstate|keystore|jks|ppk|kdbx|publishsettings)|\.netrc|\.pypirc|\.htpasswd|id_(dsa|ecdsa).*)$/;
const PRIVATE_KEY = /-----BEGIN [A-Z ]*PRIVATE KEY-----/;

function walk(root: string, folder = "", found: string[] = []): string[] {
  for (const item of fs.readdirSync(path.join(root, folder), { withFileTypes: true })) {
    const relative = folder ? `${folder}/${item.name}` : item.name;
    if (item.isDirectory()) {
      if (!item.name.startsWith(".") && !BUILT.has(item.name.toLowerCase())) {
        walk(root, relative, found);
      }
    } else if (item.isFile()) {
      found.push(relative);
    }
  }
  return found;
}

export function hasGit(root: string): boolean {
  return fs.existsSync(path.join(root, ".git"));
}

/** The files of the repository that Git does not ignore, sorted. Without links, submodules or the project guide. */
export async function repositoryFiles(root: string, signal?: AbortSignal): Promise<Array<{ path: string; size: number }>> {
  const all = hasGit(root)
    ? (await git(root, ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], signal)).split("\0").filter(Boolean)
    : walk(root);
  const files: Array<{ path: string; size: number }> = [];
  for (const relative of [...new Set(all)].sort()) {
    const stat = relative.startsWith(`${GUIDE_FOLDER}/`) ? undefined : fs.lstatSync(path.join(root, relative), { throwIfNoEntry: false });
    if (stat?.isFile()) {
      files.push({ path: relative, size: stat.size });
    }
  }
  return files;
}

/** More careful than mayHoldSecrets: here the developer is not asked, so in doubt it is not read. */
export function isSecret(relative: string): boolean {
  const lower = relative.toLowerCase();
  return mayHoldSecrets(relative) || MORE_SECRETS.test(lower.slice(lower.lastIndexOf("/") + 1));
}

export function hasPrivateKey(content: string): boolean {
  return PRIVATE_KEY.test(content);
}

/** Lock files, minified code, data...: long, and nobody writes them. */
export function isGenerated(relative: string): boolean {
  const lower = relative.toLowerCase();
  return GENERATED.some((pattern) => pattern.test(lower));
}
