// SPDX-License-Identifier: AGPL-3.0-only
import { createProvisioningRunnerDO } from "./provisioning";
import { createProjectDO, createWorker, systemClock } from "./worker";

export { createProjectDO, createWorker, systemClock, type WorkerOptions } from "./worker";
export { ConfigurationError, isCloudMode } from "@customer-lite/composition";
export { wakeWaitingProjectFor } from "./send-budget";
export { createProvisioningRunnerDO, type ProvisioningRunnerOptions } from "./provisioning";
export { PROVISIONING_BACKSTOP_CRON } from "@customer-lite/composition";
export type { WorkerEnv } from "./env";

export const ProjectDO = createProjectDO({ clock: systemClock });
// The runner of each provider Region (ADR 0039); bound only where sending domains are provisioned.
export const ProvisioningRunnerDO = createProvisioningRunnerDO({ clock: systemClock });
export default createWorker({ clock: systemClock });
