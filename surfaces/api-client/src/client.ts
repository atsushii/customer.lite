// SPDX-License-Identifier: AGPL-3.0-only
import { operationRoutes, type operations } from "./generated/openapi";
import { sendRequest, type ClientOptions } from "./request";

// Calls an action by its registry name with its flat input, as MCP does
// (ADR 0005); the route table generated from OpenAPI places each field in the
// path or the query string, and the rest goes in the JSON body.

export type ActionName = keyof operations;

/** An operation without path or query parameters, or without a body, has none of their fields. */
type NoFields = Record<never, never>;
type Fields<T> = [T] extends [never] ? NoFields : T;
type JsonContent<T> = [T] extends [{ content: { "application/json": infer Body } }]
  ? Body
  : NoFields;
type Simplify<T> = { [K in keyof T]: T[K] };

export type ActionInput<A extends ActionName> = Simplify<
  Fields<NonNullable<operations[A]["parameters"]["path"]>> &
    Fields<NonNullable<operations[A]["parameters"]["query"]>> &
    JsonContent<NonNullable<operations[A]["requestBody"]>>
>;

export type ActionOutput<A extends ActionName> = JsonContent<operations[A]["responses"][200]>;

/** Input is optional for actions whose fields are all optional. */
type InputArgs<A extends ActionName> =
  NoFields extends ActionInput<A> ? [input?: ActionInput<A>] : [input: ActionInput<A>];

const routes: Record<ActionName, { method: string; path: string; query: readonly string[] }> =
  operationRoutes;

export interface ApiClient {
  call<A extends ActionName>(action: A, ...args: InputArgs<A>): Promise<ActionOutput<A>>;
}

export function createApiClient(options: ClientOptions = {}): ApiClient {
  return {
    async call(action, ...[input]) {
      const route = routes[action];
      const body: Record<string, unknown> = { ...input };
      const take = (name: string) => {
        const value = body[name];
        delete body[name];
        return value;
      };
      const path = route.path.replace(/\{([A-Za-z0-9_]+)\}/g, (_, name: string) => {
        const value = take(name);
        if (value === undefined || value === null || value === "") {
          throw new TypeError(`${action} needs the path field ${name}`);
        }
        return encodeURIComponent(String(value));
      });
      const query = Object.fromEntries(route.query.map((name) => [name, take(name)]));
      const output = await sendRequest(options, { method: route.method, path, query, body });
      return output as ActionOutput<typeof action>;
    },
  };
}
