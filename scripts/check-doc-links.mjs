import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";
import path from "node:path";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";

function* nodes(node) {
  yield node;
  for (const child of node.children ?? []) yield* nodes(child);
}

function text(node) {
  return node.value ?? node.alt ?? (node.children ?? []).map(text).join("");
}

const documents = new Map();
function document(file) {
  if (!documents.has(file)) {
    const source = readFileSync(file, "utf8");
    const tree = fromMarkdown(source, {
      extensions: [gfm()],
      mdastExtensions: [gfmFromMarkdown()],
    });
    const anchors = new Set();
    for (const node of nodes(tree)) {
      if (node.type === "heading") {
        const base = text(node)
          .toLowerCase()
          .trim()
          // GitHub keeps the ASCII hyphen and removes other dash punctuation.
          .replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, "")
          .replaceAll(" ", "-");
        let anchor = base;
        for (let suffix = 1; anchors.has(anchor); suffix++) {
          anchor = `${base}-${suffix}`;
        }
        anchors.add(anchor);
      }
      if (node.type === "html") {
        for (const match of node.value.matchAll(
          /\b(?:id|name)=["']([^"']+)["']/gi,
        )) {
          anchors.add(match[1]);
        }
      }
    }
    documents.set(file, { tree, anchors });
  }
  return documents.get(file);
}

const root = process.cwd();

const files = process.argv.slice(2);
if (files.length === 0) {
  console.error("Pass the affected Markdown paths to check.");
  process.exit(2);
}
const candidatePaths = new Set(
  execFileSync(
    "git",
    ["ls-tree", "-r", "-t", "--name-only", "-z", "--full-tree", "HEAD"],
    { cwd: root, encoding: "utf8" },
  ).split("\0"),
);

function inspectRepositoryPath(file) {
  const relative = path.relative(root, file);
  if (
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    throw new Error("path escapes the repository");
  }
  const candidatePath = relative.split(path.sep).join("/");
  if (candidatePath && !candidatePaths.has(candidatePath)) {
    throw new Error(
      "path is absent from the committed tree or has different casing",
    );
  }
  let cursor = root;
  let entry = lstatSync(root);
  for (const segment of relative.split(path.sep).filter(Boolean)) {
    cursor = path.join(cursor, segment);
    try {
      entry = lstatSync(cursor);
    } catch (error) {
      if (error.code === "ENOENT" || error.code === "ENOTDIR")
        throw new Error("missing path");
      throw error;
    }
    if (entry.isSymbolicLink()) throw new Error("path crosses a symbolic link");
  }
  return entry;
}

function checkLink(file, url) {
  if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(url)) return;
  const hash = url.indexOf("#");
  const fragment = hash === -1 ? "" : url.slice(hash + 1);
  const locator = hash === -1 ? url : url.slice(0, hash);
  const [target] = locator.split("?", 1);
  const rooted = target.startsWith("/");
  const destination = target
    ? path.resolve(
        rooted ? root : path.dirname(file),
        decodeURIComponent(rooted ? target.slice(1) : target),
      )
    : file;
  const entry = inspectRepositoryPath(destination);
  if (fragment && /\.md$/i.test(destination) && entry.isFile()) {
    if (!document(destination).anchors.has(decodeURIComponent(fragment))) {
      return "missing heading or anchor";
    }
  }
}

for (const relative of files) {
  const file = path.resolve(relative);
  inspectRepositoryPath(file);
  const { tree } = document(file);
  for (const node of nodes(tree)) {
    if (!["link", "image", "definition"].includes(node.type)) continue;
    let reason;
    try {
      reason = checkLink(file, node.url);
    } catch (error) {
      reason = error.message;
    }
    if (reason) {
      console.error(
        `${relative}:${node.position.start.line}: ${reason}: ${node.url}`,
      );
      process.exitCode = 1;
    }
  }
}
if (!process.exitCode)
  console.log(`Checked local links in ${files.length} Markdown file(s).`);
