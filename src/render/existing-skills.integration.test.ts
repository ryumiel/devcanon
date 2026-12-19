import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import {
  modelBindingAssignments,
  modelProfileBindings,
  readAgentRoutingPolicyOwner,
} from "../__test-helpers__/agent-routing-policy.js";
import { providerFromRuntimeFixture } from "../__test-helpers__/fixtures.js";
import {
  getSkillOutput,
  listRelativeFiles,
  parseRenderedTomlArtifact,
  parseRenderedYamlArtifact,
} from "../__test-helpers__/render.js";
import {
  markdownAnchorIds,
  markdownLinkTargets,
} from "../__test-helpers__/skill-contracts.js";
import { loadConfig } from "../config/load.js";
import type { SkillSource } from "../config/schema.js";
import { pathExists } from "../utils/fs.js";
import { parseMarkdownStructure } from "../utils/markdown-structure.js";
import { parseFrontmatter } from "./frontmatter.js";
import {
  renderAll as renderAllWithProvider,
  renderLoaded,
} from "./pipeline.js";
import { buildGlossary, resolvePlaceholders } from "./placeholders.js";

const TARGETS = ["claude", "codex"] as const;

async function renderAll(
  config: Awaited<ReturnType<typeof loadConfig>>,
  writeToGenerated = true,
  strict = false,
  targetFilter?: "claude" | "codex" | "opencode",
) {
  return renderAllWithProvider(
    config,
    await providerFromRuntimeFixture(
      path.join(config.library.skillsDir, "devcanon-runtime"),
    ),
    writeToGenerated,
    strict,
    targetFilter,
  );
}

const shippedSkillsConfig = await loadConfig(
  path.join(process.cwd(), "devcanon.config.yaml"),
);
const { directChildRoutes } = await readAgentRoutingPolicyOwner(
  "docs/guidelines/agent-routing-and-mutation-policy.md",
);
const routeOwners = [
  ...new Set(directChildRoutes.map(({ ownerSkill }) => ownerSkill)),
];

function expectNoForbiddenRouteModelTokens(content: string): void {
  expect(content).not.toMatch(/\{\{model(?:-codex)?:/u);
  expect(content).not.toMatch(
    /\b(?:model|[A-Z_]+_MODEL)`?\s*[=:]\s*modelProfiles\.[\w.]+/u,
  );
}

function expectedFrontmatter(
  source: SkillSource,
  target: (typeof TARGETS)[number],
  config: Awaited<ReturnType<typeof loadConfig>>,
): Record<string, unknown> {
  const expected: Record<string, unknown> = {
    name: source.name,
    description: source.description,
  };
  if (source["allowed-tools"] !== undefined) {
    expected["allowed-tools"] = Array.isArray(source["allowed-tools"])
      ? source["allowed-tools"].join(" ")
      : source["allowed-tools"];
  }

  const targetOverrides = source[target];
  if (targetOverrides === undefined) return expected;

  const glossary = buildGlossary(config);
  for (const [key, value] of Object.entries(targetOverrides)) {
    expected[key] =
      typeof value === "string"
        ? resolvePlaceholders(value, target, glossary, {
            skillName: source.name,
            target,
          })
        : value;
  }
  return expected;
}

function expectSidecarParity(
  rendered: Record<string, unknown>,
  source: SkillSource,
  suffix: string | undefined,
): void {
  const sourceSidecar = source.codex_sidecar;
  const normalizedSuffix = suffix?.trim();
  if (!normalizedSuffix) {
    expect(rendered).toEqual(sourceSidecar);
    return;
  }

  const formattedSuffix = ` (${normalizedSuffix})`;
  const renderedInterface = rendered.interface as
    | Record<string, unknown>
    | undefined;
  expect(renderedInterface?.display_name).toEqual(expect.any(String));
  expect(String(renderedInterface?.display_name)).toSatisfy((displayName) =>
    displayName.endsWith(formattedSuffix),
  );

  if (sourceSidecar?.interface !== undefined) {
    const { display_name: sourceDisplayName, ...sourceInterface } =
      sourceSidecar.interface;
    expect(renderedInterface).toMatchObject(sourceInterface);
    if (sourceDisplayName !== undefined) {
      expect(String(renderedInterface?.display_name)).toSatisfy(
        (displayName) =>
          displayName === sourceDisplayName ||
          displayName === `${sourceDisplayName}${formattedSuffix}`,
      );
    }
  }
  expect(rendered.policy).toEqual(sourceSidecar?.policy);
  expect(rendered.dependencies).toEqual(sourceSidecar?.dependencies);
}

it("renders the OpenCode library independently of peer artifacts", async () => {
  const config = structuredClone(shippedSkillsConfig);
  const dir = await mkdtemp(path.join(tmpdir(), "devcanon-oc-source-"));
  try {
    config.library.generatedDir = dir;
    config.targets.opencode.enabled = true;
    config.targets.claude.enabled = false;
    config.targets.codex.enabled = false;
    for (const [key, profile] of Object.entries(config.modelProfiles)) {
      profile.opencode = `fixture/${key}#test`;
    }
    for (const entry of Object.values(config.toolNames ?? {}))
      entry.opencode = "gh";
    for (const entry of Object.values(config.fileArtifacts ?? {}))
      entry.opencode = "WORKFLOW.md";
    const first = await renderAll(config, true, true, "opencode");
    expect(first.skills).toHaveLength(33);
    expect(first.agents).toHaveLength(7);
    expect(first.outputs).toHaveLength(
      first.skills.length + first.agents.length + 1,
    );
    for (const output of first.outputs) {
      expect(output.target).toBe("opencode");
      if (output.type !== "skill" || output.name === "devcanon-runtime")
        continue;
      const { frontmatter } = parseFrontmatter(output.content);
      expect(Object.keys(frontmatter)).toEqual(["name", "description"]);
      expect(frontmatter.name).toBe(output.name);
      expect(output.content).not.toMatch(
        /\{\{(?:model(?:-opencode|-codex)?|tool|file):/u,
      );
      expect(
        await pathExists(
          path.join(output.generatedPath, "agents", "openai.yaml"),
        ),
      ).toBe(false);
    }
    const peer = path.join(dir, "codex", "skills", "branch-review");
    await mkdir(peer, { recursive: true });
    await writeFile(path.join(peer, "SKILL.md"), "conflicting peer");
    const second = await renderAll(config, true, true, "opencode");
    expect(second.outputs).toEqual(first.outputs);
    const incompleteRoot = path.join(dir, "incomplete");
    await expect(
      renderLoaded({
        config: {
          ...config,
          library: { ...config.library, generatedDir: incompleteRoot },
        },
        skills: first.skills.filter((skill) => skill.name !== "play-review"),
        agents: first.agents,
        targetFilter: "opencode",
        writeToGenerated: true,
      }),
    ).rejects.toThrow('requires missing sibling skill "play-review"');
    expect(await pathExists(incompleteRoot)).toBe(false);
    expect(await readFile(path.join(peer, "SKILL.md"), "utf8")).toBe(
      "conflicting peer",
    );
    expect(
      await pathExists(
        path.join(
          dir,
          "opencode/skills/branch-review/references/prepare-review-inputs-usage.md",
        ),
      ),
    ).toBe(true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30000);

describe("shipped skill rendering", () => {
  let generatedDir: string;
  let shippedSkillsRender: Awaited<ReturnType<typeof renderAll>>;

  beforeAll(async () => {
    generatedDir = await mkdtemp(
      path.join(tmpdir(), "devcanon-shipped-skills-"),
    );
    shippedSkillsRender = await renderAll(
      {
        ...shippedSkillsConfig,
        library: { ...shippedSkillsConfig.library, generatedDir },
      },
      true,
      true,
    );
  });

  afterAll(async () => {
    if (generatedDir !== undefined)
      await rm(generatedDir, { recursive: true, force: true });
  });

  it("renders Node-first issue-priming helper calls for both targets", async () => {
    const helpers = [
      ["phase-artifacts", "SKILL.md"],
      ["source-immutability", "SKILL.md"],
      ["write-research-brief", "references/phase-3-research-controller.md"],
      ["write-auto-handoff", "references/reviewed-plan.md"],
      ["write-assumptions-comment", "SKILL.md"],
    ] as const;

    for (const target of TARGETS) {
      for (const [helper, owner] of helpers) {
        const body = await readFile(
          path.join(
            generatedDir,
            target,
            "skills",
            "issue-priming-workflow",
            owner,
          ),
          "utf8",
        );
        expect(body).toContain(`${helper}.mjs`);
        expect(body).not.toMatch(new RegExp(`bash [^\n]*${helper}\\.sh`, "u"));
      }
    }
  });

  it("materializes each configured Codex model profile in both targets", async () => {
    const config = await loadConfig("devcanon.config.yaml");
    config.modelProfiles.balanced.codex = "custom-balanced-model";
    config.modelProfiles.frontier.codex = "custom-frontier-model";
    config.modelProfiles.efficient.codex = "custom-efficient-model";
    config.modelProfiles.implementation.codex = "custom-implementation-model";
    const { outputs } = await renderAll(config, false, true);
    const modelBindings = new Map(
      Object.entries(config.modelProfiles).map(([profile, model]) => [
        `{{model-codex:${profile}}}`,
        model.codex,
      ]),
    );
    let bindingCount = 0;
    for (const skill of routeOwners) {
      const source = await readFile(
        path.join(config.library.skillsDir, skill, "SKILL.md"),
        "utf8",
      );
      const bindings = modelBindingAssignments(source).filter(([, value]) =>
        modelBindings.has(value),
      );
      bindingCount += bindings.length;
      for (const target of TARGETS) {
        const rendered = modelBindingAssignments(
          parseFrontmatter(getSkillOutput(outputs, skill, target).content).body,
        );
        for (const [binding, token] of bindings) {
          expect(
            rendered,
            `${target} ${skill} resolves ${binding}`,
          ).toContainEqual([binding, modelBindings.get(token)]);
        }
      }
    }
    expect(bindingCount).toBeGreaterThan(0);

    for (const target of TARGETS) {
      const { body } = parseFrontmatter(
        getSkillOutput(outputs, "play-agent-dispatch", target).content,
      );
      const profiles = modelProfileBindings(body);
      for (const profile of [
        "efficient",
        "balanced",
        "frontier",
        "implementation",
      ] as const) {
        expect(profiles).toContainEqual([
          profile,
          config.modelProfiles[profile].codex,
        ]);
      }
    }
  });

  it("renders event-driven batch startup for both targets", () => {
    const { outputs } = shippedSkillsRender;
    for (const target of TARGETS) {
      const { content } = getSkillOutput(
        outputs,
        "issue-batch-coordination",
        target,
      );
      expect(markdownLinkTargets(content)).toContain(
        "references/github-push.md",
      );
      expect(content).not.toMatch(/\bWATCHER_MODEL`?\s*=/u);
    }
  });

  it("keeps rendered workflow model consumers bound to their owner-supplied models", async () => {
    for (const target of TARGETS) {
      const bundleFiles = await Promise.all(
        routeOwners.map(async (skill) => {
          const root = path.join(generatedDir, target, "skills", skill);
          const files = await listRelativeFiles(root);
          return Promise.all(
            files
              .filter((file) => file.endsWith(".md"))
              .map(
                async (file) =>
                  [
                    `${skill}/${file.split(path.sep).join("/")}`,
                    await readFile(path.join(root, file), "utf8"),
                  ] as const,
              ),
          );
        }),
      );
      const renderedFiles = new Map<string, string>(bundleFiles.flat());
      for (const { id, ownerSkill } of directChildRoutes) {
        expect(
          renderedFiles.get(`${ownerSkill}/SKILL.md`),
          `${target} ${id} resolves in its owner ${ownerSkill}`,
        ).toContain(`\`${id}\``);
      }

      for (const [file, content] of renderedFiles) {
        expectNoForbiddenRouteModelTokens(content);
      }
      for (const reference of [
        "play-review/references/reviewer-routing-policy.md",
        "play-subagent-execution/references/implementer-prompt.md",
        "play-subagent-execution/references/executor-prompt.md",
        "play-subagent-execution/references/spec-reviewer-prompt.md",
        "play-subagent-execution/references/code-quality-reviewer-prompt.md",
        "play-subagent-execution/references/example-workflow.md",
      ]) {
        expect(
          renderedFiles.has(reference),
          `${target} packages ${reference}`,
        ).toBe(true);
      }
    }
  });

  it("keeps the implementer on its own profile when the balanced model changes", async () => {
    const config = await loadConfig("devcanon.config.yaml", true);
    config.modelProfiles.balanced.codex = "custom-balanced-model";
    const { outputs } = await renderAll(config, false, true);
    for (const target of TARGETS) {
      const bindings = [
        [
          "play-subagent-execution",
          "DEFAULT_IMPLEMENTATION_MODEL",
          config.modelProfiles.implementation.codex,
        ],
        [
          "pr-merge",
          "CI_JUDGMENT_FIX_MODEL",
          config.modelProfiles.implementation.codex,
        ],
        [
          "issue-priming-workflow",
          "INTERNAL_RESEARCH_MODEL",
          config.modelProfiles.balanced.codex,
        ],
      ];
      for (const [skill, binding, model] of bindings) {
        const rendered = getSkillOutput(outputs, skill, target).content;
        expect(modelBindingAssignments(rendered)).toContainEqual([
          binding,
          model,
        ]);
      }
    }
    const implementer = outputs.find(
      (output) =>
        output.type === "agent" &&
        output.name === "implementer" &&
        output.target === "codex",
    );
    expect(implementer).toBeDefined();
    expect(parseRenderedTomlArtifact(implementer?.content ?? "").model).toBe(
      config.modelProfiles.implementation.codex,
    );
  });

  it("preserves the PR-review scope notice command block for both targets", async () => {
    function readScopeNoticeBlock(markdown: string): string | undefined {
      return parseMarkdownStructure(markdown)
        .blockCodeRanges()
        .map(({ start, end }) => markdown.slice(start, end))
        .find((block) => block.includes("render-scope-notice"));
    }

    const source = await readFile("skills/pr-review/SKILL.md", "utf8");
    const sourceBlock = readScopeNoticeBlock(source);
    expect(sourceBlock).toBeDefined();
    for (const target of TARGETS) {
      const { body } = parseFrontmatter(
        getSkillOutput(shippedSkillsRender.outputs, "pr-review", target)
          .content,
      );
      expect(readScopeNoticeBlock(body)).toBe(sourceBlock);
    }
  });

  it("links the conditional priming procedures and packages them for both targets", async () => {
    const config = shippedSkillsConfig;
    const procedures = [
      ["phase-2-complexity-gate.md", ""],
      ["phase-3-research-controller.md", ""],
      ["reviewed-plan.md", "#phase-4-invoke-brainstorming"],
      ["reviewed-plan.md", "#phase-5-write-plan-reviewed-plan-route"],
      ["reviewed-plan.md", "#phase-6-implement-reviewed-plan-route"],
      ["requested-run-assessments.md", ""],
      ["batch-owner-recovery.md", ""],
    ] as const;

    const { outputs } = shippedSkillsRender;
    const skill = "issue-priming-workflow";
    for (const target of TARGETS) {
      const { body } = parseFrontmatter(
        getSkillOutput(outputs, skill, target).content,
      );
      const links = markdownLinkTargets(body);
      const commonPath = markdownLinkTargets(body, "phase-2-complexity-gate");
      for (const [file, anchor] of procedures) {
        const reference = `references/${file}`;
        expect(links).toContain(`${reference}${anchor}`);
        expect(commonPath).not.toContain(`${reference}${anchor}`);
        const [source, installed] = await Promise.all([
          readFile(
            path.join(config.library.skillsDir, skill, reference),
            "utf8",
          ),
          readFile(
            path.join(generatedDir, target, "skills", skill, reference),
            "utf8",
          ),
        ]);
        expect(installed).toBe(source);
        if (anchor) {
          expect(
            markdownAnchorIds(installed),
            `${target} ${reference}${anchor}`,
          ).toContain(anchor.slice(1));
        }
      }
    }
  });

  it("packages inline consumers and the branch-review repair reference for both targets", async () => {
    const { outputs } = shippedSkillsRender;
    const repairSource = await readFile(
      "skills/branch-review/references/fix-disposition.md",
      "utf8",
    );
    for (const target of TARGETS) {
      for (const name of ["issue-priming-workflow", "play-review-response"]) {
        const output = getSkillOutput(outputs, name, target);
        const packaged = await readFile(
          path.join(generatedDir, target, "skills", name, "SKILL.md"),
          "utf8",
        );
        expect(packaged).toBe(output.content);
        expect(parseFrontmatter(packaged).frontmatter.name).toBe(name);
      }
      const repair = await readFile(
        path.join(
          generatedDir,
          target,
          "skills/branch-review/references/fix-disposition.md",
        ),
        "utf8",
      );
      expect(repair).toBe(repairSource);
    }
  });

  it("keeps conditional branch-review fix disposition linked and packaged for both targets", async () => {
    const config = shippedSkillsConfig;
    const { outputs, skills } = shippedSkillsRender;
    const workflow = skills.find((skill) => skill.name === "branch-review");
    const reference = "references/fix-disposition.md";

    expect(workflow).toBeDefined();
    expect(workflow?.subdirs).toContain("references");
    expect(
      await pathExists(path.join(workflow?.dirPath ?? "", reference)),
    ).toBe(true);

    for (const target of TARGETS) {
      const { body } = parseFrontmatter(
        getSkillOutput(outputs, "branch-review", target).content,
      );
      expect(markdownLinkTargets(body)).toContain(reference);
    }
  });

  it("packages the linked reviewer contract for both targets", async () => {
    const config = shippedSkillsConfig;
    const reference = "references/single-reviewer-contract.md";
    const source = await readFile(
      path.join(config.library.skillsDir, "play-review", reference),
      "utf8",
    );
    const { outputs } = shippedSkillsRender;

    for (const target of TARGETS) {
      expect(
        markdownLinkTargets(
          getSkillOutput(outputs, "play-review", target).content,
        ),
      ).toContain(reference);
      await expect(
        readFile(
          path.join(generatedDir, target, "skills", "play-review", reference),
          "utf8",
        ),
      ).resolves.toBe(source);
    }
  });

  it("renders every validated source skill once for each enabled target", async () => {
    const config = shippedSkillsConfig;
    const { outputs, skills } = shippedSkillsRender;
    const skillOutputs = outputs.filter((output) => output.type === "skill");

    expect(skillOutputs).toHaveLength((skills.length + 1) * TARGETS.length);

    for (const skill of skills) {
      for (const target of TARGETS) {
        const output = getSkillOutput(outputs, skill.name, target);
        const { frontmatter, body } = parseFrontmatter(output.content);

        expect(frontmatter).toEqual(
          expectedFrontmatter(skill.source, target, config),
        );
        expect(body.trim()).not.toHaveLength(0);
        expect(output.content).not.toContain("{{model:");
      }
    }
  });

  it("includes shipped supporting files and Codex sidecars in generated output", async () => {
    const config = shippedSkillsConfig;

    for (const skill of shippedSkillsRender.skills) {
      const sidecarPath = path.join(
        generatedDir,
        "codex",
        "skills",
        skill.name,
        "agents",
        "openai.yaml",
      );
      const shouldRenderSidecar =
        skill.source.codex_sidecar !== undefined ||
        config.targets.codex.skillDisplayNameSuffix !== undefined;
      expect(await pathExists(sidecarPath)).toBe(shouldRenderSidecar);
      if (shouldRenderSidecar) {
        expectSidecarParity(
          parseRenderedYamlArtifact(await readFile(sidecarPath, "utf8")),
          skill.source,
          config.targets.codex.skillDisplayNameSuffix,
        );
      }

      for (const subdir of skill.subdirs) {
        const sourceRoot = path.join(skill.dirPath, subdir);
        const relativeFiles = await listRelativeFiles(sourceRoot);

        for (const target of TARGETS) {
          const renderedRoot = path.join(
            generatedDir,
            target,
            "skills",
            skill.name,
            subdir,
          );
          expect(await listRelativeFiles(renderedRoot)).toEqual(relativeFiles);
        }
      }
    }
  }, 30_000);
});
