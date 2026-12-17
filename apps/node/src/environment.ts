// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from "node:fs";
import { ConfigurationError } from "@customer-lite/composition";

// The process environment as the Node root reads its settings (ADR 0079, decision 23): the
// Worker's variables with their names and meanings, which `composition` parses, and the few Node
// adds. A secret may come from a file instead, named by the same variable with `_FILE` appended,
// as Docker secrets are mounted.

/** The environment the root reads: every variable as a string, a secret read from its file. */
export type Environment = Readonly<Record<string, string | undefined>>;

/** The variables that hold a secret, each of which may be given as `<NAME>_FILE` instead. */
export const SECRET_VARIABLES: readonly string[] = [
  "BETTER_AUTH_SECRET",
  "BOOTSTRAP_TOKEN",
  "DATABASE_URL",
  "FAKE_EMAIL_WEBHOOK_SECRET",
  "GOOGLE_CLIENT_SECRET",
  "MIGRATION_DATABASE_URL",
  "OPERATOR_TOKEN",
  "SES_ACCESS_KEY_ID",
  "SES_EVENTS_SECRET",
  "SES_PROVISIONING_ACCESS_KEY_ID",
  "SES_PROVISIONING_SECRET_ACCESS_KEY",
  "SES_SECRET_ACCESS_KEY",
  "SMTP_URL",
  "TRACKING_SIGNING_KEYS",
  "TURNSTILE_SECRET_KEY",
];

/** The keys that encrypt stored secrets, `SECRET_KEK_<kid>` (ADR 0059), named by their kid. */
const SECRET_KEY = /^SECRET_KEK_(?!ID$)[A-Za-z0-9_-]+$/;

const isSecret = (name: string) => SECRET_VARIABLES.includes(name) || SECRET_KEY.test(name);

const FILE_SUFFIX = "_FILE";

/**
 * The environment with each secret given as `<NAME>_FILE` read from that file, one final newline
 * dropped, as `<NAME>`. A secret set both ways, or a file that cannot be read, refuses start with
 * an error naming the variable, never its value or the file's content (ADR 0032). `_FILE` of a
 * variable that holds no secret is left as it is.
 */
export function readEnvironment(
  env: Readonly<Record<string, string | undefined>>,
  readFile: (path: string) => string = (path) => readFileSync(path, "utf8"),
): Environment {
  const resolved: Record<string, string | undefined> = { ...env };
  for (const [variable, path] of Object.entries(env)) {
    if (!variable.endsWith(FILE_SUFFIX) || path === undefined || path === "") continue;
    const name = variable.slice(0, -FILE_SUFFIX.length);
    if (!isSecret(name)) continue;
    if ((env[name] ?? "") !== "") {
      throw new ConfigurationError(variable, `cannot be set with ${name}: set one of the two`);
    }
    let content: string;
    try {
      content = readFile(path);
    } catch {
      throw new ConfigurationError(variable, "names a file that cannot be read");
    }
    resolved[name] = content.replace(/\r?\n$/, "");
    delete resolved[variable];
  }
  return Object.freeze(resolved);
}
