// SPDX-License-Identifier: AGPL-3.0-only
import { describeFrozenClickToken } from "@customer-lite/testing-contracts";

// The Node target's runtime, until `apps/node` exists: the tracker and the delivery consumer
// there sign and verify click tokens exactly as workerd does (#144).
describeFrozenClickToken("Node");
