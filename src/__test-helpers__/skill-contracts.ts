import { readFile } from "node:fs/promises";
import path from "node:path";

import { fromMarkdown } from "mdast-util-from-markdown";

type MarkdownNode = {
  type: string;
  value?: string;
  alt?: string | null;
  url?: string;
  identifier?: string;
  children?: readonly MarkdownNode[];
};

function* markdownNodes(node: MarkdownNode): Generator<MarkdownNode> {
  yield node;
  for (const child of node.children ?? []) yield* markdownNodes(child);
}

export function markdownLinkTargets(markdown: string): string[] {
  const nodes = [...markdownNodes(fromMarkdown(markdown))];
  const definitions = new Map(
    nodes
      .filter(({ type }) => type === "definition")
      .map(({ identifier, url }) => [identifier, url]),
  );
  return nodes
    .map(({ type, url, identifier }) =>
      type === "link"
        ? url
        : type === "linkReference"
          ? definitions.get(identifier)
          : undefined,
    )
    .filter((url): url is string => url !== undefined);
}

function headingText(node: MarkdownNode): string {
  return (
    node.value ?? node.alt ?? node.children?.map(headingText).join("") ?? ""
  );
}

export function markdownAnchorIds(markdown: string): Set<string> {
  const anchors = new Set<string>();
  for (const node of markdownNodes(fromMarkdown(markdown))) {
    if (node.type === "heading") {
      const base = headingText(node)
        .toLowerCase()
        .trim()
        .replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, "")
        .replaceAll(" ", "-");
      let anchor = base;
      for (let suffix = 1; anchors.has(anchor); suffix++) {
        anchor = `${base}-${suffix}`;
      }
      anchors.add(anchor);
    } else if (node.type === "html") {
      for (const [, anchor] of (node.value ?? "").matchAll(
        /\b(?:id|name)=["']([^"']+)["']/giu,
      )) {
        anchors.add(anchor);
      }
    }
  }
  return anchors;
}

export async function readRepoFile(relativePath: string): Promise<string> {
  return readFile(path.join(process.cwd(), relativePath), "utf-8");
}

export function getMarkdownSection(content: string, heading: string): string {
  const escapedHeading = heading.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const headingPattern = new RegExp(`^## ${escapedHeading}\\s*$`, "m");
  let sectionStart: number | undefined;
  let sectionEnd = content.length;
  let offset = 0;
  let fence: MarkdownFence | undefined;

  for (const line of content.split(/(?<=\n)/)) {
    const lineText = line.replace(/\r?\n$/, "");

    if (!fence && sectionStart === undefined && headingPattern.test(lineText)) {
      sectionStart = offset;
    } else if (
      !fence &&
      sectionStart !== undefined &&
      lineText.startsWith("## ")
    ) {
      sectionEnd = offset;
      break;
    }

    fence = nextFenceState(lineText, fence);
    offset += line.length;
  }

  if (sectionStart === undefined) {
    throw new Error(`Missing markdown section: ${heading}`);
  }

  return content.slice(sectionStart, sectionEnd).trim();
}

type MarkdownFence = {
  char: "`" | "~";
  length: number;
};

function nextFenceState(
  lineText: string,
  current: MarkdownFence | undefined,
): MarkdownFence | undefined {
  const marker = parseFenceMarker(lineText);

  if (!marker) return current;

  if (!current) return marker;

  if (
    marker.char === current.char &&
    marker.length >= current.length &&
    marker.trailing.trim() === ""
  ) {
    return undefined;
  }

  return current;
}

function parseFenceMarker(
  lineText: string,
): (MarkdownFence & { trailing: string }) | undefined {
  const match = /^(?: {0,3})(`{3,}|~{3,})(.*)$/.exec(lineText);
  if (!match) return undefined;

  const marker = match[1];
  const char = marker[0] as "`" | "~";

  return {
    char,
    length: marker.length,
    trailing: match[2],
  };
}
