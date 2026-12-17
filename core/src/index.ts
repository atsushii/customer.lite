// SPDX-License-Identifier: AGPL-3.0-only
export type { SavedAudience } from "./audiences/conditions";
export * from "./ports";
export type { Page, PagePosition, PageRead } from "./page";
export {
  allTimeCount,
  REPORT_DIMENSIONS,
  type MessageCount,
  type CountedFact,
  type MessageCountQuery,
  type ReportDimension,
  type CountDimension,
  type MessagePeriod,
} from "./reports/message-counts";
export {
  workflowMessageCounts,
  type FirstRun,
  type RunCount,
  type StepEnd,
  type StepReach,
  type WorkflowReport,
  type WorkflowReportQuery,
} from "./reports/workflow-report";
export {
  MESSAGE_LIST_ORDERS,
  MESSAGE_LIST_SCAN_LIMIT,
  messageListOrder,
  type MessageListFilter,
  type MessageListItem,
  type MessageListOrderFilter,
  type MessageListQuery,
  type MessageListRead,
} from "./messages/list";
export { MAX_SEND_ATTEMPTS, messageRetry, type MessageRetry } from "./messages/retries";
export {
  RUN_LIST_ORDERS,
  RUN_LIST_SCAN_LIMIT,
  RUN_LIST_STATUSES,
  runListOrder,
  type RunListFilter,
  type RunListOrder,
  type RunListQuery,
  type RunListRead,
  type RunListStatus,
} from "./runs/list";
export { TOTAL_FIGURE_FACTS } from "./reports/delivery-figures";
export { MAX_REPORT_INSTANT } from "./reports/period";
export * from "./records";
export * from "./auth";
export * from "./commands";
export * from "./engine/definition";
export * from "./templates/render";
export * from "./extensions/operator-alerts";
export * from "./extensions/abuse-screening";
export * from "./extensions/control-plane-alerts";
export * from "./extensions/payments";
export * from "./credit-checkouts";
export * from "./extensions/organization-billing";
export * from "./extensions/terms-of-service";
export * from "./extensions/api-access";
export * from "./extensions/funnel-counts";
export {
  runWake,
  type BoundExecute,
  type WakeContext,
  type WakeHandler,
  type WakeItemFailure,
} from "./wake";
export { deliverJob, LEASE_ROUNDS, parseDeliveryJob, type DeliveryDeps } from "./delivery/deliver";
export { runWakeWithBudget } from "./delivery/lease-reports";
export { type PlanLimitedRelease, type ReservationState, type SendBudgetState } from "./ports";
export * from "./actions/define";
export { invokeApiAction } from "./actions/invoke";
export {
  errorBodySchema,
  internalErrorBody,
  temporarilyUnavailableBody,
  toErrorBody,
  type ErrorBody,
} from "./actions/error-body";
export { StoreBusyError } from "./store-busy";
export {
  errorBodyJsonSchema,
  inputJsonSchema,
  outputJsonSchema,
  type ObjectJsonSchema,
} from "./actions/json-schema";
export { actions, apiActions } from "./actions/registry";
export {
  GETTING_STARTED_HEADING,
  gettingStartedSteps,
  SENDING_CONFIRMATION_NOTE,
} from "./actions/assistant-guide";
export { EVENT_PROPERTIES_VIEW_LIMIT } from "./actions/views";
export {
  ENDED_INVITATION_RETENTION_MS,
  hashInvitationToken,
  INVITATION_LIFETIME_MS,
  INVITATION_LIMIT_WINDOW_MS,
  INVITATIONS_PER_USER,
  INVITATIONS_PER_WORKSPACE,
  INVITATIONS_PER_ADDRESS,
  mintInvitationToken,
} from "./invitations/policy";
export {
  emailInvitationDelivery,
  INVITATION_ACCEPT_PATH,
  invitationLinkUrl,
  invitationMail,
  linkInvitationDelivery,
  type InvitationDelivery,
  type InvitationDeliveryResult,
  type InvitationToDeliver,
} from "./invitations/delivery";
export {
  ensureInstallationAdminMemberships,
  removeInstallationAdminMemberships,
  type InstallationAdminDeps,
} from "./installation-admins";
export * from "./budget/allowance";
export * from "./budget/period";
export * from "./budget/rules";
export * from "./budget/sources";
export * from "./billing/subscription-reconciliation";
export * from "./billing/notices";
export * from "./billing/paid-api-access";
export * from "./billing/credit-voids";
export * from "./system-mail";
export { normalizeSendingDomain, sendingDomainOfInput } from "./sending-domains/normalize";
export { relativeHost, shownRecords, type ShownDnsRecord } from "./sending-domains/shown-records";
export { isPublicSuffix } from "./sending-domains/public-suffix";
export { screenSendingDomain, type SendingDomainScreening } from "./sending-domains/screening";
export * from "./sending-domains/limits";
export { assertRequestedRegion } from "./sending-domains/provider-region";
export {
  createProvisioningRunner,
  type ProvisioningRunner,
  type ProvisioningTick,
} from "./sending-domains/provisioning/runner";
export type {
  ProvisioningRunnerDeps,
  ProvisioningSettings,
} from "./sending-domains/provisioning/context";
export { startSendingDomainRemoval } from "./sending-domains/provisioning/removal-start";
export { initialPacing } from "./sending-domains/provisioning/pacing";
export { firstVerificationStep } from "./sending-domains/provisioning/verification-step";
export {
  DEFAULT_PROVISIONING_INTERVAL_MS,
  ENVIRONMENT_TAG,
  WORKSPACE_TAG,
  parentDomainsOf,
} from "./sending-domains/provisioning/schedule";
export { dnsWarningMail } from "./sending-domains/provisioning/dns-warning-mail";
export {
  checkDnsRecordsWith,
  DNS_LOOKUP_CONCURRENCY,
  PROXIED_RECORD_ADVICE,
  dkimRecords,
  dmarcRecord,
  mailFromRecords,
  dnsNameKey,
  dnsRecordState,
  ownershipRecord,
} from "./sending-domains/dns-records";
export {
  deleteSendingDomain,
  putSendingDomain,
  replicateSenderSetup,
  resyncSenderReplicas,
  setProviderTenant,
  type OperatorProvisioningDeps,
  type ReplicationResult,
  type SenderReplicationDeps,
  type SendingDomainRemoval,
} from "./sending-domains/sender-setup";
export {
  closeWorkspace,
  closureMail,
  DEFAULT_PURGE_GRACE_DAYS,
  MAX_PURGE_GRACE_DAYS,
  parsePurgeGraceDays,
  reopenWorkspace,
  type ClosureResult,
  type WorkspaceClosureDeps,
} from "./workspace-closure";
export { PROJECT_STORE_PURGED, purgedStoreAnswer } from "./project-store-tombstone";
export { PROJECT_STORE_SCOPE_MISMATCH } from "./project-store-binding";
export { purgeWorkspace, type PurgeResult, type WorkspacePurgeDeps } from "./workspace-purge";
export { normalizeEmail } from "./email";
export { isDisposableEmail } from "./auth/disposable-email";
export { canonicalJson, constantTimeEqual, definitionHash, deriveId, sha256Hex } from "./hash";
export { errorSummaryForLog, logError, logWarning, redactForLog } from "./log";
export {
  hashSendConfirmationToken,
  sendRequestHash,
  SEND_CONFIRMATION_GRACE_MS,
  type SendConfirmationClaim,
} from "./send-confirmations/token";
export type {
  SendPreview,
  SendPreviewContent,
  SendPreviewWarning,
} from "./send-confirmations/preview";
export {
  listUnsubscribeHeaders,
  mintUnsubscribeToken,
  oneClickUnsubscribeUrl,
  UNSUBSCRIBE_LINK_PATH,
} from "./unsubscribe/one-click";
export {
  CALLER_APPROVER,
  callerRecipients,
  responseApprovalDelivery,
} from "./approvals/response-delivery";
export {
  APPROVAL_MAIL_CONCURRENCY,
  emailApprovalDelivery,
  QUOTED_CONTENT_END,
  QUOTED_CONTENT_START,
} from "./approvals/email-delivery";
export {
  adminEmailApprovers,
  listedApprovers,
  normalizeApproverEmail,
  workspaceAdminApprovers,
} from "./approvals/approvers";
export {
  SEND_APPROVAL_LIFETIME_MS,
  SEND_APPROVAL_REFUSALS,
  SEND_APPROVAL_STATUSES,
  type SendApprovalRefusal,
  type SendApprovalStatus,
} from "./approvals/status";
export {
  CLICK_PATH,
  CLICK_PATH_PREFIX,
  clickUrl,
  OPEN_PATH,
  OPEN_PATH_PREFIX,
} from "./tracking/routes";
export { blockedProjectsFromConfig } from "./tracking/blocked-projects";
export {
  signClickToken,
  signOpenToken,
  trackingKeyRing,
  trackingKeysFromConfig,
  verifyClickToken,
  verifyOpenToken,
  type ClickTokenClaims,
  type OpenTokenClaims,
  type TrackingKey,
  type TrackingKeyRing,
} from "./tracking/token";
export { readOrigin } from "./tracking/url";
export { TrackingSettingError } from "./tracking/setting-error";
export {
  findTrackableLinks,
  linkOrigins,
  linkTracking,
  rewriteTrackedLinks,
  type LinkOrigins,
  type LinkSkipReason,
  type LinkTracking,
  type SkippedLink,
  type TrackableEmail,
  type TrackableLink,
  type TrackedMessage,
} from "./tracking/rewrite";
export {
  classifyEngagement,
  compileClassifierLists,
  deriveNetworkSignals,
  type ClassifierListData,
  type ClassifierLists,
  type EngagementClassification,
  type EngagementSignals,
  type MachineReason,
  type NetworkSignals,
} from "./tracking/classify";
export { CLASSIFIER_LIST_DATA } from "./tracking/classifier-lists";
export type { AddressRange } from "./tracking/address-ranges";
export {
  DEFAULT_ENGAGEMENT_MAX_COUNT_PER_MESSAGE,
  DEFAULT_ENGAGEMENT_WINDOW_SECONDS,
  DEFAULT_TRACKER_DEDUPE_WINDOW_SECONDS,
  engagementDedupeKey,
  newClickJob,
  newOpenJob,
  parseTrackingJob,
  TRACKING_JOB_KINDS,
  type ClickedLink,
  type ClickJob,
  type EngagementClass,
  type EngagementWindows,
  type OpenedMessage,
  type OpenJob,
  type TrackingJob,
} from "./tracking/engagement";
export {
  recordEngagementJobs,
  type EngagementRecordingDeps,
  type RecordEngagementJobsResult,
} from "./tracking/record-engagements";
export {
  allowedTracking,
  DEFAULT_TRACKING,
  TRACKING_OPT_OUT_ATTRIBUTE,
  type TrackingSettings,
} from "./tracking/settings";
export {
  MESSAGE_EVENT_TYPE_GROUPS,
  MESSAGE_EVENT_TYPES,
  WEBHOOK_FREQUENCIES,
  type MessageEventType,
  type WebhookFrequency,
} from "./webhooks/event-types";
export {
  MAX_WEBHOOK_URL_LENGTH,
  readWebhookUrl,
  type WebhookUrlReading,
  type WebhookUrlRefusal,
} from "./webhooks/endpoint-url";
export {
  base64ToBytes,
  bytesToBase64,
  mintWebhookSigningSecret,
  WEBHOOK_SIGNING_SECRET_PREFIX,
  WEBHOOK_SIGNING_SECRET_PURPOSE,
  webhookSecretLast4,
  webhookSigningKey,
} from "./webhooks/secret";
export {
  parseWebhookBatchJob,
  WEBHOOK_BATCH_KIND,
  WEBHOOK_BATCH_MAX_EVENTS,
  type MessageEvent,
  type MessageEventEngagement,
  type MessageFailureReason,
  type WebhookBatchJob,
} from "./webhooks/batch";
export {
  packWebhookRequests,
  sendWebhookEvents,
  signedWebhookHeaders,
  WEBHOOK_BATCH_MAX_BYTES,
  WEBHOOK_USER_AGENT,
  webhookEventBody,
  webhookRequestId,
  webhookSigningKeys,
  type EventMessageFields,
  type WebhookEventBody,
  type WebhookRequestBody,
  type WebhookSendDeps,
  utf8ByteLength,
} from "./webhooks/request";
export { clickedLinkUrls, MAX_WEBHOOK_LINK_URL_LENGTH } from "./webhooks/link";
export {
  WEBHOOK_DELIVERY_RECORD_INTERVAL_MS,
  WEBHOOK_ENDPOINT_STATUSES,
  WEBHOOK_RECENT_DELIVERY_MS,
  webhookDeliveryRecordDue,
  webhookEndpointStatus,
  type WebhookEndpointStatus,
} from "./webhooks/endpoint-status";
export {
  afterFailedWebhookAttempt,
  failedWebhookAttempt,
  deliverWebhookBatch,
  WEBHOOK_MAX_ATTEMPTS,
  WEBHOOK_RETRY_DELAYS_SECONDS,
  type WebhookBatchOutcome,
  type WebhookDeliveryDeps,
} from "./webhooks/deliver";
export { WEBHOOK_TEST_EVENT_TYPE } from "./actions/webhook-endpoints";
export {
  produceMessageEvent,
  WEBHOOK_BATCH_WAIT_MS,
  type ProducedMessageEvent,
} from "./messages/events";
