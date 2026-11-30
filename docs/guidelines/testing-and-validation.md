# Testing and Validation Guide

Use this guide to choose local checks, write tests at the boundary that owns
the behavior, and prepare verification evidence for review. The
[PR guideline](pr-guideline.md#local-validation-before-publication) defines
publication gates. The [Testing Requirements](../specs/testing.md) define the
retained test suite, runtime preparation, and CI coverage.

## Choose checks for the change

For publication, inspect the clean candidate against its verified base.
For example, use these commands when the base is `origin/main`.

```sh
git status --short
git diff --name-status --no-renames origin/main...HEAD
git diff origin/main...HEAD
```

| Change                                                                                       | Local check selection                                                                                     |
| -------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Markdown usage guidance that describes existing behavior                                     | Focused Markdown, render, and command-example checks.                                                     |
| A command example updated to use an existing option                                          | Focused documentation checks and a fixture, dry run, or help output that confirms the example's contract. |
| A skill instruction that changes which command runs, its inputs, or its success conditions   | Full validation and a focused test of the changed contract.                                               |
| Runtime, configuration, tests, verification policy, or a diff with unclear behavioral impact | Full validation.                                                                                          |

A relay setup guide can take the focused path when its commands use existing
options. An edit to the relay itself, an installed workflow that changes retry
behavior, or a change to which tests CI runs takes the full path. See the
[CI classification](../specs/testing.md#required-validation-budget) for
the additional hosted checks that a path may require.
For example, `MAP.md` triggers the hosted runtime matrix because its
navigation includes links covered by repository contract tests.

## Run focused documentation checks

Pass the affected paths to the existing format and lint commands and the link
checker. The example checks the two relay reference files from the checkout
root.

```sh
pnpm run format:markdown:check -- skills/issue-batch-coordination/references/github-push.md skills/issue-batch-coordination/references/github-push-relay-usage.md
pnpm run lint:markdown -- skills/issue-batch-coordination/references/github-push.md skills/issue-batch-coordination/references/github-push-relay-usage.md
node scripts/check-doc-links.mjs skills/issue-batch-coordination/references/github-push.md skills/issue-batch-coordination/references/github-push-relay-usage.md
```

Preview the affected Markdown. For installed skill prose, prepare the runtime,
render the targets, and inspect the affected files under `generated/claude`
and `generated/codex`.

```sh
pnpm run build:runtime
node dist/cli/source.js render
```

Check changed command examples against their actual options, inputs, outputs,
and exit status. For a Windows relay example, use an isolated state directory
and loopback port to check the documented `serve --port`, listener check, and
`status` sequence.

## Run targeted and full tests

During implementation, run the smallest selection that exercises the changed
boundary. Prepare the runtime once before invoking the test supervisor directly.
The following example runs the terminal-advance and recovery test files.

```sh
pnpm run test:prepare-runtime
node scripts/run-vitest.mjs run src/runtime/pr-review-leases-terminal-advance.test.ts src/skill-scripts/pr-review-prior-thread-artifacts.integration.test.ts
```

When publication requires full local validation, use `pnpm run check`. For
final test verification, use the applicable commands from the
[CI workflow](../../.github/workflows/ci.yml) with the same runner OS, resolved
Node version from the CI job, test selection, shards, and parallel settings.
Use [`.nvmrc`](../../.nvmrc) for ordinary local checks. Record any CI
environment that you cannot reproduce locally as a verification gap.
Confirm that PowerShell and Git Bash resolve the same Node version for shell-backed
tests. Make the Unix helpers those tests spawn available on the Windows
`PATH` as well. For the FIFO cases, confirm that `Get-Command mkfifo` resolves
the Git for Windows executable from PowerShell.

### Diagnose failures involving shared resources

If a timeout or another failure may depend on concurrent work, record the
original failure and rerun the failing case or file with the existing
timeout. Check the shared resource that could explain the difference, such as
a temporary directory, port, file lock, or process-global state. If needed,
add only the files suspected of interacting and compare their execution with
and without file parallelism. Use `--no-file-parallelism` with that selection
for the serial comparison.

Use `pnpm run check --no-file-parallelism` for whole-suite diagnosis only when
the affected selection is difficult to narrow. Keep serial diagnostic
results with the original failure and label them separately from final
verification.

## Put assertions at the owning boundary

Use the [test ownership guidance](implementation-proportionality.md#test-ownership-boundary)
to select the smallest test that proves the changed behavior. For PR-review
recovery and terminal advancement, supply controlled Git responses and assert
the command, its inputs, and DevCanon's decisions. Use real files to check the
lease, receipt, archive, and retained evidence. Trigger races at the operation
that exposes them so the test can verify which evidence survives.

Test a public wrapper for the inputs it forwards, the runtime it selects, and
the output and exit status it reports. Seed a fixture directly when an earlier
test already proves how that fixture's state is produced.

When reducing an existing suite, trace each assertion to the decision, effect,
or recovery guarantee it covers. If several cases reach the same external
boundary, keep a representative case there and exercise the remaining
variations at the owner of the decision. A fixture should expose the response
the code actually receives, including refusal, partial effects, or a changed
observation on retry. Assert the next action and the state the caller can
observe.

### Command and process boundaries

For a runtime that calls another command, control the response at the process
boundary. Assert the executable or helper, arguments, working directory,
relevant environment, and input. Supply the output, exit status, or failure
needed to exercise DevCanon's decision. Keep the code that interprets those
results under test. For example, emit a stdin error followed by a child exit
to check that findings rebinding reports the publisher's final refusal.

Use real processes for behavior that crosses an operating-system boundary,
such as launcher resolution, environment forwarding, actual pipe or signal
semantics, and process-tree cleanup. Exercise a shell-owned command through
its public entry point when the shell implements the behavior. Keep the
filesystem real when the assertion depends on physical identity, atomic
publication, or retained evidence.

### Git cleanup and evidence retirement

Evidence retirement tests use controlled Git responses for registration, HEAD,
checkout, tracking, and diff inspection. The runtime still reads and writes
real receipts, reservations, archive files, and evidence. Tests interrupt a
specific file operation to verify what survives and what a retry may remove.

Cleanup policy tests supply registration, branch, ancestry, status, or
inspection results and assert the selected commands and follow-up effects.
Examples include a checkout dirtying between inspections, a detached
registration after branch custody was established, an unavailable directory
ancestor, and a branch deletion that fails while another target succeeds.
For a command that rejects a target, assert the reason and that the removal
operation was never requested.

Keep real Git when the assertion observes a compatibility or side-effect
contract between DevCanon and Git. One representative case can cover that
boundary for several policy tests. For example, a real removal proves that
DevCanon's command removes the intended checkout and ref. A controlled
ref-deletion failure proves that retrying preserves the removal outcome and
retries only the expected ref. Reuse the same boundary coverage when varying
submodule custody or historical lease state.

| Contract                                      | Why the test uses Git                                                                                                                                                                                                                                                                                                                                                           |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Linked worktree and nested repository removal | DevCanon must use Git's on-disk registration and checkout-private submodule administration correctly. Representative integration cases check the selected directory and registration disappear, the unrelated checkout and shared administration remain, and existing ignore rules and reflog-only local work are visible to the inspection commands.                           |
| Raw squash equivalence                        | Real Git produces the raw patches and their stable patch IDs. Tests check matching outside the buffered size limit and verify that disabling text conversion prevents a false match. Separate failure tests use controlled streams and close events to deliver a matching ID, fail one child, and verify that the inspection waits for the other child before refusing removal. |
| Targeted preview and removal                  | The integration case compares the actual index bytes, refs, and registrations across preview and verifies that execution removes only the authorized local resources. The ref-only retry uses a controlled deletion failure and asserts the exact compare-and-delete arguments.                                                                                                 |
| Promisor object lookup                        | A filtered clone and a positive-control lookup establish that a missing object can fetch on demand. The cleanup test verifies that DevCanon's no-lazy-fetch invocation leaves the object pack inventory unchanged.                                                                                                                                                              |

### PR-review contracts

| Boundary                                | Keep these assertions                                                                                                                                                                                                                    |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Provider capture and scope validation   | The accepted repository, PR, base and head match the capture. Reject stale or malformed capture, preserve an existing target, and release only owned scratch.                                                                            |
| Preparation recovery and discovery      | Only eligible failed preparations can resume. Incorrect identity, missing evidence, unmanaged files, or semantic changes hold the lease. A successful recovery archives the original bytes and preserves evidence custody.               |
| Retirement and reconciliation           | Registration and ownership bind to the current attempt. Conflict, partial effects, and retry preserve receipts and unrelated files. Current-receipt and guarded-snapshot adapters each prove their distinct authorization path.          |
| Findings rebinding                      | Presentation edits leave raw findings intact. The publisher receives the correct input and target. The result records the new digest and invalidates the preview. Failure and replay preserve the publication guard and evidence.        |
| Preview, approval, and result authority | Preview and payload handle presentation separately from raw approval evidence. Result validation owns digest, reviewed head and artifact identity checks. Approved payload handling owns the exact frozen bytes and their authorization. |

Run a public shell adapter where argument forwarding, installed layout, exit
status, or the process boundary is under test. Exercise malformed data, state
transitions, and refusal permutations directly against their runtime owner.
For Git-backed inputs, model the command results used by DevCanon, including
an immutable source blob when a renderer reads reviewed content. Use real
filesystem entries for symlinks, atomic publication, and custody checks.

## Record verification for review

Record the candidate commit, selected route, exact commands, elapsed time,
results, and any gaps. For focused documentation checks, name the render targets
and changed command examples exercised.

For a test-cost change, measure both versions with the same CI runner OS,
Node version, test selection, shards, and parallel settings. Record the
checks that moved, the representative integration cases that remain, and the
outcomes of both runs. If CI conditions are unavailable locally, identify the
difference and label the timings as local observations. Report file-level
timings and elapsed run time with their scope. A sum from separate runs can
describe the selected files. Use a complete run to report the elapsed time
of the whole suite.

In review, check that controlled responses still exercise the owning code and
that a refusal proves both its reason and which effects were withheld. Check
that retries still exercise the transition from partial effects to a verified
result. After fixing a finding, repeat its focused check and have the reviewer
verify the updated evidence. Follow the
[publication prerequisites](pr-guideline.md#publication-state) for independent
review and the evidence expected before opening a PR.
