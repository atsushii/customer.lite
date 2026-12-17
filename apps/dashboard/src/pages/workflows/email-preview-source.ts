// SPDX-License-Identifier: AGPL-3.0-only
import { useMemo } from "react";
import { refusalOf } from "../../project/project-client";
import { useProjectClient } from "../../project/project-read";
import { readRefusal } from "../../project/refusals";
import type { EmailPreviewSource } from "../../workflows/nodes/contract";
import { useRereadAfterRefusal } from "../../workspaces/reread";
import { workspacesErrorCode } from "../../workspaces/workspaces-client";

/**
 * What the editor gives a send step's preview (ADR 0072): `emails.preview`, and the customer and
 * their events to fill it in from, read in the project being edited.
 */
export function useEmailPreviewSource(
  projectId: string,
  triggerEvent: string | null,
  savedVersion: number | null,
): EmailPreviewSource {
  const client = useProjectClient();
  const reread = useRereadAfterRefusal();
  return useMemo(() => {
    /** The call's answer; a refusal that may mean the user's access changed reads that again. */
    const reporting = async <T>(call: Promise<T>): Promise<T> => {
      try {
        return await call;
      } catch (error) {
        const code = workspacesErrorCode(error);
        if (code !== "not_found" && code !== "validation_error") reread(error);
        throw error;
      }
    };
    /** Null when the project has no such customer; any other failure is thrown. */
    const orNull = async <T>(call: Promise<T>): Promise<T | null> => {
      try {
        return await reporting(call);
      } catch (error) {
        const code = workspacesErrorCode(error);
        // An email the API takes for no address finds no one, as an unknown one does.
        if (code === "not_found" || code === "validation_error") return null;
        throw error;
      }
    };
    return {
      savedVersion,
      triggerEvent,
      preview: (input) =>
        reporting(
          client.previewEmail(
            projectId,
            savedVersion === null ? { ...input, includeLocations: true } : input,
          ),
        ),
      async findCustomer(idOrEmail) {
        const byId = await orNull(client.getCustomer(projectId, idOrEmail));
        if (byId !== null || !idOrEmail.includes("@")) return byId;
        return orNull(client.getCustomerByEmail(projectId, idOrEmail));
      },
      async triggerEvents(customerId, signal) {
        if (triggerEvent === null) return [];
        let cursor: string | undefined;
        do {
          const page = await reporting(client.listEvents(projectId, { customerId, cursor }));
          const matches = page.items.filter((event) => event.name === triggerEvent);
          if (matches.length > 0) return matches;
          cursor = page.nextCursor ?? undefined;
        } while (cursor !== undefined && !signal.aborted);
        return [];
      },
      failureWords(error) {
        const code = workspacesErrorCode(error);
        if (code === "not_found") return "That customer or event is no longer in this project.";
        if (code === "validation_error") {
          const refusal = refusalOf(error);
          const issue = refusal?.issues?.[0];
          return `The server refused the preview: ${issue === undefined ? (refusal?.message ?? "it is not valid") : `${issue.path}: ${issue.message}`}.`;
        }
        return readRefusal(code);
      },
    };
  }, [client, reread, projectId, triggerEvent, savedVersion]);
}
