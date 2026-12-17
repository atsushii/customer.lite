// SPDX-License-Identifier: AGPL-3.0-only
import type { ProjectClient } from "./project-client";

/** Events are returned newest first. Keep only the timestamp needed on summary pages. */
export async function latestEventAt(
  client: ProjectClient,
  projectId: string,
): Promise<number | null> {
  const { items } = await client.listEvents(projectId, { limit: 1 });
  return items[0]?.receivedAt ?? null;
}
