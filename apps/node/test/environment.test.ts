// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ConfigurationError } from "@customer-lite/composition";
import { describe, expect, it } from "vitest";
import { readEnvironment, SECRET_VARIABLES } from "../src/environment";

const files = (contents: Record<string, string>) => (path: string) => {
  const content = contents[path];
  if (content === undefined) throw new Error(`ENOENT: no such file, open '${path}'`);
  return content;
};

/** The error `run` throws, which must name `variable` and hold none of `secrets`. */
function refusal(run: () => unknown, variable: string, secrets: string[]): ConfigurationError {
  let caught: unknown;
  try {
    run();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(ConfigurationError);
  const error = caught as ConfigurationError;
  expect(error.variable).toBe(variable);
  for (const secret of secrets) expect(error.message).not.toContain(secret);
  return error;
}

// Secrets from the environment or from a file named by `<NAME>_FILE` (ADR 0079, decision 23).
describe("the Node root's environment", () => {
  it("reads a secret from the file its _FILE variable names, without the final newline", () => {
    const env = readEnvironment(
      { BETTER_AUTH_SECRET_FILE: "/run/secrets/auth", APP_ORIGIN: "https://app.example.test" },
      files({ "/run/secrets/auth": "s3cret-from-a-file\n" }),
    );
    expect(env).toEqual({
      BETTER_AUTH_SECRET: "s3cret-from-a-file",
      APP_ORIGIN: "https://app.example.test",
    });
  });

  it("reads the database URLs and the secret keys from files too", () => {
    const env = readEnvironment(
      {
        DATABASE_URL_FILE: "/a",
        MIGRATION_DATABASE_URL_FILE: "/b",
        SECRET_KEK_k1_FILE: "/c",
        SMTP_URL_FILE: "/d",
      },
      files({ "/a": "postgres://a", "/b": "postgres://b", "/c": "key", "/d": "smtps://d" }),
    );
    expect(env).toMatchObject({
      DATABASE_URL: "postgres://a",
      MIGRATION_DATABASE_URL: "postgres://b",
      SECRET_KEK_k1: "key",
      SMTP_URL: "smtps://d",
    });
  });

  it("leaves a _FILE variable of a setting that is no secret as it is", () => {
    expect(readEnvironment({ APP_ORIGIN_FILE: "/x" }, files({}))).toEqual({
      APP_ORIGIN_FILE: "/x",
    });
  });

  it("refuses a secret set both directly and by file, naming the variable, never the value", () => {
    refusal(
      () =>
        readEnvironment(
          { OPERATOR_TOKEN: "cl_op_direct-value", OPERATOR_TOKEN_FILE: "/run/secrets/op" },
          files({ "/run/secrets/op": "cl_op_file-value" }),
        ),
      "OPERATOR_TOKEN_FILE",
      ["cl_op_direct-value", "cl_op_file-value", "/run/secrets/op"],
    );
  });

  it("refuses a file that cannot be read, naming the variable, never the path", () => {
    refusal(
      () => readEnvironment({ SMTP_URL_FILE: "/run/secrets/missing" }, files({})),
      "SMTP_URL_FILE",
      ["/run/secrets/missing"],
    );
  });

  it("is one frozen object, the settings' identity for the process", () => {
    const env = readEnvironment({ APP_ORIGIN: "https://app.example.test" }, files({}));
    expect(Object.isFrozen(env)).toBe(true);
  });
});

describe("the secrets a file may hold", () => {
  it("include every setting composition reads whose name says it is a secret", () => {
    // composition's settings by name, from the union its parser is typed with.
    const source = readFileSync(
      fileURLToPath(new URL("../../../composition/src/settings.ts", import.meta.url)),
      "utf8",
    );
    const union = source.slice(
      source.indexOf("export type SettingName"),
      source.indexOf(";", source.indexOf("export type SettingName")),
    );
    const names = [...union.matchAll(/"([A-Z0-9_]+)"/g)].map((m) => m[1]!);
    expect(names.length).toBeGreaterThan(30);
    const secretLooking = names.filter((name) =>
      /SECRET|TOKEN|ACCESS_KEY_ID|SIGNING_KEYS/.test(name),
    );
    for (const name of secretLooking) expect(SECRET_VARIABLES, name).toContain(name);
  });
});
