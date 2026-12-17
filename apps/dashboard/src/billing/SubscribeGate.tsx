// SPDX-License-Identifier: AGPL-3.0-only
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { Outlet, useSearchParams } from "react-router";
import { useSession } from "../auth/session";
import { useSignUpTerms } from "../terms/sign-up-terms";
import { Button } from "../ui/Button";
import { formatDate, formatDateTime } from "../ui/format";
import { useDocumentTitle } from "../ui/layout";
import { ErrorState, LoadingState } from "../ui/states";
import { useMounted } from "../ui/use-mounted";
import { WebLink } from "../ui/WebLink";
import {
  useCurrentWorkspace,
  useWorkspaces,
  useWorkspacesClient,
} from "../workspaces/current-workspace";
import { SESSION_ENDED, STILL_SIGNED_IN } from "../workspaces/reread";
import { SignedInAs } from "../workspaces/WorkspaceGate";
import { organizationOf } from "../workspaces/workspaces-client";
import { AuthorText } from "../workflows/AuthorText";
import { billingErrorCode, type Billing, type Plan } from "./billing-client";
import { byEmails, PlanChoice } from "./PlanChoice";
import { billingReadFailure, ENDED_WITH_OPEN_INVOICE, planEmails } from "./words";
import { useBillingClient } from "./context";
import { LegalNotices } from "../ui/LegalNotices";

/** How often the gate reads the billing again while it waits for a payment to be confirmed. */
export const POLL_MS = 3_000;

type GateRead =
  | { status: "loading" }
  | { status: "error"; message: string }
  /** The dashboard opens: subscribed, not an organization admin, or no subscription is sold. */
  | { status: "open" }
  | { status: "closed"; billing: Billing };

/**
 * The hard paywall (ADR 0068, the maintainer's decision of 2026-11-28): renders its child routes
 * once the current workspace's organization has a subscription in force. Until then its admin
 * sees only the subscribe screen. It opens for a user who is not an admin of that organization,
 * such as an invitee, who cannot subscribe for it, and where the installation sells no
 * subscription (`payments_unavailable`), as a self-hosted one does. It is the dashboard's
 * paywall only: on the server, what the organization can send is held by its send budget, and
 * its API keys and OAuth grants by its paid period (ADR 0076).
 */
export function SubscribeGate() {
  const workspace = useCurrentWorkspace();
  const { read, reload, refresh } = useGateRead(workspace.id);
  const [params] = useSearchParams();
  // The open Checkout the server could not close for another plan; another one, or none, ends it.
  const [unclosedCheckout, setUnclosedCheckout] = useState<string | null>(null);

  // The processor's return page names the organization; a return for another one says nothing here.
  const returned =
    read.status === "closed" && params.get("organization") === read.billing.organizationId
      ? params.get("checkout")
      : null;
  const pending = read.status === "closed" && read.billing.standing === "checkout_pending";
  const waiting = pending && returned === "completed";
  const unclosed =
    read.status === "closed" && pending && unclosedCheckout === pendingCheckoutKey(read.billing);
  // The server refused because another admin opened a Checkout for a third plan meanwhile.
  const replaced =
    read.status === "closed" &&
    pending &&
    unclosedCheckout?.startsWith(`${read.billing.organizationId}:`) === true &&
    unclosedCheckout !== pendingCheckoutKey(read.billing);
  // Once no Checkout is open, the one that could not be closed is forgotten.
  const closedPending = read.status === "closed" && !pending;
  useEffect(() => {
    if (closedPending) setUnclosedCheckout(null);
  }, [closedPending]);
  const polled =
    read.status === "closed" && (waiting || unclosed) ? read.billing.organizationId : null;
  // Each read waits for the one before to settle, so a slow answer is never overtaken.
  useEffect(() => {
    if (polled === null) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const next = () => {
      timer = setTimeout(() => {
        void refresh(polled).then(() => {
          if (!stopped) next();
        });
      }, POLL_MS);
    };
    next();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [polled, refresh]);

  switch (read.status) {
    case "open":
      return <Outlet />;
    case "loading":
      return <LoadingState label="Checking your plan" />;
    case "error":
      return (
        <GatePage title="Could not check your plan">
          <ErrorState title="Could not check your plan" onRetry={reload}>
            {read.message}
          </ErrorState>
        </GatePage>
      );
    case "closed":
      return (
        <SubscribeScreen
          billing={read.billing}
          notice={checkoutNotice({ waiting, unclosed, replaced, returned })}
          onChanged={() => void refresh(read.billing.organizationId)}
          onUnclosed={() => {
            setUnclosedCheckout(pendingCheckoutKey(read.billing));
            void refresh(read.billing.organizationId);
          }}
          onStarted={() => setUnclosedCheckout(null)}
        />
      );
  }
}

/** The organization's open Checkout, told apart from any later one; null when none is open. */
function pendingCheckoutKey(billing: Billing): string | null {
  const pending = billing.pendingCheckout;
  return pending === null ? null : `${billing.organizationId}:${pending.expiresAt}`;
}

/** What the subscribe screen says about the hosted Checkout, from the return and the gate's state. */
function checkoutNotice({
  waiting,
  unclosed,
  replaced,
  returned,
}: {
  waiting: boolean;
  unclosed: boolean;
  replaced: boolean;
  returned: string | null;
}): CheckoutNotice {
  if (waiting) return "waiting";
  if (unclosed) return "unclosed";
  if (replaced) return "replaced";
  if (returned === "canceled") return "canceled";
  if (returned === "completed") return "unconfirmed";
  return null;
}

/**
 * The gate's read for one workspace: its organization, then that organization's billing. A
 * switch from a workspace the gate opened for keeps the dashboard on screen while the other
 * workspace is read, so a switch between paid workspaces never blanks the page. `refresh` reads
 * an organization's billing again and keeps the screen if that fails.
 */
function useGateRead(workspaceId: string) {
  const billingClient = useBillingClient();
  const workspacesClient = useWorkspacesClient();
  const { recheck } = useSession();
  const [held, setHeld] = useState<{ workspaceId: string; read: GateRead }>({
    workspaceId,
    read: { status: "loading" },
  });
  const read: GateRead =
    held.workspaceId === workspaceId || held.read.status === "open"
      ? held.read
      : { status: "loading" };
  // Only the latest read lands: one for a workspace since left, or overtaken, is dropped.
  const generation = useRef(0);

  const load = useCallback(
    async (show: "loading" | "kept") => {
      const started = ++generation.current;
      const settle = (next: GateRead) => {
        if (started === generation.current) setHeld({ workspaceId, read: next });
      };
      if (show === "loading") settle({ status: "loading" });
      try {
        const organization = organizationOf(
          await workspacesClient.listOrganizations(),
          workspaceId,
        );
        if (organization === null) return settle({ status: "open" });
        const billing = await billingClient.getBilling(organization.id);
        settle(
          billing.standing === "subscribed" ? { status: "open" } : { status: "closed", billing },
        );
      } catch (error) {
        const code = billingErrorCode(error);
        if (code === "payments_unavailable" || code === "not_found") {
          return settle({ status: "open" });
        }
        settle({ status: "error", message: billingReadFailure(error) });
        if (code === "unauthorized") {
          // Still signed in: the refusal was not the session's end.
          if (await recheck()) settle({ status: "error", message: STILL_SIGNED_IN });
        }
      }
    },
    [billingClient, workspacesClient, recheck, workspaceId],
  );

  const refresh = useCallback(
    async (organizationId: string) => {
      const started = ++generation.current;
      try {
        const billing = await billingClient.getBilling(organizationId);
        if (started !== generation.current) return;
        setHeld({
          workspaceId,
          read:
            billing.standing === "subscribed" ? { status: "open" } : { status: "closed", billing },
        });
      } catch (error) {
        // The screen stays; the next read tries again.
        if (billingErrorCode(error) === "unauthorized") void recheck();
      }
    },
    [billingClient, recheck, workspaceId],
  );

  useEffect(() => {
    // A switch keeps the dashboard on screen; the first read, with nothing shown yet, loads.
    void load("kept");
  }, [load]);

  return { read, reload: useCallback(() => void load("loading"), [load]), refresh };
}

/** The page the gate shows in place of the dashboard: outside the shell, with a way out. */
function GatePage({ title, children }: { title: string; children: ReactNode }) {
  useDocumentTitle(title);
  const terms = useSignUpTerms();
  return (
    <main className="centered-page">
      <div className="centered-card subscribe-card panel">
        <div className="panel-body stack">
          <p className="brand">
            <span className="brand-mark" aria-hidden="true" />
            Customer.lite
          </p>
          {children}
          <OtherWorkspaces />
          {terms === null ? null : (
            <p className="muted subscribe-terms">
              Your use is under the <WebLink href={terms.termsUrl}>Terms of Service</WebLink>.
            </p>
          )}
          <SignedInAs />
          <LegalNotices />
        </div>
      </div>
    </main>
  );
}

/**
 * What the screen says about the hosted Checkout: `waiting` while a returned Checkout's payment is
 * confirmed, `unconfirmed` when it is not on record and no Checkout is open any more, `canceled`
 * when the user left it before paying, and `unclosed` while an open Checkout that another plan
 * could not close, as it may have been paid, is still pending; `replaced` when another Checkout
 * was opened for the organization meanwhile; null when there is nothing to say.
 */
type CheckoutNotice = "waiting" | "unconfirmed" | "canceled" | "unclosed" | "replaced" | null;

/**
 * The subscribe screen: the plans on offer and Continue to payment, which opens the hosted
 * Checkout. While a Checkout is open, its plan goes back to it, and another plan closes it first
 * (ADR 0068, amendment of 2026-12-07). After a return from a paid Checkout, or when an open one
 * could not be closed, it waits for the payment to be confirmed and opens the dashboard then.
 * After a subscription ended it says so, with the same choice; while it waits for a new one's
 * payment, only that.
 */
function SubscribeScreen({
  billing,
  notice,
  onChanged,
  onUnclosed,
  onStarted,
}: {
  billing: Billing;
  notice: CheckoutNotice;
  onChanged: () => void;
  onUnclosed: () => void;
  onStarted: () => void;
}) {
  const workspace = useCurrentWorkspace();
  const awaiting = notice === "waiting" || notice === "unclosed";
  const ended = billing.subscription?.status === "ended" && !awaiting ? billing.subscription : null;
  const title = ended === null ? "Choose a plan" : "Your subscription has ended";
  return (
    <GatePage title={title}>
      <div className="stack-tight">
        <h1>{title}</h1>
        {ended === null ? (
          <p className="muted">
            Customer.lite is paid monthly. A plan covers <AuthorText>{workspace.name}</AuthorText>{" "}
            and every workspace you add to its organization. You can change it later.
          </p>
        ) : (
          <p>
            {ended.endedAt === null ? "No" : `It ended on ${formatDate(ended.endedAt)}, so no`}{" "}
            emails can be sent from it. Choose a plan to start a new one: it covers{" "}
            <AuthorText>{workspace.name}</AuthorText> and every workspace you add to its
            organization.
          </p>
        )}
        {ended !== null && ended.unpaidInvoices.length > 0 ? (
          <p className="muted">{ENDED_WITH_OPEN_INVOICE}</p>
        ) : null}
      </div>
      {awaiting ? (
        <div className="subscribe-waiting" role="status" aria-live="polite">
          <div className="spinner" aria-hidden="true" />
          {notice === "waiting" ? (
            <div className="stack-tight">
              <p className="subscribe-waiting-title">Waiting for your payment to be confirmed</p>
              <p className="muted">
                This page opens the dashboard once it is, usually within a minute.
              </p>
            </div>
          ) : (
            <div className="stack-tight">
              <p className="subscribe-waiting-title">Your open checkout could not be closed</p>
              <p className="muted">
                If you paid it, this page opens the dashboard once the payment is confirmed. If you
                did not, try again in a minute, or choose a plan after{" "}
                {billing.pendingCheckout === null
                  ? "it expires"
                  : formatDateTime(billing.pendingCheckout.expiresAt)}
                , when it closes by itself.
              </p>
            </div>
          )}
        </div>
      ) : notice === "replaced" ? (
        <p className="subscribe-notice" role="status">
          Another checkout was opened for this organization meanwhile, so no new one was started. Go
          back to it, or choose a plan again.
        </p>
      ) : notice === "canceled" ? (
        <p className="subscribe-notice" role="status">
          You left the checkout before paying. Nothing was charged.
        </p>
      ) : notice === "unconfirmed" ? (
        <div className="subscribe-notice stack-tight" role="status">
          <p>
            Your payment is not confirmed yet. If you paid, it can take a few minutes to arrive:
            check again before you pay again.
          </p>
          <div>
            <Button size="small" onClick={onChanged}>
              Check again
            </Button>
          </div>
        </div>
      ) : null}
      <PlanForm
        billing={billing}
        notice={notice}
        onChanged={onChanged}
        onUnclosed={onUnclosed}
        onStarted={onStarted}
      />
    </GatePage>
  );
}

type PlansRead =
  { status: "loading" } | { status: "error"; message: string } | { status: "ready"; plans: Plan[] };

/** What the user can do about an open Checkout: go back to it, or close it with another plan. */
const PENDING_CHECKOUT_CHOICE = {
  open: "Go back to it to pay, or choose another plan: that closes it first.",
  waiting:
    "If you left it before paying, go back to it, or choose another plan: that closes it first.",
} as const;

const CHECKOUT_MESSAGES = {
  conflict:
    "The checkout could not be opened: this organization already has a checkout open or a plan in force. The page now shows where it stands.",
  payment_processor_failed:
    "The payment page could not be opened. Nothing was charged. Try again in a minute.",
  unauthorized: SESSION_ENDED,
  unexpected: "The payment page could not be opened. Nothing was charged. Try again.",
} as const;

/**
 * The plans on offer as radios and Continue to payment. While a Checkout is open, its plan is
 * chosen first and the button goes back to it; another plan's Continue to payment has the server
 * close it first, and when the server cannot, as it may have been paid, the screen waits for that
 * payment. After a paid Checkout's return, waiting for its payment or not finding it, paying is no
 * longer the primary action.
 */
function PlanForm({
  billing,
  notice,
  onChanged,
  onUnclosed,
  onStarted,
}: {
  billing: Billing;
  notice: CheckoutNotice;
  onChanged: () => void;
  onUnclosed: () => void;
  /** A Checkout was opened, so no earlier refusal says anything about the next read. */
  onStarted: () => void;
}) {
  const waiting = notice === "waiting";
  const client = useBillingClient();
  const { recheck } = useSession();
  const organizationId = billing.organizationId;
  const pending = billing.pendingCheckout;
  const [plans, setPlans] = useState<PlansRead>({ status: "loading" });
  const [chosen, setChosen] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useMounted();
  const noteId = useId();

  const load = useCallback(async () => {
    setPlans({ status: "loading" });
    try {
      const listed = byEmails(await client.listPlans(organizationId));
      setPlans({ status: "ready", plans: listed });
    } catch (caught) {
      setPlans({ status: "error", message: billingReadFailure(caught) });
      if (billingErrorCode(caught) === "unauthorized" && (await recheck())) {
        setPlans({ status: "error", message: STILL_SIGNED_IN });
      }
    }
  }, [client, organizationId, recheck]);

  useEffect(() => {
    void load();
  }, [load]);

  // Back from the Checkout through the browser's back/forward cache, the page is as it was left.
  const latest = useRef(onChanged);
  useEffect(() => {
    latest.current = onChanged;
  });
  useEffect(() => {
    const restored = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      setBusy(false);
      latest.current();
    };
    window.addEventListener("pageshow", restored);
    return () => window.removeEventListener("pageshow", restored);
  }, []);

  // The user's choice; else an open Checkout's plan while it is on offer, or the smallest.
  const pendingEmails = pending?.plan?.emailsPerMonth;
  const pendingOnOffer =
    plans.status === "ready" && plans.plans.some((p) => p.emailsPerMonth === pendingEmails)
      ? (pendingEmails ?? null)
      : null;
  const selected =
    chosen ??
    pendingOnOffer ??
    (plans.status === "ready" ? (plans.plans[0]?.emailsPerMonth ?? null) : null);
  const backToPending = pending !== null && selected === pendingEmails;

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (selected === null) return;
    setBusy(true);
    setError(null);
    try {
      const { url } = await client.startCheckout(organizationId, selected);
      onStarted();
      if (mounted()) window.location.assign(url);
    } catch (caught) {
      setBusy(false);
      const code = billingErrorCode(caught);
      if (pending !== null && !backToPending) {
        // The open Checkout could not be closed for another plan, and nothing new started: it
        // may have been paid (conflict), or its closing had no answer. The choice stays, to try again.
        if (code === "conflict") return onUnclosed();
        if (code === "payment_processor_failed") {
          return setError(
            `Your open checkout could not be closed, so no new checkout was started. Try again in a minute, or choose a plan after ${formatDateTime(pending.expiresAt)}, when it closes by itself.`,
          );
        }
      }
      setError(
        CHECKOUT_MESSAGES[
          code === "conflict" || code === "payment_processor_failed" || code === "unauthorized"
            ? code
            : "unexpected"
        ],
      );
      if (code === "conflict") onChanged();
      if (code === "unauthorized" && (await recheck())) setError(STILL_SIGNED_IN);
    }
  }

  if (plans.status === "loading") return <LoadingState label="Loading the plans" />;
  if (plans.status === "error") {
    return (
      <ErrorState title="Could not load the plans" onRetry={() => void load()}>
        {plans.message}
      </ErrorState>
    );
  }
  if (plans.plans.length === 0) {
    return (
      <ErrorState title="No plan is on offer yet">
        This installation offers no plan yet. Ask its operator.
      </ErrorState>
    );
  }
  return (
    <form className="stack" onSubmit={(event) => void onSubmit(event)} aria-busy={busy}>
      {error === null ? null : (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <PlanChoice plans={plans.plans} selected={selected} onChoose={setChosen} />
      <p className="field-hint" id={noteId}>
        {pending === null
          ? null
          : `Your checkout${pending.plan === null ? "" : ` for ${planEmails(pending.plan)}`} stays open until ${formatDateTime(pending.expiresAt)}. ${PENDING_CHECKOUT_CHOICE[waiting ? "waiting" : "open"]} `}
        Your plan renews monthly. You can cancel in the billing portal for the end of the current
        billing period. We refund plan fees only when required by law.
        {pending === null
          ? " You pay on a secure checkout page, then come back here. Nothing is charged until you pay there."
          : null}
      </p>
      <div>
        <Button
          type="submit"
          variant={
            waiting || notice === "unconfirmed" || notice === "unclosed" ? "default" : "primary"
          }
          disabled={busy}
          aria-describedby={noteId}
        >
          {busy
            ? "Opening checkout…"
            : backToPending
              ? "Back to checkout"
              : notice === "unclosed"
                ? "Try again"
                : "Continue to payment"}
        </Button>
      </div>
    </form>
  );
}

/** The user's other workspaces, to open one instead, such as one whose plan is in force. */
function OtherWorkspaces() {
  const workspace = useCurrentWorkspace();
  const { state, select } = useWorkspaces();
  const others =
    state.status === "ready" ? state.workspaces.filter((w) => w.id !== workspace.id) : [];
  if (others.length === 0) return null;
  return (
    <div className="stack-tight">
      <p className="muted">Or open another of your workspaces:</p>
      <ul className="subscribe-workspaces">
        {others.map((other) => (
          <li key={other.id}>
            <Button size="small" onClick={() => select(other.id)}>
              {other.name}
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}
