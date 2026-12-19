import {
  assertGeneratedMutationReservations,
  assertRuntimeRepairReservations,
  foreignReservations,
  linkedOutputs,
} from "../../install/generated-reservations.js";
import { validateRenderManifest } from "../../install/manifest-identity.js";
import { loadManifest } from "../../install/manifest.js";
import { renderAll, selectedCleanupRoots } from "../../render/pipeline.js";
import type { AcceptedProvider } from "../../runtime-build/provider.js";
import { getLogger } from "../../utils/output.js";
import { loadTargetConfig } from "./target.js";

interface RenderOptions {
  target?: string;
}

export async function renderAction(
  options: RenderOptions,
  command: { parent?: { opts(): Record<string, unknown> } },
  provider: AcceptedProvider | (() => Promise<AcceptedProvider>),
): Promise<void> {
  const logger = getLogger();
  const globalOpts = command.parent?.opts() ?? {};
  const { config, strict, target } = await loadTargetConfig(
    globalOpts,
    options.target,
  );
  const acceptedProvider =
    typeof provider === "function" ? await provider() : provider;

  const { manifest, records } = validateRenderManifest(
    await loadManifest(config.manifest.path),
    config,
  );
  const reservations = manifest.records.flatMap((record, i) =>
    records[i].ownership === "foreign" ? foreignReservations(record) : [record],
  );
  assertGeneratedMutationReservations(
    reservations,
    selectedCleanupRoots(config, target),
    config,
    "Managed installation",
  );
  const { outputs } = await renderAll(
    config,
    acceptedProvider,
    true,
    strict,
    target,
    {
      beforeSourceRepair: (runtime) =>
        assertRuntimeRepairReservations(runtime, manifest.records, config),
      linkedOutputs: linkedOutputs(manifest.records),
    },
  );

  const agentOutputs = outputs.filter((o) => o.type === "agent");
  const skillOutputs = outputs.filter((o) => o.type === "skill");

  logger.info(
    `Rendered ${agentOutputs.length} agent(s) and tracked ${skillOutputs.length} skill(s).`,
  );

  for (const output of agentOutputs) {
    logger.info(
      `  ${output.target}/agents/${output.name} -> ${output.generatedPath}`,
    );
  }

  if (globalOpts.json) {
    logger.json({
      agents: agentOutputs.map((o) => ({
        target: o.target,
        name: o.name,
        generatedPath: o.generatedPath,
      })),
      skills: skillOutputs.map((o) => ({
        target: o.target,
        name: o.name,
      })),
    });
  }
}
