import { uninstall } from "../../install/uninstall.js";
import type { UninstallOptions } from "../../models/types.js";
import { getLogger } from "../../utils/output.js";
import { loadTargetConfig } from "./target.js";

interface UninstallCommandOptions {
  target?: string;
  dryRun?: boolean;
}

export async function uninstallAction(
  options: UninstallCommandOptions,
  command: { parent?: { opts(): Record<string, unknown> } },
): Promise<void> {
  const logger = getLogger();
  const globalOpts = command.parent?.opts() ?? {};

  const { config, target } = await loadTargetConfig(globalOpts, options.target);

  const uninstallOptions: UninstallOptions = {
    target,
    dryRun: options.dryRun ?? false,
  };

  const result = await uninstall(config, uninstallOptions);

  if (!uninstallOptions.dryRun) {
    logger.info(`\nUninstall complete: ${result.removed} removed`);

    if (result.errors.length > 0) {
      for (const err of result.errors) {
        logger.error(`  Error: ${err}`);
      }
      process.exitCode = 1;
    }
  }

  if (globalOpts.json) {
    logger.json(result);
  }
}
