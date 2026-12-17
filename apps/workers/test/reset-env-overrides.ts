// SPDX-License-Identifier: AGPL-3.0-only
// Runs after every test: settings one test layers over the bindings never leak into the next.
import { afterEach } from "vitest";
import { resetEnvOverrides } from "./worker";

afterEach(resetEnvOverrides);
