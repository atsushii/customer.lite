// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The prefix of each project credential type (ADR 0026), of approval link
 * secrets, and of unsubscribe tokens, and the one list that log redaction
 * masks. Only secret keys authenticate API calls today.
 */
export const CREDENTIAL_PREFIXES = {
  secret: "cl_sk_",
  restricted: "cl_rk_",
  publishable: "cl_pk_",
  webhookSigningSecret: "cl_whsec_",
  operator: "cl_op_",
  /** The secret of a send approval link (ADR 0033); it is not an API credential. */
  approvalLinkSecret: "cl_apsec_",
  /** The token of a one-click unsubscribe link (ADR 0036); it is not an API credential. */
  unsubscribeToken: "cl_unsub_",
  /** The token of a workspace invitation's link (ADR 0070); it is not an API credential. */
  invitationToken: "cl_inv_",
  /** The first-boot token of a self-hosted installation (ADR 0040); it is not an API credential. */
  bootstrap: "cl_boot_",
  /** The token that confirms an action's sends after its preview (ADR 0050); it is not an API credential. */
  sendConfirmation: "cl_conf_",
  /** An OAuth grant's access token (ADR 0051): it authenticates `/mcp` only. */
  grantAccessToken: "cl_oat_",
  /** An OAuth grant's refresh token (ADR 0051); it is not an API credential. */
  grantRefreshToken: "cl_ort_",
  /** An OAuth authorization code (ADR 0051); it is not an API credential. */
  authorizationCode: "cl_oac_",
} as const;
