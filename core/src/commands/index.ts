// SPDX-License-Identifier: AGPL-3.0-only
import { createAudience, getAudience, listAudiences, previewAudience } from "./audiences";
import {
  getCustomer,
  getEmailPreviewData,
  getCustomerByEmail,
  listCustomers,
  unsubscribeByLink,
  unsubscribeCustomer,
  upsertCustomer,
} from "./customers";
import { listChanges } from "./changes";
import { deferDueItem, listDueWork, processDueItem } from "./due-work";
import { ingestEvent, listEvents } from "./events";
import { getMessage, getMetrics, listMessages, listStepLogs } from "./messages";
import { pauseWorkflow, previewWorkflowResume, resumeWorkflow } from "./pause";
import { listRuns } from "./runs";
import { getTrackingSettings, setTrackingSettings } from "./project-settings";
import { applyProviderEvents } from "./provider-events";
import { listEngagements, recordEngagements } from "./engagements";
import { claimSend, recordOutcome } from "./send";
import {
  installSendBudgetLease,
  listLeaseReports,
  recordLeaseReport,
  retryLeaseReports,
  dueBudgetCheck,
  recordBudgetExhausted,
  wakeForBudget,
} from "./send-budget";
import { getSending, pauseSending, previewSendingResume, resumeSending } from "./sending";
import { replaceSenderReplica } from "./sender-replica";
import { sendingDomainUse } from "./sending-domain-use";
export type { SendingDomainUse } from "./sending-domain-use";
import {
  decideSendApproval,
  approvalLinkSecretMatches,
  getSendApproval,
  recordApprovalLinksDelivered,
  viewSendApproval,
} from "./send-approvals";
import {
  findSendConfirmationReplay,
  issueSendConfirmation,
  recordSendConfirmationResult,
  sendConfirmationAvailable,
} from "./send-confirmations";
import {
  activateWorkflow,
  cancelSchedule,
  getWorkflow,
  getWorkflowDetail,
  getWorkflowVersion,
  listWorkflows,
  listScheduleFailures,
  searchWorkflowNames,
  listWorkflowVersions,
  previewWorkflowActivation,
  setWorkflowTracking,
  upsertWorkflow,
} from "./workflows";
import { getWorkflowMetrics } from "./workflow-metrics";
import {
  claimWebhookTest,
  createWebhookEndpoint,
  deleteWebhookEndpoint,
  getWebhookEndpoint,
  listWebhookEndpoints,
  readWebhookBatch,
  recordWebhookBatchOutcome,
  rotateWebhookEndpointSecret,
  updateWebhookEndpoint,
} from "./webhook-endpoints";

/** Every command a ProjectExecutor can run. Executors run them by name. */
export const projectCommands = {
  createAudience,
  getAudience,
  listAudiences,
  previewAudience,
  upsertCustomer,
  getCustomer,
  getEmailPreviewData,
  getCustomerByEmail,
  listCustomers,
  unsubscribeCustomer,
  unsubscribeByLink,
  ingestEvent,
  listEvents,
  upsertWorkflow,
  cancelSchedule,
  getWorkflow,
  getWorkflowDetail,
  listWorkflows,
  listScheduleFailures,
  searchWorkflowNames,
  listWorkflowVersions,
  getWorkflowVersion,
  previewWorkflowActivation,
  activateWorkflow,
  pauseWorkflow,
  previewWorkflowResume,
  resumeWorkflow,
  getSending,
  pauseSending,
  previewSendingResume,
  resumeSending,
  sendConfirmationAvailable,
  issueSendConfirmation,
  findSendConfirmationReplay,
  recordSendConfirmationResult,
  recordApprovalLinksDelivered,
  viewSendApproval,
  decideSendApproval,
  approvalLinkSecretMatches,
  getSendApproval,
  getMessage,
  listMessages,
  listStepLogs,
  listRuns,
  getMetrics,
  getWorkflowMetrics,
  claimSend,
  recordOutcome,
  installSendBudgetLease,
  wakeForBudget,
  listLeaseReports,
  recordLeaseReport,
  retryLeaseReports,
  dueBudgetCheck,
  recordBudgetExhausted,
  applyProviderEvents,
  recordEngagements,
  listEngagements,
  replaceSenderReplica,
  sendingDomainUse,
  getTrackingSettings,
  setTrackingSettings,
  setWorkflowTracking,
  listChanges,
  createWebhookEndpoint,
  listWebhookEndpoints,
  getWebhookEndpoint,
  updateWebhookEndpoint,
  deleteWebhookEndpoint,
  rotateWebhookEndpointSecret,
  claimWebhookTest,
  readWebhookBatch,
  recordWebhookBatchOutcome,
  listDueWork,
  processDueItem,
  deferDueItem,
};

export type ProjectCommands = typeof projectCommands;

export type { DueItem } from "./due-work";
export type { IngestEventResult } from "./events";
export type { DeliveryMetrics, MetricsQuery } from "./messages";
export type { ApplyProviderEventsResult } from "./provider-events";
export type { RecordEngagementsResult } from "./engagements";
export type { ListRunsSelection } from "./runs";
export {
  MAX_EARLIER_WEBHOOK_SECRETS,
  MAX_WEBHOOK_ENDPOINTS,
  WEBHOOK_SECRET_OVERLAP_MS,
  WEBHOOK_TEST_INTERVAL_MS,
  type ClaimWebhookTestResult,
  type CreateWebhookEndpointResult,
  type WebhookBatchEndpoint,
  type WebhookBatchEvent,
  type WebhookBatchRead,
} from "./webhook-endpoints";
export {
  SEND_EVENT_WINDOW_MS,
  type AttemptResult,
  type ClaimSendInput,
  type ClaimSendResult,
} from "./send";
export type {
  ApprovalLinkHash,
  ApprovalLinkInput,
  DecideSendApprovalResult,
  SendApprovalRefusal,
  ViewSendApprovalResult,
} from "./send-approvals";
export { BUDGET_CHECK_MS, LEASE_REPORT_RETRY_MS } from "./send-budget";
export type { ResumeWorkflowResult } from "./pause";
export type { ResumeSendingResult, SendingState } from "./sending";
export type {
  ActivateWorkflowResult,
  UpsertWorkflowResult,
  WorkflowDetail,
  WorkflowView,
} from "./workflows";

/** ADR 0072: this command never arms a wake or dispatches another command's pending deliveries. */
export const EMAIL_PREVIEW_READ = "getEmailPreviewData" satisfies keyof ProjectCommands;
