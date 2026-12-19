const dispatch = `## OpenCode V2 child dispatch

Load the installed dispatch ritual and subagent-lifecycle before capture.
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
All three require the explicit balanced binding below. Verify source state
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

Only an authorized start may create one independent top-level owner via
opencode.session.create. Never use subagent for an owner. Retain the route key
before creation. Confirm the returned ID on that service: no parent, matching
repository and recorded issue assignment. Resume only that confirmed owner.
Require an observed message ID for the session and dispatch or a correlated
host receipt for delivery. Creation, title and narrative are insufficient.
Reconcile interrupted creation or delivery before retry; preserve ambiguity
without repeating effects. Check archival eligibility and observe the result;
if unavailable keep tracking the owner and report the manual step.`;

const owner = `On OpenCode verify the executing owner's host-provided OPENCODE_SESSION_ID
and bound service against the confirmed owner before effects. Never assign
the expected ID to the environment or use another client's identity.`;

// Only the three review routes switch execution hosts. Leave unrelated explicit
// Codex examples and their model placeholders intact, even in the same skill.
function reviewBody(body: string): string {
  return body
    .replace("## Codex focused risk review", "## Focused risk review")
    .replace(
      "Do not substitute roles or effort.",
      "Keep the exact role and binding.",
    )
    .replaceAll(
      /(`(?:SEMANTIC_REVIEW_CONTEXT|INDEPENDENT_REVIEW|TARGETED_VERIFICATION)_MODEL`? = [`"])\{\{model-codex:balanced\}\}/g,
      "$1{{model-opencode:balanced}}",
    )
    .replaceAll(
      /^\| Route +\| `agent_type` +\| Capability +\| Model marker +\| `reasoning_effort` +\|/gm,
      "| Route | `agent` | Capability | Model marker | History |",
    )
    .replaceAll(
      /^(\| `(?:semantic-review-context|independent-review|targeted-verification)` .*?)\| `(?:low|high)` +\|/gm,
      "$1| fresh |",
    )
    .replaceAll(
      /^# SEMANTIC_REVIEW_CONTEXT_MODEL is the Codex-bound balanced model\r?\n/gm,
      "",
    )
    .replaceAll(
      /Codex\.spawn_agent\(\{\s+task_name: (semantic_review_context|independent_review|targeted_verification)_<instance_ordinal>,\s+agent_type: "(assessor|reviewer)",[^{}]+?message: (\w+),\s+\}\)/g,
      'subagent({ agent: "$2", description: "$1", prompt: $3 })',
    );
}

function specialistBody(body: string): string {
  return body
    .replace("generic fresh-Codex dispatch ritual", "generic dispatch order")
    .replace(
      /`capability`, target-native `effort`,[^#]+?profiles\. Focused specialist dispatch uses [^\n]+\r?\n\r?\nFor the selected focused specialist dispatch role,[^#]+?(?=Classify each independent problem domain)/,
      `\`capability\`, source and external authority, network, ordered OpenCode
permissions and the exact model and variant from the selected role. Validate
these independently against the catalog and route before capture. Reviewer,
assessor and investigator require balanced \`{{model-opencode:balanced}}\`.
Architect and deep-reviewer require frontier \`{{model-opencode:frontier}}\`.
Executor and implementer require their explicitly configured OpenCode role
bindings. Never infer a model from capability or grant authority from tools.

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
  body: string,
): string {
  switch (skillName) {
    case "play-review":
      return `${dispatch}\n\n${review}\n\n${reviewBody(body)}`;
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
    case "issue-priming-workflow":
      return `${owner}\n\n${body}`;
    default:
      return body;
  }
}
