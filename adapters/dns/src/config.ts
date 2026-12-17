// SPDX-License-Identifier: AGPL-3.0-only
import { DEFAULT_DOH_URL } from "./doh";

/**
 * How the control plane checks DNS records (ADR 0039): `checkDnsRecordsWith` over
 * `createDohDnsResolver` at `dohUrl`, or `fakeDnsRecordCheck`. The composition root builds it.
 */
export type DnsConfig = { resolver: "doh"; dohUrl: string } | { resolver: "fake" };

/** A missing or malformed DNS setting. The message names the variable, never its value. */
export class DnsConfigurationError extends Error {
  override readonly name = "DnsConfigurationError";
  constructor(
    readonly variable: string,
    /** What is wrong with it, without its value. */
    readonly problem: string,
  ) {
    super(`${variable} ${problem}`);
  }
}

/**
 * Reads `DNS_RESOLVER` (`doh`, the default, or `fake`) and `DOH_URL` (an `https:` URL without
 * credentials, `DEFAULT_DOH_URL` when unset). `fake` ignores `DOH_URL` and is accepted only while
 * the provisioning fake is in effect (`PROVIDER_PROVISIONING=fake` outside cloud mode, where the
 * caller passes `provisioningFake`), so no installation that creates real identities skips the
 * ownership proof (ADR 0039, "DNS checks in development and tests").
 */
export function dnsConfigFromEnv(
  env: Readonly<Record<string, string | undefined>>,
  { provisioningFake }: { provisioningFake: boolean },
): DnsConfig {
  const resolver = env.DNS_RESOLVER ?? "";
  if (resolver === "fake") {
    if (!provisioningFake) {
      throw new DnsConfigurationError(
        "DNS_RESOLVER",
        "can be fake only with PROVIDER_PROVISIONING=fake in effect",
      );
    }
    return { resolver: "fake" };
  }
  if (resolver !== "" && resolver !== "doh") {
    throw new DnsConfigurationError("DNS_RESOLVER", "must be doh or fake");
  }
  const dohUrl = env.DOH_URL ?? "";
  if (dohUrl === "") return { resolver: "doh", dohUrl: DEFAULT_DOH_URL };
  let url: URL;
  try {
    url = new URL(dohUrl);
  } catch {
    throw new DnsConfigurationError("DOH_URL", "is not a URL");
  }
  if (url.protocol !== "https:") throw new DnsConfigurationError("DOH_URL", "must be https");
  if (url.username !== "" || url.password !== "") {
    throw new DnsConfigurationError("DOH_URL", "must not carry credentials");
  }
  return { resolver: "doh", dohUrl };
}
