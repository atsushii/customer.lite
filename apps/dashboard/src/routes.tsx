// SPDX-License-Identifier: AGPL-3.0-only
import { Audiences } from "./pages/audiences/Audiences";
import type { RouteObject } from "react-router";
import { ApiKeys } from "./pages/api-keys/ApiKeys";
import { Billing, OrganizationBillingRedirect } from "./pages/billing/Billing";
import { ConnectedAssistants } from "./pages/connected-assistants/ConnectedAssistants";
import { CustomerDetail } from "./pages/customers/CustomerDetail";
import { Customers } from "./pages/customers/Customers";
import { AcceptInvitation } from "./pages/invitations/AcceptInvitation";
import { ACCEPT_INVITATION_PATH } from "./pages/invitations/paths";
import { Integrations } from "./pages/integrations/Integrations";
import { INTEGRATIONS_PATH, WEBHOOKS_PATH } from "./pages/integrations/paths";
import { Events } from "./pages/events/Events";
import { Messages } from "./pages/Messages";
import { MessageDetail } from "./pages/messages/MessageDetail";
import { NotFound } from "./pages/NotFound";
import { Members } from "./pages/members/Members";
import { NewWorkspace } from "./pages/NewWorkspace";
import { Overview } from "./pages/Overview";
import { RouteError } from "./pages/RouteError";
import { SendingDomainPage } from "./pages/sending-domains/SendingDomainPage";
import { SendingDomains } from "./pages/sending-domains/SendingDomains";
import { SendingSafety } from "./pages/SendingSafety";
import { Tracking } from "./pages/tracking/Tracking";
import { Webhooks } from "./pages/webhooks/Webhooks";
import { WorkflowDetail } from "./pages/workflows/WorkflowDetail";
import { EditWorkflow, NewWorkflow } from "./pages/workflows/WorkflowEditor";
import { NEW_WORKFLOW_PATH } from "./pages/workflows/paths";
import { Workflows } from "./pages/workflows/Workflows";
import { RequireSession } from "./auth/RequireSession";
import { OAuthConsent } from "./pages/OAuthConsent";
import { SignIn } from "./pages/SignIn";
import { SubscribeGate } from "./billing/SubscribeGate";
import { WorkspaceSearch } from "./pages/WorkspaceSearch";
import { AppShell } from "./shell/AppShell";
import { WorkspaceGate } from "./workspaces/WorkspaceGate";

// The dashboard's client routes. Paths the Worker sends to the API (`/api/*`,
// `/mcp`, `/approvals/*`, `/u/*`, … in apps/workers) never reach the SPA, so no
// route here may start with one of them.

export const routes: RouteObject[] = [
  { path: "sign-in", element: <SignIn />, errorElement: <RouteError /> },
  // An invitation's link (ADR 0070): outside RequireSession, which would carry the token's
  // fragment into sign-in's `next`, and outside the workspace gate, since an invitee may have
  // no workspace yet. The page reads the session itself.
  {
    path: ACCEPT_INVITATION_PATH.slice(1),
    element: <AcceptInvitation />,
    errorElement: <RouteError />,
  },
  {
    element: <RequireSession />,
    errorElement: <RouteError />,
    children: [
      // MCP OAuth's consent (ADR 0051): signed in, but outside the shell and the workspace gate.
      { path: "oauth/consent", element: <OAuthConsent />, errorElement: <RouteError /> },
      {
        element: <WorkspaceGate />,
        errorElement: <RouteError />,
        children: [
          {
            // The hard paywall (ADR 0068): the workspace's organization subscribes first.
            element: <SubscribeGate />,
            errorElement: <RouteError />,
            children: [
              {
                element: <AppShell />,
                // A failure of the shell itself; a page's failure is caught inside the shell, below.
                errorElement: <RouteError />,
                children: [
                  {
                    errorElement: <RouteError />,
                    children: [
                      { index: true, element: <Overview /> },
                      { path: "search", element: <WorkspaceSearch /> },
                      { path: "workflows", element: <Workflows /> },
                      { path: NEW_WORKFLOW_PATH.slice(1), element: <NewWorkflow /> },
                      { path: "workflows/:workflowId", element: <WorkflowDetail /> },
                      { path: "workflows/:workflowId/edit", element: <EditWorkflow /> },
                      { path: "messages", element: <Messages /> },
                      { path: "messages/:messageId", element: <MessageDetail /> },
                      { path: "audiences", element: <Audiences /> },
                      { path: "customers", element: <Customers /> },
                      { path: "customers/:customerId", element: <CustomerDetail /> },
                      { path: "events", element: <Events /> },
                      { path: "workspaces/new", element: <NewWorkspace /> },
                      { path: "settings/members", element: <Members /> },
                      { path: "settings/sending", element: <SendingSafety /> },
                      { path: "settings/sending-domains", element: <SendingDomains /> },
                      {
                        path: "settings/sending-domains/:domainId",
                        element: <SendingDomainPage />,
                      },
                      { path: "settings/tracking", element: <Tracking /> },
                      { path: "settings/api-keys", element: <ApiKeys /> },
                      {
                        path: "settings/connected-assistants",
                        element: <ConnectedAssistants />,
                      },
                      { path: INTEGRATIONS_PATH.slice(1), element: <Integrations /> },
                      { path: WEBHOOKS_PATH.slice(1), element: <Webhooks /> },
                      // Where the payment processor sends an admin back (ADR 0068). It is inside
                      // the subscribe gate, which gates on the current workspace's organization;
                      // the page can show another organization the user is an admin of.
                      { path: "billing", element: <Billing /> },
                      {
                        path: "organizations/:organizationId/billing",
                        element: <OrganizationBillingRedirect />,
                      },
                      { path: "*", element: <NotFound /> },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  },
];
