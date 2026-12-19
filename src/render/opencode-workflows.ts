const dispatch = `## OpenCode V2 child dispatch

For each selected child route, load the installed dispatch ritual and
subagent-lifecycle before capture. Codex-only session selection and examples
do not apply to OpenCode. Never run a Codex call from a reference.
Keep their order, blocking rules, task_name ledger, source guards and cleanup.
For OpenCode use these native fields and checks in place of the ritual's
Codex invocation, model, sandbox and effort fields:

1. Before allocation or capture, verify the parent's permission to launch the
   exact named agent. Compare the effective child definition and available
   provider models and variants with the route's explicit binding, including
   any #variant. Require the model on the role itself; forbid ambient inheritance.
   Check capability, ordered permissions (last match wins), shell, edits,
   network, output and handoff limits separately. Deny further delegation and
   external writes. Missing evidence or mismatch stops the route; report the
   gap. Never substitute general, explore, another role, model or host.
2. After validation and required capture, call subagent once per fresh child
   with agent = exact role, description = short task label, prompt = frozen
   self-contained brief. Omit sessionID for fresh history. Omit the tool's
   model argument unless the user explicitly requested that exact model;
   never translate effort into a variant. Keep task_name in the ledger.
3. Record the returned sessionID against the dispatch. Await the matching
   background result without polling. Bind the terminal status and raw result
   to that child and task before verification. Reject ambiguous or incomplete
   evidence. On rejection report the exact role and binding, run required
   cleanup and follow the owning failure path without fallback.`;

const review = `For branch and PR review, freeze repository, base, head and active/full
ranges. Start a fresh assessor for semantic context, a fresh reviewer for
independent review and a separate fresh reviewer for any targeted verification.
All three require the explicit balanced model binding below. The Capability
column describes the role, independently of the model profile: reviewer has
frontier capability and uses the balanced model for both review routes.
For the briefing template's ranged git diff, the controller runs git diff
on the verified active range before capture. Include its complete output
in the frozen brief or supply a readable, digest-bound .ephemeral copy.
Replace the template's child shell instruction with direct review of that
diff and the exact source files. Recheck the range, head and diff bytes
before applying results. Stop on truncation, drift or inaccessible inputs.
Verify source state
after each child. Before applying findings, recheck the candidate and reject
stale, incomplete or uncorrelated results. Keep PR posting separately gated.`;

const lifecycle = `## OpenCode V2 lifecycle

Use the returned child sessionID on the same service as the stable identity.
Correlate background results by sessionID and dispatch. Only for explicitly
permitted continuation of an unchanged tuple, send an incremental prompt via
subagent with the same agent and sessionID. Require a fresh session otherwise.
Record the exact configured variant with the model; effort is inapplicable.
Idle, interruption and archival never establish closure. Record closed=yes
only after observing a successful close for this child. With identity but no
usable close, record "close-unavailable: inventory-only; no close operation".`;

const worktree = `## OpenCode V2 checkout verification

After provisioning or adoption and before writes, verify the owner's effective
session directory against the selected canonical path in git worktree list
--porcelain. From that directory confirm git rev-parse --show-toplevel,
--git-common-dir (resolved to the expected repository) and git symbolic-ref
--short HEAD against the registered path and expected branch. If using
opencode.session.move, verify again on the next turn after the move takes
effect. Missing evidence or mismatch stops work; leave both checkouts intact.`;

const controller = `## OpenCode V2 controller and owners

Inspection creates nothing. Bind the ledger controller to host=opencode,
service_id and session_id. Before dispatch or any controller-bound effect,
including after continuation, match the actual host-provided OPENCODE_SESSION_ID
to session_id and read that live top-level session on the bound service.
Block on missing, ambiguous or conflicting client, service or session evidence.
A child, owner, directory or Codex thread ID cannot identify the controller.

For this host the shared owner_thread_id field means owner_session_id;
persist only owner_session_id and owner_host_id (bound service). Never
populate a Codex thread field or invoke a Codex-only relay for this owner.
Use the installed issue-batch-coordination/references/batch-ledger-usage.md
OpenCode V2 owner operations for every host effect. Stop if unavailable.
Only an authorized start may create one independent top-level owner. Retain
the route key, assignment metadata and requested session ID before creation.
Require an authorized V2 operation supporting these fields. A bare
opencode.session.create without requested ID and metadata cannot satisfy
this contract. Never use subagent for an owner.
Confirm the returned ID on that service: no parent, matching
repository and recorded issue assignment. Resume only that confirmed owner.
Require an observed message ID for the session and dispatch or a correlated
host receipt for delivery. Creation, title and narrative are insufficient.
Reconcile interrupted creation or delivery before retry; preserve ambiguity
without repeating effects. Check archival eligibility and observe the result;
if unavailable keep tracking the owner and report the manual step.`;

const owner = `On OpenCode verify the executing owner's host-provided OPENCODE_SESSION_ID
and bound service against the confirmed owner before effects. Never assign
the expected ID to the environment or use another client's identity.`;

// Skill IDs are user-defined. Require both the shipped heading and a workflow
// anchor before adding any policy to a same-named third-party skill.
const workflows = new Map<string, [string, string]>([
  [
    "play-review",
    ["play-review", "## Phase 3: Spawn one independent reviewer"],
  ],
  [
    "play-agent-dispatch",
    ["Dispatching Parallel Agents", "## Risk-based specialist selection"],
  ],
  [
    "play-subagent-execution",
    [
      "Subagent-Driven Development",
      "## Target-specific implementation and review roles",
    ],
  ],
  ["play-planning", ["Writing Plans", "## Active combined review contract"]],
  [
    "play-skill-authoring",
    ["Writing Skills", "## Pressure-Scenario Evaluator Contract"],
  ],
  ["pr-merge", ["PR Merge", "### 4b. Dispatch investigation agent"]],
  [
    "subagent-lifecycle",
    ["Subagent Lifecycle", "## Controller Lifecycle Ledger"],
  ],
  [
    "issue-worktree-setup",
    ["Issue Worktree Setup", "## Prefer Native Worktree Tooling"],
  ],
  [
    "issue-batch-coordination",
    ["Issue Batch Coordination", "## Entry and working context"],
  ],
  ["issue-batch-routing", ["Issue Batch Routing", "## Invocation boundary"]],
  [
    "github-issue-priming",
    ["GitHub Issue Priming", "## Batch reporting preflight"],
  ],
  [
    "linear-issue-priming",
    ["Linear Issue Priming", "## Batch reporting preflight"],
  ],
  [
    "issue-priming-workflow",
    ["Issue Priming Workflow", "## Phase 2: Complexity Gate"],
  ],
]);

// Only these route-local model markers change execution host. Keep the role,
// capability, authority and self-contained prompt supplied by the shared skill.
const routeMarkers = {
  "play-review": [
    "SEMANTIC_REVIEW_CONTEXT",
    "INDEPENDENT_REVIEW",
    "TARGETED_VERIFICATION",
  ],
  "play-planning": ["COMBINED_PLANNING_REVIEW"],
  "play-skill-authoring": ["SKILL_PRESSURE_SCENARIO"],
  "play-subagent-execution": [
    "DEFAULT_IMPLEMENTATION",
    "EXACT_TASK_EXECUTION",
    "TASK_SPEC_REVIEW",
    "TASK_QUALITY_REVIEW",
    "WHOLE_IMPLEMENTATION_QUALITY_REVIEW",
  ],
  "pr-merge": ["CI_DIAGNOSIS", "CI_EXACT_FIX", "CI_JUDGMENT_FIX"],
  "issue-priming-workflow": [
    "ISSUE_GATE_ASSESSMENT",
    "INTERNAL_RESEARCH",
    "EXTERNAL_RESEARCH",
  ],
};

function nativeRoutes(name: keyof typeof routeMarkers, source: string): string {
  let body = source;
  for (const marker of routeMarkers[name]) {
    const model = `${marker}_MODEL`;
    body = body
      .replace(
        `\`${model}\` = \`{{model-codex:`,
        `\`${model}\` = \`{{model-opencode:`,
      )
      .replace(
        `\`${model} = "{{model-codex:`,
        `\`${model} = "{{model-opencode:`,
      )
      .replace(
        new RegExp(
          `^(\\| .*?\`${model}\`.*?)\\| \`(?:low|medium|high)\` +\\|`,
          "m",
        ),
        "$1| fresh |",
      )
      .replace(
        new RegExp(
          [
            String.raw`(?:^# [^\r\n]*${model} is the [^\r\n]*model\r?\n)?`,
            String.raw`^Codex\.spawn_agent\(\{\s+task_name: (\w+)_<instance_ordinal>,`,
            String.raw`\s+agent_type: "(\w+)",\s+model: ${model},`,
            String.raw`\s+reasoning_effort: "(?:low|medium|high)",\s+fork_turns: "none",`,
            String.raw`\s+message: (${marker}_\w*PROMPT),\s+\}\)`,
          ].join(""),
          "m",
        ),
        'subagent({ agent: "$2", description: "$1", prompt: $3 })',
      );
  }
  return body.replaceAll(
    /^\| Route +\| `agent_type` +\| Capability +\| Model marker +\| `reasoning_effort` +\|(?= `source_authority` +\| Prompt +\|\r?\n[^\n]+\n\| [^\n]+?\| fresh \|)/gm,
    "| Route | `agent` | Capability | Model marker | History |",
  );
}

function executionBody(body: string): string {
  return body
    .replace(
      /Codex implementer dispatch uses the implementation model profile[^#]+?(?=Their source guards)/,
      "Use implementer for default implementation, executor for exact tasks and a fresh reviewer for each required review gate.\n",
    )
    .replace(" Codex snippets below do not select Claude roles or effort.", "")
    .replace(
      /The route owner supplies the capability, model binding, and independent effort\.[^#]+?### Fresh Codex dispatch/,
      "Validate the complete route tuple independently. No child has external mutation authority.\n\n### Fresh OpenCode dispatch",
    )
    .replace("actual Codex fields", "OpenCode fields")
    .replace(
      "send it only in the incremental task-local `followup_task` message",
      "send it only in the incremental task-local prompt via `subagent` with the same agent and sessionID",
    )
    .replace("`model=<model> effort=<effort>`", "model and variant")
    .replace("role, model and effort", "role, model and variant")
    .replace("role, model or effort", "role, model or variant")
    .replace(
      "balanced/medium, for judgment-bearing",
      "balanced capability, for judgment-bearing",
    )
    .replace("efficient/medium, only when", "efficient capability, only when")
    .replaceAll(
      "`reviewer`, frontier/high and",
      "`reviewer`, frontier capability and",
    );
}

function specialistBody(body: string): string {
  return body
    .replace("generic fresh-Codex dispatch ritual", "generic dispatch order")
    .replace(
      / For that exact selected role and\s+target, declare its\s+`capability`, target-native `effort`,[^#]+?profiles\. Focused specialist dispatch uses [^\n]+\r?\n\r?\nFor the selected focused specialist dispatch role,[^#]+?(?=Classify each independent problem domain)/,
      `

For \`target_id\` = \`opencode\`, the additional required fields are exactly
\`capability\`, \`source_authority\`, \`external_authority\`, \`default_network\`,
\`permissions\` and \`model\`. Validate the first four against the role catalog.
Require the rendered role's ordered permissions and complete provider/model
including any configured #variant. Reject missing or extra fields before
capture. Never add effort, peer tools or sandbox, or a separate variant.
Reviewer, assessor and investigator require balanced \`{{model-opencode:balanced}}\`.
Architect and deep-reviewer require frontier \`{{model-opencode:frontier}}\`.
Executor requires efficient \`{{model-opencode:efficient}}\` and implementer
requires implementation \`{{model-opencode:implementation}}\`.
Never infer a model from capability or grant authority from tools.

`,
    )
    .replace(
      /Apart from the required Claude-executor[^.]+\. (?=Do not infer tools)/,
      "Require every declaration field. ",
    )
    .replace(
      /For Codex, before each focused specialist dispatch capture,[^#]+?(?=existing failed-domain disposition)/,
      `Before each focused specialist dispatch capture, load the adjacent
[dispatch-ritual usage](references/dispatch-ritual-usage.md). If unavailable,
stop before allocation or capture. Apply the OpenCode dispatch above with
agent = SELECTED_ROLE_ID and prompt = SELF_CONTAINED_PROMPT. On native
rejection report the exact role and configured binding and follow the
`,
    )
    .replace(
      "the frontier Codex binding at `high`",
      "the explicit OpenCode frontier binding `{{model-opencode:frontier}}`",
    );
}

/** Specialize the shared Markdown body before host-bound placeholder expansion. */
export function specializeOpenCodeWorkflow(
  skillName: string,
  source: string,
): string {
  const signature = workflows.get(skillName);
  if (
    !signature ||
    source.trimStart().split(/\r?\n/, 1)[0] !== `# ${signature[0]}` ||
    !source.includes(signature[1])
  ) {
    return source;
  }
  const body = Object.hasOwn(routeMarkers, skillName)
    ? `${dispatch}\n\n${nativeRoutes(skillName as keyof typeof routeMarkers, source)}`
    : source;
  switch (skillName) {
    case "play-review":
      return `${review}\n\n${body
        .replace("## Codex focused risk review", "## Focused risk review")
        .replace(
          "Do not substitute roles or effort.",
          "Keep the exact role and binding.",
        )}`;
    case "play-planning":
      return body.replace(
        "`reviewer`, frontier/high,",
        "`reviewer`, frontier capability,",
      );
    case "play-subagent-execution":
      return executionBody(body);
    case "play-skill-authoring":
      return body
        .replace(
          "balanced/low and source-immutable",
          "balanced capability and source-immutable",
        )
        .replace(
          "another role, capability, or effort",
          "another role, capability, or binding",
        )
        .replace("native Codex rejection", "native OpenCode rejection")
        .replace("model/effort rejection", "model/variant rejection");
    case "pr-merge":
      return body
        .replace("actual Codex fields", "OpenCode fields")
        .replace("full Codex-bound model", "full OpenCode binding")
        .replace(
          "another role, capability, effort, mutation default",
          "another role, capability, binding, mutation default",
        )
        .replace(
          /efficient\/medium on Codex; omit named effort for the efficient-capability\s+Claude executor\./,
          "efficient capability.",
        )
        .replace(
          "`investigator`, balanced/medium and",
          "`investigator`, balanced capability and",
        )
        .replace(
          /(`implementer`,\r?\n {2})balanced\/medium\./,
          "$1balanced capability.",
        );
    case "play-agent-dispatch":
      return `${dispatch}\n\n${specialistBody(body)}`;
    case "subagent-lifecycle":
      return `${lifecycle}\n\n${body
        .replace("every fresh Codex child", "every fresh OpenCode child")
        .replace(
          "continuation uses `followup_task`",
          "continuation uses `subagent` and the recorded `sessionID`",
        )
        .replace(
          "requested `model` and `reasoning_effort`",
          "requested model and variant",
        )}`;
    case "issue-worktree-setup":
      return `${worktree}\n\n${body}`;
    case "issue-batch-coordination":
    case "issue-batch-routing":
      return `${controller}\n\n${owner}\n\n${body}`;
    case "github-issue-priming":
    case "linear-issue-priming":
      return `${owner}\n\n${body}`;
    case "issue-priming-workflow":
      // These support files are copied verbatim. Override only their host calls
      // where the owning skill selects the phase and supplies the binding.
      return `${owner}\n\n${body
        .replace(
          "## Phase 2: Complexity Gate",
          `## Phase 2: Complexity Gate

In Phases 2 and 3 keep the required procedures, prompt validation, source
guards, network restrictions and result handling. Replace their Codex calls
and effort checks with the OpenCode dispatch above and the phase bindings
below. A missing route blocks dispatch; never substitute a child or host.
Only at the selected gate's dispatch step use
\`subagent({ agent: "assessor", description: "issue_gate_assessment", prompt: ISSUE_GATE_ASSESSMENT_PROMPT })\`.`,
        )
        .replace(
          "## Phase 3: Research (Conditional)",
          `## Phase 3: Research (Conditional)

Only at each authorized research dispatch step use its corresponding call:

\`\`\`text
subagent({ agent: "investigator", description: "internal_research", prompt: INTERNAL_RESEARCH_PROMPT })
subagent({ agent: "investigator", description: "external_research", prompt: EXTERNAL_RESEARCH_PROMPT })
\`\`\`

Internal research has no network access. External research requires the
procedure's dispatch-named network authorization for its one curated
question. Neither investigator may write externally.`,
        )}`;
    default:
      return body;
  }
}
