// SPDX-License-Identifier: AGPL-3.0-only
import type {
  ApiAccessEntitlement,
  ApiAccessOutcome,
  OrganizationApiAccessOutcome,
} from "../extensions/api-access";
import { logError } from "../log";

/**
 * The entitlement's answer (ADR 0076), or `unavailable` when it throws (logged): every caller
 * refuses then, so no key or grant is used while the entitlement cannot be read.
 */
export async function checkApiAccess(
  entitlement: ApiAccessEntitlement,
  workspaceId: string,
  now: number,
): Promise<ApiAccessOutcome | { outcome: "unavailable" }> {
  try {
    return await entitlement.check(workspaceId, now);
  } catch (error) {
    logError(`checking the API access of workspace ${workspaceId} threw`, error);
    return { outcome: "unavailable" };
  }
}

/**
 * The entitlement's answer of an organization (ADR 0076, amendment of 2026-12-06), or
 * `unavailable` when it throws (logged): the caller refuses then, so no credit pack is sold while
 * the paid period cannot be read.
 */
export async function checkOrganizationApiAccess(
  entitlement: ApiAccessEntitlement,
  organizationId: string,
  now: number,
): Promise<OrganizationApiAccessOutcome | { outcome: "unavailable" }> {
  try {
    return await entitlement.checkOrganization(organizationId, now);
  } catch (error) {
    logError(`checking the paid period of organization ${organizationId} threw`, error);
    return { outcome: "unavailable" };
  }
}
