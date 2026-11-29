import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { readFileSync, realpathSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import { promisify } from "node:util";

const baseSha = "1".repeat(40);
const headSha = "2".repeat(40);
const wrongBaseSha = "3".repeat(40);
const appDiff = readFileSync(
  new URL("./fixtures/pr-review-capture.diff", import.meta.url),
  "utf8",
).replaceAll("\r\n", "\n");

function gitResult(args, cwd) {
  let root = process.env.DEVCANON_TEST_GIT_ROOT;
  if (!root) throw new Error("Git fixture root must be supplied");
  root = realpathSync(root);
  const worktree = process.env.DEVCANON_TEST_GIT_WORKTREE;
  const branch = process.env.DEVCANON_TEST_GIT_BRANCH ?? "topic";
  const reviewHead = process.env.DEVCANON_TEST_GIT_HEAD ?? headSha;
  const baseTip = process.env.DEVCANON_TEST_GIT_BASE_TIP ?? baseSha;
  const changedFile = process.env.DEVCANON_TEST_GIT_CHANGED_FILE ?? "src/app.ts";
  const previousHead = process.env.DEVCANON_TEST_GIT_PREVIOUS_HEAD;
  const nameOnlyByRange = process.env.DEVCANON_TEST_GIT_NAME_ONLY_BY_RANGE;
  const gitDir = path.join(root, ".git");
  const [command, ...operands] = args.filter(
    (arg) => !["--no-replace-objects", "--no-optional-locks", "--literal-pathspecs"].includes(arg),
  );
  if (command === "-C") return gitResult(operands.slice(1), operands[0]);
  if (command === "-c") return gitResult(operands.slice(1), cwd);
  const directory = realpathSync(cwd);
  const checkout = [root, worktree].find((folder) => folder === directory);
  if (!checkout) return { code: 128, stderr: "fatal: not a git repository\n" };
  const primary = worktree && checkout === root;
  const current = primary ? baseTip : reviewHead;
  const currentBranch = primary ? "main" : branch;
  const ref = (name) =>
    ({ HEAD: current, "HEAD^": baseSha, main: baseTip, topic: reviewHead })[
      name.replace(/\^\{(?:commit|object)\}$/, "")
    ] ?? name.replace(/\^\{(?:commit|object)\}$/, "");
  const known = (name) =>
    [baseSha, reviewHead, baseTip, wrongBaseSha, previousHead].includes(ref(name));
  const out = (stdout) => ({ code: 0, stdout });
  const line = (stdout) => out(stdout + "\n");
  const fail = (code = 128) => ({ code, stderr: "Git fixture refused the operation\n" });
  const key = operands.filter((arg) => arg !== "--path-format=absolute").join(" ");
  switch (command) {
    case "rev-parse":
      if (key === "--show-toplevel") return line(checkout);
      if (key === "--git-common-dir") return line(gitDir);
      if (key === "--git-dir") return line(primary || !worktree ? gitDir : path.join(gitDir, "worktrees", path.basename(worktree)));
      if (key === "--abbrev-ref HEAD") return line(currentBranch);
      if (operands[0] === "--git-path" && operands.length === 2) return line(path.join(gitDir, operands[1]));
      if (known(key)) return line(ref(key));
      return fail();
    case "symbolic-ref":
      if (key === "-q HEAD") return line("refs/heads/" + currentBranch);
      break;
    case "config":
      if (["--local --includes --get-regexp ^diff\\.", "--worktree --includes --get-regexp ^diff\\."].includes(key)) return fail(1);
      break;
    case "cat-file":
      if (operands[0] === "-e") return known(operands[1]) ? out("") : fail();
      if (operands[0] === "-t") return known(operands[1]) ? line("commit") : fail();
      break;
    case "merge-base":
      if (operands[0] === "--all" && known(operands[1]) && known(operands[2])) {
        const left = ref(operands[1]);
        const right = ref(operands[2]);
        return line(left === right ? left : baseSha);
      }
      if (operands[0] === "--is-ancestor" && known(operands[1]) && known(operands[2])) {
        const ancestor = ref(operands[1]);
        const descendant = ref(operands[2]);
        const isAncestor =
          ancestor === baseSha ||
          ancestor === descendant ||
          (ancestor === previousHead && descendant === reviewHead);
        return isAncestor ? out("") : fail(1);
      }
      break;
    case "diff": {
      if (key === "--no-ext-diff --no-textconv --binary HEAD --") return out("");
      const range = operands.find((arg) => arg.includes(".."));
      if (!range || !range.split(/\.{2,3}/).every(known)) return fail();
      if (nameOnlyByRange && (key === `--quiet ${range}` || key === `-z --name-only ${range}`)) {
        const [left, separator, right] = range.split(/(\.{2,3})/);
        const canonicalRange = `${ref(left)}${separator}${ref(right)}`;
        const files = JSON.parse(nameOnlyByRange)[canonicalRange];
        if (!files) return fail();
        if (key === `--quiet ${range}`) return files.length ? fail(1) : out("");
        return out(files.map((file) => `${file}\0`).join(""));
      }
      if (operands.includes("--quiet")) return fail(1);
      if (operands.includes("--name-only")) return out(`${changedFile}\0`);
      if (operands.includes("--name-status")) return out(`A\0${changedFile}\0`);
      if (operands.includes("--numstat")) return out(`1\t0\t${changedFile}\0`);
      if (operands.includes("--no-ext-diff")) {
        const separator = operands.indexOf("--");
        if (separator < 0 || operands.slice(separator + 1).join(" ") === changedFile) return out(appDiff.replaceAll("src/app.ts", changedFile));
        throw new Error(`Unexpected fixture diff pathspec: ${JSON.stringify(operands.slice(separator + 1))}`);
      }
      break;
    }
    case "status":
      if (key === "--porcelain") return out(readFileSync(path.join(checkout, "README.md"), "utf8") === "baseline\n" ? "" : " M README.md\n");
      break;
    case "ls-files":
      if (operands[0] === "-z" && operands[1] === "--") return out("");
      if (operands[0] === "--error-unmatch" && operands[1] === "--") return fail(1);
      break;
    case "worktree":
      if (key === "list --porcelain -z") return out([root, worktree].filter(Boolean).map((folder) => `worktree ${folder}\0\0`).join(""));
      break;
  }
  throw new Error("Unexpected Git fixture invocation: " + JSON.stringify(args));
}

export function createGitFixtureProcesses({ execFile, spawn }) {
  function start(args, options, callback) {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    queueMicrotask(() => {
      const { code, stdout = "", stderr = "" } = gitResult(args, options.cwd ?? process.cwd());
      if (stdout) child.stdout.emit("data", Buffer.from(stdout));
      if (stderr) child.stderr.emit("data", Buffer.from(stderr));
      const output = options.encoding === "buffer" ? [Buffer.from(stdout), Buffer.from(stderr)] : [stdout, stderr];
      const error = code === 0 ? null : Object.assign(new Error(stderr.trim() || "Git fixture exited with " + code), { code });
      callback?.(error, ...output);
      child.emit("close", code);
    });
    return child;
  }
  function fixtureExec(file, args, options, callback) {
    if (file !== "git" || !process.env.DEVCANON_TEST_GIT_ROOT) return execFile(file, args, options, callback);
    if (typeof options === "function") return start(args, {}, options);
    return start(args, options ?? {}, callback);
  }
  fixtureExec[promisify.custom] = (file, args, options) => {
    if (file !== "git" || !process.env.DEVCANON_TEST_GIT_ROOT) return promisify(execFile)(file, args, options);
    return new Promise((resolve, reject) => start(args, options ?? {}, (error, stdout, stderr) =>
      error ? reject(Object.assign(error, { stdout, stderr })) : resolve({ stdout, stderr }),
    ));
  };
  return {
    execFile: fixtureExec,
    spawn: (file, args, options) =>
      file === "git" && process.env.DEVCANON_TEST_GIT_ROOT
        ? start(args, options ?? {})
        : spawn(file, args, options),
  };
}

if (process.env.DEVCANON_TEST_GIT_ROOT) {
  Object.assign(childProcess, createGitFixtureProcesses(childProcess));
  syncBuiltinESMExports();
}
