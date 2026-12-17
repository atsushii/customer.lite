// SPDX-License-Identifier: AGPL-3.0-only
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, RouterProvider } from "react-router";
import { createGoogleSignIn, createSignInClient, createTurnstileSiteKey } from "./auth";
import { createBillingClient, markBillingOnInDevelopment } from "./billing";
import { BillingClientContext } from "./billing/context";
import { GoogleSignInContext } from "./auth/google-sign-in";
import { SessionProvider } from "./auth/session";
import { TurnstileSiteKeyContext } from "./auth/turnstile";
import { createProjectClient } from "./project";
import { ProjectClientContext } from "./project/project-read";
import { routes } from "./routes";
import { createSendingDomainsClient } from "./sending-domains";
import { SendingDomainsClientContext } from "./sending-domains/context";
import { createSignUpTerms } from "./terms";
import { SignUpTermsContext } from "./terms/sign-up-terms";
import { followOtherTabs } from "./ui/theme";
import { createWorkspacesClient } from "./workspaces";
import { WorkspacesClientContext } from "./workspaces/current-workspace";
import "./ui/tokens.css";
import "./ui/components.css";

followOtherTabs();
const router = createBrowserRouter(routes);
const signInClient = createSignInClient();
const workspacesClient = createWorkspacesClient(signInClient);
const projectClient = createProjectClient(workspacesClient);
const signUpTerms = createSignUpTerms();
const turnstileSiteKey = createTurnstileSiteKey();
const googleSignIn = createGoogleSignIn();
const billingClient = createBillingClient(workspacesClient, signInClient);
markBillingOnInDevelopment();
const sendingDomainsClient = createSendingDomainsClient(workspacesClient);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <SessionProvider client={signInClient}>
      <SignUpTermsContext value={signUpTerms}>
        <TurnstileSiteKeyContext value={turnstileSiteKey}>
          <GoogleSignInContext value={googleSignIn}>
            <WorkspacesClientContext value={workspacesClient}>
              <BillingClientContext value={billingClient}>
                <ProjectClientContext value={projectClient}>
                  <SendingDomainsClientContext value={sendingDomainsClient}>
                    <RouterProvider router={router} />
                  </SendingDomainsClientContext>
                </ProjectClientContext>
              </BillingClientContext>
            </WorkspacesClientContext>
          </GoogleSignInContext>
        </TurnstileSiteKeyContext>
      </SignUpTermsContext>
    </SessionProvider>
  </StrictMode>,
);
