# DevCanon workspace for Paseo changelog

The extension uses its own package version and annotated Git tags named
`paseo-workspace-v<version>`. Each published tag identifies a fixed revision
of the extension under `extensions/paseo-workspace`.

## 0.2.0

- Return to the existing Issue owner and request a separate task with an
  Issue number and assignment in its visible title when needed.
- Preview, select and confirm released cleanup targets in the project or Issue
  screen. Read per-resource outcomes and open the coordinator for exceptions.
- Direct cleanup requires host-private release records and a DevCanon Git
  helper supporting `--expected-registration`. Existing project settings carry
  forward. Hosts without cleanup authority show a hold.

## 0.1.1

- Published tagged installation and in-place version switching instructions
  for Paseo 0.18.2. Operators can install a specific release, roll back, and
  return to it using the same plugin ID and host settings.
- This packaging release retains the 0.1.0 runtime and settings format.

## 0.1.0

- Baseline from the deployed project overview. Includes issue and owner
  navigation, coordination-ledger evidence, and separate handling of product
  questions and execution permissions.
