// SPDX-License-Identifier: AGPL-3.0-only
// The image's HEALTHCHECK command: `node healthcheck.js`, exit 0 when healthy (ADR 0079, decision 24).
import { healthy } from "./healthcheck";

process.exit((await healthy()) ? 0 : 1);
