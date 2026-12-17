// SPDX-License-Identifier: AGPL-3.0-only
import type { ReactNode } from "react";
import { Link } from "react-router";
import { useSession } from "../auth/session";
import type { Change, ChangesPage } from "../project/project-client";
import { useProjectRead } from "../project/project-read";
import { readRefusal } from "../project/refusals";
import { Button } from "../ui/Button";
import { formatDateTime } from "../ui/format";
import { roleWords } from "../ui/roles";
import { AuthorText } from "../workflows";
import { useCurrentWorkspace, useWorkspacesClient } from "../workspaces/current-workspace";
import { keyLabel } from "./api-keys/key-label";
import type { WorkflowNames } from "./OverviewSending";
import { workflowPath } from "./workflows/paths";

/** How many of the newest changes the Overview lists. */
const RECENT = 10;

/** Who the listed changes name, beyond the person signed in. */
interface People {
  /** The signed-in user's ID. */
  me: string | null;
  /** Each member's address by user ID. */
  members: ReadonlyMap<string, string>;
  /** Each key's label by ID, from the Overview's read, to an admin; null to a member. */
  keys: ReadonlyMap<string, string> | null;
}

interface RecentChangesRead {
  page: ChangesPage;
  members: People["members"];
}

/**
 * The Overview's Recent changes (ADR 0057): the project's newest changes from `changes.list`, each
 * saying who made it, what it changed with a link to it, and when. The members are read with the
 * changes, whoever they name, so a user missing from them is truly a former member; a failed
 * read of them fails the section, since naming a member a former one would be false. Keys are
 * named from the Overview's read (`keyLabels`, an admin's), as workflows are from `names`. A
 * failure is a polite status with its own Try again, as Sending's is: Needs attention has the
 * page's one alert.
 */
export function RecentChanges({
  names,
  keyLabels,
}: {
  names: WorkflowNames;
  keyLabels: ReadonlyMap<string, string> | null | "loading";
}) {
  const { id: workspaceId, role } = useCurrentWorkspace();
  const workspaces = useWorkspacesClient();
  const { state: session } = useSession();
  const me = session.status === "signed-in" ? session.session.user.id : null;
  const { state, reload } = useProjectRead(
    `changes:${role}`,
    async (client, projectId): Promise<RecentChangesRead> => {
      const [page, members] = await Promise.all([
        client.listChanges(projectId, RECENT),
        workspaces.listMembers(workspaceId),
      ]);
      return { page, members: new Map(members.map((member) => [member.userId, member.email])) };
    },
  );
  const loading = (
    <p className="muted" role="status">
      Loading the recent changes…
    </p>
  );
  switch (state.status) {
    case "loading":
      return loading;
    case "error":
      return (
        <div className="stack-tight">
          <p className="muted" role="status">
            {`Could not read the recent changes. ${readRefusal(state.code)}`}
          </p>
          <div>
            <Button onClick={reload}>Try again</Button>
          </div>
        </div>
      );
    case "no-project":
      return <p className="muted">No project yet, so there are no changes to show.</p>;
    case "ready":
      // As Sending: the names and keys come with the changes, so a workflow is never named by its
      // ID, nor a key called an API key, and then renamed.
      return names === "loading" || keyLabels === "loading" ? (
        loading
      ) : (
        <ChangeList
          page={state.data.page}
          people={{ me, members: state.data.members, keys: keyLabels }}
          names={names === null ? new Map() : names}
        />
      );
  }
}

function ChangeList({
  page,
  people,
  names,
}: {
  page: ChangesPage;
  people: People;
  names: ReadonlyMap<string, string>;
}) {
  const included = page.workspaceChanges === "included";
  const adminSees = included ? null : (
    <p className="muted">
      An admin also sees the project&apos;s API key changes and the workspace&apos;s member and
      invitation changes here.
    </p>
  );
  if (page.changes.length === 0) {
    return (
      <div className="stack-tight">
        <p className="muted">
          {page.nextCursor === null
            ? `No changes yet. Each version saved, approval requested or declined, version made live and change of tracking is listed here with who made it, whether a person, their assistant, an API key or an approver${included ? ", and so is each API key created or revoked and each member added, given another role or removed, and each invitation sent, revoked or accepted" : ""}. Changes made before they were first recorded are not listed.`
            : "The newest changes cannot be shown here."}
        </p>
        {adminSees}
      </div>
    );
  }
  return (
    <div className="stack-tight">
      <ul className="ruled-list change-list" aria-label="Recent changes">
        {page.changes.map((change) => (
          <li key={change.id} className="change-row">
            <p className="change-what">
              <Who by={change.by} people={people} />{" "}
              <What change={change} people={people} names={names} />
            </p>
            <time className="change-when muted" dateTime={new Date(change.createdAt).toISOString()}>
              {formatDateTime(change.createdAt)}
            </time>
          </li>
        ))}
      </ul>
      {page.nextCursor === null ? null : (
        <p className="muted">Only the newest changes are shown.</p>
      )}
      {adminSees}
    </div>
  );
}

/** A user later in a sentence: "you", their address, or a former member. */
function person(userId: string, people: People): ReactNode {
  if (userId === people.me) return "you";
  const address = people.members.get(userId);
  return address === undefined ? "a former member" : <AuthorText>{address}</AuthorText>;
}

/** Who made a change, as the subject of its sentence: never by an ID alone. */
function Who({ by, people }: { by: Change["by"]; people: People }) {
  switch (by.kind) {
    case "user": {
      // At the start of the sentence; an address keeps its own case.
      const who = person(by.id, people);
      return typeof who === "string" ? who[0]!.toUpperCase() + who.slice(1) : who;
    }
    case "grant":
      return by.userId === people.me ? (
        "Your assistant connection"
      ) : (
        <>An assistant connection of {person(by.userId, people)}</>
      );
    case "project_key": {
      const label = people.keys?.get(by.id);
      return label === undefined ? (
        "An API key"
      ) : (
        <>
          API key <span className="mono">{label}</span>
        </>
      );
    }
    case "approver":
      return "An approver";
    default:
      // A principal this dashboard does not know, such as one a newer server records.
      return "Someone this page cannot name";
  }
}

/** A workflow, linking to its page: by its name, or by its ID when the Overview could not name it. */
function WorkflowLink({ id, names }: { id: string; names: ReadonlyMap<string, string> }) {
  const name = names.get(id);
  return (
    <Link className="workflow-name" to={workflowPath(id)}>
      {name === undefined ? <AuthorText mono>{id}</AuthorText> : <AuthorText>{name}</AuthorText>}
    </Link>
  );
}

/**
 * The member a change changed, linking to Members: "yourself" when the person signed in changed
 * their own membership in their session.
 */
function MemberLink({ change, people }: { change: Change & { userId: string }; people: People }) {
  const self =
    change.by.kind === "user" && change.by.id === people.me && change.userId === people.me;
  return <Link to="/settings/members">{self ? "yourself" : person(change.userId, people)}</Link>;
}

/** "an invitation", linking to Members, where pending invitations are listed. */
function InvitationsLink() {
  return <Link to="/settings/members">an invitation</Link>;
}

/**
 * The settings a change of a workflow's tracking left, not which of them it changed, with the
 * workflow last so no punctuation follows a tinted name. True follows the project's settings,
 * which may be off (ADR 0046).
 */
function workflowTrackingChange({ opens, clicks }: { opens: boolean; clicks: boolean }): string {
  if (opens === clicks) {
    return opens ? "set opens and clicks to follow the project" : "set opens and clicks off";
  }
  return opens
    ? "set opens to follow the project and clicks off"
    : "set opens off and clicks to follow the project";
}

const onOff = (on: boolean) => (on ? "on" : "off");
const ENDPOINT_SETTING_WORDS = {
  name: "name",
  url: "URL",
  eventTypes: "event types",
  frequency: "frequency",
  enabled: "on/off setting",
} as const;

/** "a", "a and b", "a, b, and c". */
function wordList(words: readonly string[]): string {
  if (words.length <= 2) return words.join(" and ");
  return `${words.slice(0, -1).join(", ")}, and ${words.at(-1)}`;
}

const inPlaceOf = (before: number | null) => (before === null ? null : ` in place of v${before}`);

/**
 * What a change did, after who made it, with a link to what it changed. Nothing follows a tinted
 * name but a space: punctuation after its tint would read as a space before it.
 */
function What({
  change,
  people,
  names,
}: {
  change: Change;
  people: People;
  names: ReadonlyMap<string, string>;
}) {
  switch (change.kind) {
    case "version_saved":
      return (
        <>
          saved v{change.version} of <WorkflowLink id={change.workflowId} names={names} />
        </>
      );
    case "approval_requested":
      return (
        <>
          requested approval for v{change.version} of{" "}
          <WorkflowLink id={change.workflowId} names={names} />
        </>
      );
    case "activated":
      return (
        <>
          activated v{change.liveVersionAfter} of{" "}
          <WorkflowLink id={change.workflowId} names={names} />
          {inPlaceOf(change.liveVersionBefore)}
        </>
      );
    case "published":
      return (
        <>
          made v{change.liveVersionAfter} of <WorkflowLink id={change.workflowId} names={names} />{" "}
          live{inPlaceOf(change.liveVersionBefore)}
        </>
      );
    case "approval_declined":
      return (
        <>
          declined v{change.version} of <WorkflowLink id={change.workflowId} names={names} />
        </>
      );
    case "stopped":
      return (
        <>
          stopped <WorkflowLink id={change.workflowId} names={names} />
        </>
      );
    case "paused":
    case "resumed":
      // All of the project's sending has no page of its own to link to yet.
      return change.workflowId === null ? (
        `${change.kind === "paused" ? "paused" : "resumed"} all sending`
      ) : (
        <>
          {change.kind === "paused" ? "paused" : "resumed"} sending of{" "}
          <WorkflowLink id={change.workflowId} names={names} />
        </>
      );
    case "tracking_changed": {
      // The change holds the settings after it, not which of them it changed. A workflow's
      // true follows the project's settings, which may be off (ADR 0046), so it never reads as on.
      if (change.workflowId === null) {
        const settings = `opens ${onOff(change.tracking.opens)}, clicks ${onOff(change.tracking.clicks)}`;
        return (
          <>
            set <Link to="/settings/tracking">tracking</Link> to {settings}
          </>
        );
      }
      return (
        <>
          {workflowTrackingChange(change.tracking)} for{" "}
          <WorkflowLink id={change.workflowId} names={names} />
        </>
      );
    }
    case "api_key_created":
    case "api_key_revoked":
      return (
        <>
          {change.kind === "api_key_created" ? "created" : "revoked"} API key{" "}
          <Link className="mono" to="/settings/api-keys">
            {keyLabel(change)}
          </Link>
        </>
      );
    case "member_added":
      return (
        <>
          added <MemberLink change={change} people={people} /> as {roleWords(change.role)}
        </>
      );
    case "member_role_changed":
      return (
        <>
          made <MemberLink change={change} people={people} /> {roleWords(change.role)}
        </>
      );
    case "member_removed":
      return (
        <>
          removed <MemberLink change={change} people={people} />
        </>
      );
    // An invitation's change (ADR 0070) keeps no address, so it names none; who accepted is the
    // sentence's subject.
    case "invitation_issued":
      return (
        <>
          sent <InvitationsLink /> to join as {roleWords(change.role)}
        </>
      );
    case "invitation_revoked":
      return (
        <>
          revoked <InvitationsLink />
        </>
      );
    case "invitation_accepted":
      return (
        <>
          accepted <InvitationsLink /> and joined as {roleWords(change.role)}
        </>
      );
    case "send_approval_setting_changed":
      return (
        <>
          turned {onOff(change.required)} <Link to="/settings/sending">send approval</Link>
        </>
      );
    // A webhook endpoint's change (ADR 0059): by its ID and the names of the settings it changed,
    // which is all the record keeps. The dashboard has no endpoint page yet, so nothing links.
    case "webhook_endpoint_created":
      return (
        <>
          created webhook endpoint <span className="mono">{change.webhookEndpointId}</span>
        </>
      );
    case "webhook_endpoint_updated":
      return (
        <>
          changed the {wordList(change.fields.map((field) => ENDPOINT_SETTING_WORDS[field]))} of
          webhook endpoint <span className="mono">{change.webhookEndpointId}</span>
        </>
      );
    case "webhook_endpoint_deleted":
      return (
        <>
          deleted webhook endpoint <span className="mono">{change.webhookEndpointId}</span>
        </>
      );
    case "webhook_endpoint_secret_rotated":
      return (
        <>
          rotated the signing secret of webhook endpoint{" "}
          <span className="mono">{change.webhookEndpointId}</span>
        </>
      );
    default:
      // A kind this dashboard does not know, such as one a newer server records.
      return "made a change this page cannot show";
  }
}
