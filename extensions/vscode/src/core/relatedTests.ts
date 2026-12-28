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
export function narrowCheck(command: string, tests: string[], script = ""): string | undefined {
  const plain = command.trim();
  if (!tests.length || !tests.every((test) => PLAIN.test(test) && !test.startsWith("-")) || /[&|;<>]/.test(plain)) {
    return undefined;
  }
  const only = (extension: RegExp) => tests.every((test) => extension.test(test));
  const names = [...new Set(tests.map(nameOf))];
  if (/^dotnet test\b/.test(plain) && !/--filter|\s--\s/.test(plain) && only(/\.(cs|vb|fs)$/i)) {
    return `${plain} --filter "${names.map((name) => `FullyQualifiedName~${name}`).join("|")}"`;
  }
  if (/^((python3?|py) -m )?pytest( -{1,2}[\w=-]+)*$/.test(plain) && only(/\.py$/i)) {
    return `${plain} ${tests.join(" ")}`;
  }
  if (/^go test \.\/\.\.\.$/.test(plain) && only(/\.go$/i)) {
    return `go test ${[...new Set(tests.map((test) => `./${test.slice(0, Math.max(0, test.lastIndexOf("/")))}`))].join(" ")}`;
  }
  if (/^(npm (run )?test|yarn test|pnpm test)$/.test(plain) && /^(jest|vitest( run)?|react-scripts test)( -{1,2}[\w=-]+)*$/.test(script.trim()) && only(/\.[cm]?[jt]sx?$/i)) {
    return `${plain}${plain.startsWith("yarn") ? "" : " --"} ${tests.join(" ")}`;
  }
  if (/^mvn( -\w+)* test$/.test(plain) && only(/\.(java|kt)$/i)) {
    return `${plain} -Dtest=${names.join(",")} -DfailIfNoTests=false -Dsurefire.failIfNoSpecifiedTests=false`;
  }
  return undefined;
}
