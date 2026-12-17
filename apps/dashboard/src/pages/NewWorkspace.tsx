// SPDX-License-Identifier: AGPL-3.0-only
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "react-router";
import { sellsPlans } from "../billing/billing-client";
import { useBillingClient } from "../billing/context";
import { ErrorState, LoadingState } from "../ui/states";
import { PageHeader, Panel } from "../ui/layout";
import { AuthorText } from "../workflows/AuthorText";
import { CreateWorkspaceForm } from "../workspaces/CreateWorkspaceForm";
import { useCurrentWorkspace, useWorkspacesClient } from "../workspaces/current-workspace";
import { SESSION_ENDED, useRereadAfterRefusal } from "../workspaces/reread";
import {
  isAnswered,
  organizationOf,
  SERVER_BUSY,
  workspacesErrorCode,
  type Organization,
} from "../workspaces/workspaces-client";

function failureMessage(error: unknown): string {
  const code = workspacesErrorCode(error);
  if (code === "unauthorized") return SESSION_ENDED;
  if (code === "temporarily_unavailable") return SERVER_BUSY;
  return isAnswered(error)
    ? "The server could not answer. Try again in a minute."
    : "The dashboard could not reach the server.";
}

type OrganizationRead =
  | { status: "loading" }
  | { status: "error"; message: string }
  | {
      status: "ready";
      /** The organizations the user administers, which a workspace can join. */
      organizations: Organization[];
      /** The one chosen to start with: the current workspace's, else none (a new organization). */
      initial: string | undefined;
      /** Whether the installation sells plans, so a new organization must subscribe. */
      plansSold: boolean;
    };

/**
 * A new workspace, in an organization the user administers, sharing its plan, or in a new
 * organization billed on its own (ADR 0068). The current workspace's organization is chosen to
 * start with when the user administers it. Nothing is created until the organizations, and
 * whether plans are sold, are read, so a failed read never creates the workspace elsewhere or
 * hides that a new organization must subscribe.
 */
export function NewWorkspace() {
  const navigate = useNavigate();
  const client = useWorkspacesClient();
  const billing = useBillingClient();
  const current = useCurrentWorkspace();
  const reread = useRereadAfterRefusal();
  const [read, setRead] = useState<OrganizationRead>({ status: "loading" });
  // Only the latest read lands: one for a workspace since left is dropped.
  const generation = useRef(0);

  const load = useCallback(async () => {
    const started = ++generation.current;
    const settle = (next: OrganizationRead) => {
      if (started === generation.current) setRead(next);
    };
    settle({ status: "loading" });
    try {
      const organizations = await client.listOrganizations();
      const initial = organizationOf(organizations, current.id)?.id;
      // Any organization the user administers answers whether the installation sells plans.
      const asked = initial ?? organizations[0]?.id;
      settle({
        status: "ready",
        organizations,
        initial,
        plansSold: asked === undefined ? false : await sellsPlans(billing, asked),
      });
    } catch (error) {
      settle({ status: "error", message: failureMessage(error) });
      reread(error, (update) =>
        setRead((shown) =>
          shown.status === "error"
            ? { ...shown, message: update(shown.message) ?? shown.message }
            : shown,
        ),
      );
    }
  }, [client, billing, current.id, reread]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <>
      <PageHeader
        title="New workspace"
        description="A separate sending setup, team, and set of workflows. You are its admin."
      />
      <Panel title="Workspace">
        {read.status === "loading" ? (
          <LoadingState label="Loading your organization" />
        ) : read.status === "error" ? (
          <ErrorState title="Could not load your organization" onRetry={() => void load()}>
            {read.message}
          </ErrorState>
        ) : (
          <ChooseAndCreate
            organizations={read.organizations}
            initial={read.initial}
            plansSold={read.plansSold}
            onCreated={() => navigate("/")}
          />
        )}
      </Panel>
    </>
  );
}

/** What joining an organization, or starting one, means for billing, where plans are sold or not. */
const HINTS = {
  join: {
    sold: "Shares its plan, its emails each month, and its credits.",
    unsold: "Adds the workspace to this organization.",
  },
  start: {
    sold: "Billed on its own: you choose a plan for it before you use the workspace. Your other organizations' plans and credits do not cover it.",
    unsold: "Separate from your other organizations, with you as its admin.",
  },
} as const;

/**
 * The organization to put the workspace in, then its name. The chosen organization's ID, or
 * undefined for a new organization, as `workspaces.create` takes it.
 */
function ChooseAndCreate({
  organizations,
  initial,
  plansSold,
  onCreated,
}: {
  organizations: readonly Organization[];
  initial: string | undefined;
  plansSold: boolean;
  onCreated: () => void;
}) {
  const [chosen, setChosen] = useState(initial);
  const id = useId();
  const form = <CreateWorkspaceForm organizationId={chosen} onCreated={onCreated} />;
  if (organizations.length === 0) {
    return (
      <div className="stack">
        <p className="muted">It starts a new organization, with you as its admin.</p>
        {form}
      </div>
    );
  }
  const sold = plansSold ? "sold" : "unsold";
  const option = (
    key: string,
    organizationId: string | undefined,
    label: ReactNode,
    hint: string,
  ) => (
    <div className="choice" key={key}>
      <label className="check">
        <input
          type="radio"
          name={`${id}-organization`}
          checked={chosen === organizationId}
          aria-describedby={`${id}-${key}`}
          onChange={() => setChosen(organizationId)}
        />
        <span>{label}</span>
      </label>
      <p className="field-hint" id={`${id}-${key}`}>
        {hint}
      </p>
    </div>
  );
  return (
    <div className="stack">
      <fieldset className="field-set">
        <legend>Organization</legend>
        {organizations.map((organization) =>
          option(
            organization.id,
            organization.id,
            <AuthorText>{organization.name}</AuthorText>,
            HINTS.join[sold],
          ),
        )}
        {option("new", undefined, "New organization", HINTS.start[sold])}
      </fieldset>
      {form}
    </div>
  );
}
