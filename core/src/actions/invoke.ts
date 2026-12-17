// SPDX-License-Identifier: AGPL-3.0-only
import type { z } from "zod";
import {
  actorScopeOf,
  GRANT_SCOPES_OF_ROLE,
  organizationScopeOfUser,
  projectScopeOfGrant,
  projectScopeOfUser,
  workspaceScopeOfGrant,
  workspaceScopeOfProjectKey,
  workspaceScopeOfUser,
  type ApiCaller,
  type ApiScope,
  type Credential,
  type GrantCaller,
  type SelectionRefusal,
  type UserCaller,
} from "../auth";
import type { WorkspaceRole } from "../records";
import { runConfirmed } from "./confirm";
import { unknownFieldMessage } from "./unknown-fields";
import {
  ActionError,
  assertDeclarationAllowed,
  callerRequirements,
  ENDPOINT_ONLY_COMMANDS,
  MissingScopeError,
  SELECTIONS,
  requireApiAccess,
  type ActionDeps,
  type AllowedPrincipal,
  type ApiAction,
  type ActingCaller,
  type ActorActingCaller,
  type ApiActionContext,
  type ProjectActingCaller,
  type ApiActionDeps,
  type ApiActionOf,
  type ApiTarget,
  type CredentialOf,
  type Selection,
} from "./define";

/** A project action, whichever principals it declares. */
type ProjectAction = Extract<ApiAction, { target: "project" }>;

const endpointOnly: ReadonlySet<string> = new Set(ENDPOINT_ONLY_COMMANDS);

/** The executor an `api` action runs with: it refuses the endpoint-only commands, whatever the handler's types say. */
function apiActionDeps(deps: ActionDeps): ApiActionDeps {
  return {
    ...deps,
    executor: {
      execute(scope, command, input) {
        if (endpointOnly.has(command)) {
          throw new Error(`the ${command} command cannot run from an api action`);
        }
        return deps.executor.execute(scope, command, input);
      },
    },
  };
}

/** How a `forbidden` message names the credential a caller presented (ADR 0051). */
const CREDENTIAL_NOUNS: Record<Credential, string> = {
  api_key: "an API key",
  session: "a session",
  oauth_grant: "an OAuth grant",
};

/** The refusal of a credential an action does not admit, naming what it needs and what came. */
function notAdmitted(needed: "session" | "api_key", presented: Credential): ActionError {
  const noun = needed === "session" ? "a signed-in user's session" : "a project API key";
  return new ActionError(
    "forbidden",
    `this action needs ${noun}, not ${CREDENTIAL_NOUNS[presented]}`,
  );
}

/**
 * The caller, once the action's caller requirements admit the credential that
 * authenticated it, typed as a caller of that credential; otherwise
 * `forbidden`. This is the one gate on who may call an action.
 */
function admit<A extends ApiAction>(
  action: A,
  caller: ApiCaller,
): Extract<ApiCaller, { credential: CredentialOf<A["principal"]> }> {
  const { credentials } = callerRequirements(action);
  if (
    caller.credential === "api_key" &&
    action.target === "workspace" &&
    !credentials.includes("api_key") &&
    action.principal === "any"
  ) {
    // ADR 0041's `workspace` row: a key reaches its project's workspace only to read it.
    throw new ActionError(
      "forbidden",
      `a project API key may only read its workspace; this action needs a workspace ${action.role}'s session or MCP connection`,
    );
  }
  if (!credentials.includes(caller.credential)) {
    throw notAdmitted(credentials.includes("session") ? "session" : "api_key", caller.credential);
  }
  // The check above is exactly this type: `credentials` is `CredentialOf<A["principal"]>`.
  return caller as Extract<ApiCaller, { credential: CredentialOf<A["principal"]> }>;
}

/**
 * Validates the input against the action's input schema. A strict object's
 * unknown fields are one issue each, at the field's path.
 */
function validated(action: ApiAction, input: unknown): unknown {
  const parsed = action.input.safeParse(input);
  if (!parsed.success) {
    const issues = parsed.error.issues.flatMap((i) =>
      i.code === "unrecognized_keys"
        ? i.keys.map((key) => ({
            path: [...i.path, key].join("."),
            message: unknownFieldMessage(action, i.path.length === 0, key),
          }))
        : [{ path: i.path.join("."), message: i.message }],
    );
    throw new ActionError("validation_error", "invalid input", issues);
  }
  return parsed.data;
}

/** What a handler of an actor or workspace action learns of its session: its user, and how they signed in. */
const sessionCaller = (caller: UserCaller): ActorActingCaller => ({
  credential: "session",
  userId: caller.userId,
  signInMethod: caller.signInMethod,
});

/** Validates the input and runs the handler with the scope resolved for its target, for `acting`. */
async function run<T extends ApiTarget>(
  action: Pick<ApiActionOf<z.ZodType, z.ZodType, T>, "name" | "input" | "handler" | "startsSends">,
  scope: ApiActionContext<T>["scope"],
  deps: ActionDeps,
  input: unknown,
  acting: T extends "project" ? ProjectActingCaller : ActingCaller,
): Promise<unknown> {
  // Only `runProjectAction` may run an action that can start sends: here it would skip its confirmation.
  if (action.startsSends !== undefined) {
    throw new Error(`${action.name} can start sends and must run through runProjectAction`);
  }
  const parsed = validated(action as ApiAction, input);
  return action.handler(
    {
      scope,
      deps: apiActionDeps(deps),
      // `admit` checked the caller's credential against this action's principal, and a project
      // action's caller was resolved with its role.
      caller: acting as ApiActionContext<T>["caller"],
      confirmation: null,
    },
    parsed,
  );
}

/**
 * Runs a project action: one that can start sends through preview-then-confirm
 * for this caller's credential (ADR 0050), any other as `run` does.
 */
async function runProjectAction(
  action: ProjectAction,
  { scope, acting }: ResolvedProjectCaller,
  deps: ActionDeps,
  input: unknown,
  caller: ApiCaller,
): Promise<unknown> {
  const { startsSends } = action;
  if (startsSends === undefined) return run(action, scope, deps, input, acting);
  const parsed = validated(action as ApiAction, input) as Record<string, unknown>;
  const ctx = { scope, deps: apiActionDeps(deps), caller: acting };
  return runConfirmed({ ...action, startsSends }, ctx, caller, parsed);
}

/** The project a project action acts on, and who acts there with what they may do. */
interface ResolvedProjectCaller {
  scope: ApiActionContext<"project">["scope"];
  acting: ProjectActingCaller;
}

/**
 * A grant's permission for an action of API scope `scope` (ADR 0051), its user's current `role`
 * read first: a role too low is plain forbidden, which no reconnection can change; then the
 * grant's scopes, only those the current role may still give, so a demoted admin's grant keeps no
 * admin power. Answers the grant's scopes that role allows.
 */
function grantPermission(grant: GrantCaller, role: WorkspaceRole, scope: ApiScope): ApiScope[] {
  const allowed = GRANT_SCOPES_OF_ROLE[role];
  if (!allowed.includes(scope)) {
    throw new ActionError("forbidden", `the ${role} role does not allow the ${scope} scope`);
  }
  if (!grant.apiScopes.includes(scope)) throw new MissingScopeError(scope);
  return grant.apiScopes.filter((s) => allowed.includes(s));
}

/** The project a project action acts on, as this admitted caller's credential resolves it. */
async function projectScopeOf(
  action: ProjectAction,
  admitted: Extract<ApiCaller, { credential: CredentialOf<AllowedPrincipal<"project">> }>,
  deps: ActionDeps,
): Promise<ResolvedProjectCaller> {
  switch (admitted.credential) {
    case "api_key":
      // A session-only action declares no API scope; `admit` refused the key before this.
      // The types keep the guard: they do not tie this caller's credential to the action's principal.
      if (action.scope === null) throw notAdmitted("session", admitted.credential);
      if (!admitted.apiScopes.includes(action.scope)) {
        throw new ActionError(
          "forbidden",
          `this API key does not grant the ${action.scope} scope: a workspace admin creates a key with it under API keys in the dashboard`,
        );
      }
      return { scope: admitted.scope, acting: { credential: "api_key", keyId: admitted.keyId } };
    case "session": {
      const resolved = await projectScopeOfUser(deps.controlStore, admitted, action.role);
      if (!resolved.ok) throw selectionRefusal(resolved.reason, SELECTIONS.project, action.role);
      const { userId } = admitted;
      return {
        scope: resolved.scope,
        acting: { credential: "session", userId, role: resolved.role },
      };
    }
    case "oauth_grant": {
      // As for a key: a session-only action declares no scope, and `admit` refused the grant.
      if (action.scope === null) throw notAdmitted("session", admitted.credential);
      // Scope ∩ role (ADR 0051), both read on this request. The current role first, like a
      // session's: a role too low is plain forbidden, which no reconnection can change.
      const resolved = await projectScopeOfGrant(deps.controlStore, admitted, action.role);
      if (!resolved.ok) throw selectionRefusal(resolved.reason, SELECTIONS.project, action.role);
      const acting: ProjectActingCaller = {
        credential: "oauth_grant",
        grantId: admitted.grantId,
        userId: admitted.userId,
        role: resolved.role,
        permission: grantPermission(admitted, resolved.role, action.scope),
      };
      return { scope: resolved.scope, acting };
    }
    default:
      // With every admitted credential handled, the exhausted caller itself narrows to never.
      return unresolved(admitted);
  }
}

/** The refusal of a session whose selected project or workspace `core/auth` did not resolve. */
function selectionRefusal(
  reason: SelectionRefusal,
  { noun, header }: Selection,
  role: WorkspaceRole | null,
): ActionError {
  switch (reason) {
    case "not_selected":
      return new ActionError("validation_error", `the ${header} header is required`, [
        { path: header, message: "required" },
      ]);
    case "not_found":
      return new ActionError("not_found", `${noun} not found`);
    case "role_too_low":
      return new ActionError("forbidden", `this action needs the ${role ?? "admin"} role`);
  }
}

/**
 * A target, or a target and credential pair, that dispatch does not resolve.
 * Unreachable at run time, because `assertDeclarationAllowed` and `admit` run
 * first; at compile time it fails once `TARGET_RULES` allows a pair that no
 * branch below resolves.
 */
function unresolved(value: never): never {
  throw new Error(`no scope resolution for ${String(value)}`);
}

/**
 * Resolves what the action acts on, as `core/auth` resolves it for this caller
 * (ADR 0041), before the input is read, then runs it. A project action gets
 * the key's project, the project the session's header selects, or the
 * grant's project, by its scopes ∩ the user's current role; an actor
 * action, the session's user; a workspace action, the workspace the session's
 * header selects, or the workspace of the key's or grant's project (a key only for a `read`
 * action, a grant by its scopes ∩ the user's current role there); an organization action, the organization it selects, once the user is one of its
 * admins (ADR 0068). A session's selection holds only once the user's current
 * membership and role are confirmed. `admit` refuses a credential the action does not accept
 * first; then each target switches over the credentials it admits.
 */
async function runForCaller(
  action: ApiAction,
  caller: ApiCaller,
  deps: ActionDeps,
  input: unknown,
): Promise<unknown> {
  switch (action.target) {
    case "project": {
      const admitted = admit(action, caller);
      // Each credential only resolves the scope; every one then runs through
      // `runProjectAction`, so none bypasses the confirmation of ADR 0050.
      const resolved = await projectScopeOf(action, admitted, deps);
      // Once its scope and permission hold, a key or grant also needs API access to its
      // workspace (ADR 0076), before its input is read; a session never does.
      if (admitted.credential !== "session") {
        await requireApiAccess(deps, resolved.scope.workspaceId);
      }
      return runProjectAction(action, resolved, deps, input, admitted);
    }
    case "actor": {
      const admitted = admit(action, caller);
      switch (admitted.credential) {
        case "session":
          return run(action, actorScopeOf(admitted), deps, input, sessionCaller(admitted));
        default:
          return unresolved(admitted.credential);
      }
    }
    case "workspace": {
      const admitted = admit(action, caller);
      switch (admitted.credential) {
        case "session": {
          const resolved = await workspaceScopeOfUser(deps.controlStore, admitted, action.role);
          if (!resolved.ok) {
            throw selectionRefusal(resolved.reason, SELECTIONS.workspace, action.role);
          }
          return run(action, resolved.scope, deps, input, sessionCaller(admitted));
        }
        case "api_key": {
          // A session-only action declares no API scope, and `admit` refused the key before this.
          if (action.scope === null) throw notAdmitted("session", admitted.credential);
          // ADR 0041's `workspace` row: a key has no role, so it reaches its project's workspace
          // only in actions whose scope is `read`, whatever scopes it holds (every key holds all).
          if (action.scope !== "read" || !admitted.apiScopes.includes(action.scope)) {
            throw new ActionError(
              "forbidden",
              `a project API key may only read its workspace; this action needs a workspace ${action.role}'s session or MCP connection`,
            );
          }
          // As for a project action (ADR 0076), once the key may call it.
          await requireApiAccess(deps, admitted.scope.workspaceId);
          const acting = { credential: "api_key", keyId: admitted.keyId } as const;
          return run(action, workspaceScopeOfProjectKey(admitted), deps, input, acting);
        }
        case "oauth_grant": {
          if (action.scope === null) throw notAdmitted("session", admitted.credential);
          // Scope ∩ role, both read on this request, as for a project action (ADR 0051).
          const resolved = await workspaceScopeOfGrant(deps.controlStore, admitted, action.role);
          if (!resolved.ok) {
            throw selectionRefusal(resolved.reason, SELECTIONS.workspace, action.role);
          }
          grantPermission(admitted, resolved.role, action.scope);
          await requireApiAccess(deps, resolved.scope.workspaceId);
          const acting = {
            credential: "oauth_grant",
            grantId: admitted.grantId,
            userId: admitted.userId,
          } as const;
          return run(action, resolved.scope, deps, input, acting);
        }
        default:
          return unresolved(admitted);
      }
    }
    case "organization": {
      const admitted = admit(action, caller);
      switch (admitted.credential) {
        case "session": {
          const resolved = await organizationScopeOfUser(deps.controlStore, admitted);
          if (!resolved.ok) {
            throw selectionRefusal(resolved.reason, SELECTIONS.organization, action.role);
          }
          return run(action, resolved.scope, deps, input, sessionCaller(admitted));
        }
        default:
          return unresolved(admitted.credential);
      }
    }
    default:
      return unresolved(action);
  }
}

/**
 * The one dispatch path of an API action, shared by every surface (REST and
 * MCP) so they enforce the same principal, scope, role, and validation (ADR
 * 0005, ADR 0041): resolves what the caller may act on, validates the input,
 * runs the handler (with an executor that refuses the endpoint-only commands),
 * and returns its result parsed with the output schema. Refusals throw an
 * ActionError; a result that does not match the output schema is a bug and
 * throws a plain Error, which surfaces report as an internal error.
 */
export async function invokeApiAction(
  action: ApiAction,
  caller: ApiCaller,
  deps: ActionDeps,
  input: unknown,
): Promise<unknown> {
  assertDeclarationAllowed(action);
  const result = action.output.safeParse(await runForCaller(action, caller, deps, input));
  if (!result.success) {
    // Only paths: the values could be customer data.
    const paths = result.error.issues.map((i) => i.path.join(".") || "(root)").join(", ");
    throw new Error(`${action.name} returned output that does not match its schema at ${paths}`);
  }
  return result.data;
}
