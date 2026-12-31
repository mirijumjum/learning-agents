// The tests that have to do with some changed files, and how to run only those: the agent tries them first, and all of
// them at the end.

const TEST_NAME = /(^|[._-])(test|tests|spec|specs)([._-]|$)/i;
/** The same, joined to the name: CartTests.cs, TestCart.java. */
const JOINED = /[a-z0-9](Tests?|Specs?)$|^Tests?[A-Z]/;
const TEST_FOLDER = /(^|\/)(tests?|__tests__|specs?)\//i;
const CODE = /\.(cs|vb|fs|ts|tsx|js|jsx|mjs|cjs|py|go|java|kt)$/i;
/** They say nothing about what a test is for. */
const GENERIC = new Set(["index", "main", "utils", "util", "helpers", "types", "models", "program", "app", "constants", "common", "init", "__init__", "conftest"]);
/** With more than these, all of them take about the same. */
const MAX_TESTS = 20;
/** What may go in a command without quotes, whatever the shell. */
const PLAIN = /^[\w./-]+$/;

const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1).replace(/\.[^.]+$/, "");

export function isTestFile(path: string): boolean {
  const name = nameOf(path);
  return CODE.test(path) && (TEST_NAME.test(name) || JOINED.test(name) || (TEST_FOLDER.test(path) && !GENERIC.has(name.toLowerCase())));
}

/** What a test is of, by its name: "CartTests" and "test_cart" are of "cart". */
const subject = (path: string) => nameOf(path).replace(/(^|[._-])(tests?|specs?)(?=[._-]|$)/gi, "").replace(/(Tests?|Specs?)$|^Tests?(?=[A-Z])/, "").replace(/^[._-]+|[._-]+$/g, "").toLowerCase();

/**
 * The test files for some changes: those changed, those named after a changed file, and those that name it. Empty if some
 * changed code has none, or there are too many: then only all the tests say something.
 */
export async function relatedTests(changed: string[], files: string[], read: (path: string) => string | undefined | Promise<string | undefined>): Promise<string[]> {
  const present = new Set(files);
  const tests = files.filter(isTestFile);
  const found = new Set(changed.filter((path) => isTestFile(path) && present.has(path)));
  const texts = new Map<string, string>();
  for (const path of changed.filter((p) => CODE.test(p) && !isTestFile(p))) {
    const name = nameOf(path);
    const own = tests.filter((test) => subject(test) === name.toLowerCase());
    if (!GENERIC.has(name.toLowerCase()) && name.length > 2) {
      const word = new RegExp(`(?<![\\w])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w])`);
      for (const test of tests) {
        if (!texts.has(test)) {
          texts.set(test, (await read(test)) ?? "");
        }
        if (word.test(texts.get(test)!)) {
          own.push(test);
        }
      }
    }
    if (!own.length) {
      return [];
    }
    own.forEach((test) => found.add(test));
  }
  return found.size <= MAX_TESTS ? [...found].sort() : [];
}

/** The command of the project's check, only for some tests. Undefined if it is not known how. `script` is the "test" of package.json. */
export const narrowCheck = (command: string, tests: string[], script = "") => (tests.length ? testCommand(command, tests, "", script) : undefined);

/** The same, for the tests of some files, those with `name` in theirs, or both. */
export function testCommand(command: string, tests: string[], name: string, script = ""): string | undefined {
  const plain = command.trim();
  if ((!tests.length && !name) || !tests.every((test) => PLAIN.test(test) && !test.startsWith("-")) || (name && !/^\w[\w.]*$/.test(name)) || /[&|;<>]/.test(plain)) {
    return undefined;
  }
  const only = (extension: RegExp) => tests.every((test) => extension.test(test));
  const names = [...new Set(tests.map(nameOf))];
  const join = (...parts: string[]) => parts.filter(Boolean).join(" ");
  if (/^dotnet test\b/.test(plain) && !/--filter|\s--\s/.test(plain) && only(/\.(cs|vb|fs)$/i)) {
    const files = names.map((file) => `FullyQualifiedName~${file}`).join("|");
    const both = name && names.length > 1 ? `(${files})` : files;
    return `${plain} --filter "${[both, name && `FullyQualifiedName~${name}`].filter(Boolean).join("&")}"`;
  }
  if (/^((python3?|py) -m )?pytest( -{1,2}[\w=-]+)*$/.test(plain) && only(/\.py$/i)) {
    return name.includes(".") ? undefined : join(plain, ...tests, name && `-k ${name}`);
  }
  if (/^go test \.\/\.\.\.$/.test(plain) && only(/\.go$/i)) {
    const folders = tests.length ? [...new Set(tests.map((test) => `./${test.slice(0, Math.max(0, test.lastIndexOf("/")))}`))] : ["./..."];
    return join("go test", ...folders, name && `-run ${name}`);
  }
  if (/^(npm (run )?test|yarn test|pnpm test)$/.test(plain) && /^(jest|vitest( run)?|react-scripts test)( -{1,2}[\w=-]+)*$/.test(script.trim()) && only(/\.[cm]?[jt]sx?$/i)) {
    return join(plain, plain.startsWith("yarn") ? "" : "--", ...tests, name && `-t ${name}`);
  }
  if (/^mvn( -\w+)* test$/.test(plain) && only(/\.(java|kt)$/i)) {
    const wanted = name ? `"-Dtest=${(names.length ? names : ["*"]).map((file) => `${file}#*${name}*`).join(",")}"` : `-Dtest=${names.join(",")}`;
    return `${plain} ${wanted} -DfailIfNoTests=false -Dsurefire.failIfNoSpecifiedTests=false`;
  }
  return undefined;
}

const MAX_FAILURES = 50;
/** How each program says which tests fail: dotnet, pytest, Jest, Vitest, Go and Maven. */
const FAILURES = [
  /^\s*(?:Failed|Con error) (\S.*?) \[[^\]]*\d[^\]]*\]$/,
  /^(?:FAILED|ERROR) (\S+\.py\S*(?: - .*)?)$/,
  /^\s*● (\S.* › .+)$/,
  /^\s*FAIL\s+(\S+ > .+)$/,
  /^\s*--- FAIL: (\S+)/,
  /^\[ERROR\]\s+([\w.$]+\.\w+:\d+ .*)$/,
];

/** The tests that fail, by the output of the program that ran them. Empty if it is not known how to read it. */
export function failuresIn(output: string): string[] {
  const found = output.split(/\r?\n/).flatMap((line) => FAILURES.map((pattern) => pattern.exec(line)?.[1].trim().slice(0, 300)).filter((name) => name !== undefined).slice(0, 1));
  return [...new Set(found)].slice(0, MAX_FAILURES);
}
