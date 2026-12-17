// SPDX-License-Identifier: AGPL-3.0-only
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { Link, Navigate, useParams, useSearchParams } from "react-router";
import {
  billingErrorCode,
  type BillingErrorCode,
  type Billing as BillingState,
  type CreditPack,
  type HistoryEntry,
  type Plan,
  type Subscription,
  type UpgradePreview,
} from "../../billing/billing-client";
import { useBillingClient } from "../../billing/context";
import {
  failingIsLatest,
  goneChangeScheduledAt,
  lendsNow,
  paidPeriodAt,
  payable,
  paymentDue,
  renewalNotIssued,
  type PaymentDue,
} from "../../billing/payment-due";
import { byEmails, PlanChoice } from "../../billing/PlanChoice";
import {
  billingActionFailure,
  billingReadFailure,
  ENDED_WITH_OPEN_INVOICE,
  formatCents,
  formatPrice,
  planEmails,
} from "../../billing/words";
import { Button } from "../../ui/Button";
import { formatCount, formatDate, formatDateTime } from "../../ui/format";
import { PageHeader, Panel, Section, SummaryItem } from "../../ui/layout";
import { useScrollToSection } from "../../ui/use-scroll-to-section";
import { ErrorState, LoadingState } from "../../ui/states";
import { Table } from "../../ui/Table";
import { useMounted } from "../../ui/use-mounted";
import { WebLink } from "../../ui/WebLink";
import { AuthorText } from "../../workflows/AuthorText";
import { useCurrentWorkspace, useWorkspacesClient } from "../../workspaces/current-workspace";
import { SESSION_ENDED, STILL_SIGNED_IN, useRereadAfterRefusal } from "../../workspaces/reread";
import {
  organizationOf,
  workspacesErrorCode,
  type Organization,
} from "../../workspaces/workspaces-client";

// The Billing page (ADR 0068): what an organization admin needs of the organization's billing.
// Its plan and the period's emails, a plan change (an upgrade is quoted, then confirmed; a plan
// with fewer emails is scheduled for the renewal), the customer portal for the payment method,
// invoices and cancelling, buying credit packs (ADR 0063), and the history of the admins' billing
// actions. The payment processor sends the admin back here, at `/billing?organization=<id>`, after
// a Checkout, a credit checkout or the portal. Only an organization admin can read its billing;
// anyone else is told who can.

const TITLE = "Billing";

/** After an upgrade is paid, when the page reads the billing once more for the processor's event. */
const UPGRADE_REREAD_MS = 5_000;

/** `/organizations/:organizationId/billing`: the page, for that organization. */
export function OrganizationBillingRedirect() {
  const { organizationId = "" } = useParams();
  return <Navigate to={`/billing?organization=${encodeURIComponent(organizationId)}`} replace />;
}

type Read =
  | { status: "loading" }
  | { status: "error"; message: string }
  /** The user is not an admin of the organization: billing.get would refuse them. */
  | { status: "not_admin" }
  | { status: "unavailable" }
  | {
      status: "ready";
      organization: Organization;
      billing: BillingState;
      /** Null when a read failed; the rest of the page still shows. */
      plans: Plan[] | null;
      history: HistoryEntry[] | null;
    };

type Ready = Extract<Read, { status: "ready" }>;

/** What an action did; an upgrade's says its plan is in force once the billing read shows it. */
interface Notice {
  text: string;
  /** The emails of the plan the action upgrades to; null for any other action. */
  upgradeTo: number | null;
  /** Whether it says why an action was refused, neutrally: green says only what was done. */
  refused: boolean;
}

/** Says what an action did; `upgradeTo` as in `Notice`. */
type Done = (message: string, upgradeTo?: number | null) => void;

/** Says why an action was refused when the form it came from goes once the billing is read again. */
type Refused = (message: string) => void;

/** What the processor's return address says happened. */
type ProcessorReturn = "checkout_completed" | "checkout_canceled" | "credits_purchased" | null;

function processorReturnOf(params: URLSearchParams): ProcessorReturn {
  const checkout = params.get("checkout");
  const credits = params.get("credits");
  if (checkout === "completed") return "checkout_completed";
  if (checkout === "canceled" || credits === "canceled") return "checkout_canceled";
  if (credits === "purchased") return "credits_purchased";
  return null;
}

/**
 * The page for the current workspace. A workspace switch starts it again, so nothing read or
 * done for the organization shown before is applied to the next one.
 */
export function Billing() {
  const workspace = useCurrentWorkspace();
  return <BillingPage key={workspace.id} />;
}

function BillingPage() {
  const [params, setParams] = useSearchParams();
  // The address is read once, on arrival, and then dropped: the organization it names stays
  // until the workspace changes, and a reload or a shared link does not say a return again.
  const [arrival] = useState(() => ({
    named: params.get("organization"),
    returned: processorReturnOf(params),
  }));
  useEffect(() => {
    if ([...params.keys()].length > 0) setParams({}, { replace: true });
  }, [params, setParams]);

  const { read, reload, refresh } = useBillingRead(arrival.named);
  const [notice, setNotice] = useState<Notice>({ text: "", upgradeTo: null, refused: false });
  // A return's notice is about the page as it opened: once an action has spoken, it is gone.
  const [acted, setActed] = useState(false);
  const noticeRef = useRef<HTMLParagraphElement>(null);
  const [focusNotice, setFocusNotice] = useState(0);
  useEffect(() => {
    if (focusNotice > 0) noticeRef.current?.focus();
  }, [focusNotice]);

  /** Says what an action did, or why it was refused, moves the focus there, and reads the billing again. */
  const say = useCallback(
    (said: Notice) => {
      setNotice(said);
      setActed(true);
      setFocusNotice((n) => n + 1);
      refresh();
    },
    [refresh],
  );
  const done: Done = useCallback(
    (text, upgradeTo = null) => say({ text, upgradeTo, refused: false }),
    [say],
  );
  const refused: Refused = useCallback(
    (text) => say({ text, upgradeTo: null, refused: true }),
    [say],
  );

  const ready = read.status === "ready" ? read : null;
  const upgraded =
    notice.upgradeTo !== null &&
    ready?.billing.subscription?.plan?.emailsPerMonth === notice.upgradeTo;
  // Once in force it is said for good: the plan may change again before the next action.
  useEffect(() => {
    if (!upgraded) return;
    setNotice((said) =>
      said.upgradeTo === null
        ? said
        : {
            text: `The plan changed to ${planEmails({ emailsPerMonth: said.upgradeTo })}.`,
            upgradeTo: null,
            refused: false,
          },
    );
  }, [upgraded]);
  return (
    <div className="page stack">
      <PageHeader
        title={TITLE}
        description={
          ready === null ? (
            "One plan covers every workspace of an organization. Its admins choose the plan and pay for it here."
          ) : (
            <>
              Organization <AuthorText>{ready.organization.name}</AuthorText>. Its plan covers{" "}
              <WorkspaceNames organization={ready.organization} />.
            </>
          )
        }
      />
      {ready === null || acted ? null : (
        <ReturnNotice returned={arrival.returned} read={ready} onCheckAgain={refresh} />
      )}
      {/* Always mounted, so a screen reader announces what an action says in it. */}
      <p
        className={notice.refused ? "subscribe-notice" : "notice"}
        role="status"
        ref={noticeRef}
        tabIndex={-1}
      >
        {notice.text}
      </p>
      <BillingBody
        read={read}
        named={arrival.named !== null}
        reload={reload}
        refresh={refresh}
        done={done}
        refused={refused}
        clearNotice={() => setNotice({ text: "", upgradeTo: null, refused: false })}
      />
    </div>
  );
}

function WorkspaceNames({ organization }: { organization: Organization }) {
  const open = organization.workspaces.filter((w) => !w.closed);
  if (open.length === 0) return <>no open workspace</>;
  return (
    <>
      {open.map((w, index) => (
        <span key={w.id}>
          {index === 0 ? "" : ", "}
          <AuthorText>{w.name}</AuthorText>
        </span>
      ))}
    </>
  );
}

/** What a return from the processor says, once the billing it is about is read. */
function ReturnNotice({
  returned,
  read,
  onCheckAgain,
}: {
  returned: ProcessorReturn;
  read: Ready;
  onCheckAgain: () => void;
}) {
  switch (returned) {
    case null:
      return null;
    case "checkout_completed":
      return read.billing.standing === "subscribed" ? (
        <div className="notice stack-tight" role="status">
          <p>Your subscription is active. Thank you.</p>
          <div>
            <Link className="button button-primary" to="/">
              Go to the Overview
            </Link>
          </div>
        </div>
      ) : (
        <div className="subscribe-notice stack-tight" role="status">
          <p>
            Your payment is not confirmed yet. If you paid, it can take a few minutes to arrive:
            check again before you pay again.
          </p>
          <div>
            <Button size="small" onClick={onCheckAgain}>
              Check again
            </Button>
          </div>
        </div>
      );
    case "checkout_canceled":
      return (
        <p className="subscribe-notice" role="status">
          You left the checkout before paying. Nothing was charged.
        </p>
      );
    case "credits_purchased":
      return (
        <p className="notice" role="status">
          Thank you. The credits are added once the payment is confirmed.
        </p>
      );
  }
}

function BillingBody({
  read,
  named,
  reload,
  refresh,
  done,
  refused,
  clearNotice,
}: {
  read: Read;
  /** The address named the organization, which may not be the current workspace's. */
  named: boolean;
  reload: () => void;
  refresh: () => void;
  done: Done;
  refused: Refused;
  clearNotice: () => void;
}) {
  const workspace = useCurrentWorkspace();
  switch (read.status) {
    case "loading":
      return <LoadingState label="Loading the billing" />;
    case "error":
      return (
        <ErrorState title="Could not read the billing" onRetry={reload}>
          {read.message}
        </ErrorState>
      );
    case "not_admin":
      return named ? (
        <p className="muted">
          You are not an admin of that organization, so its billing is not shown. Only its admins
          see it.
        </p>
      ) : (
        <p className="muted">
          The billing of the organization that pays for <AuthorText>{workspace.name}</AuthorText> is
          managed by its admins. Being an admin of a workspace does not make you one. Ask the person
          who set up this workspace.
        </p>
      );
    case "unavailable":
      return (
        <p className="muted">
          This installation sells no plans, so there is no billing to show. Sending is not limited
          by a plan here.
        </p>
      );
    case "ready":
      return (
        <BillingReady
          read={read}
          refresh={refresh}
          done={done}
          refused={refused}
          clearNotice={clearNotice}
        />
      );
  }
}

/**
 * Reads the organization the page shows (the one `named` names, else the current workspace's),
 * then its billing, plans and history. `refresh` reads them again and keeps the page meanwhile.
 * Back on the tab, or on the page by the browser's Back, as after a payment, they are read again
 * too, unless a read is in flight, and what is shown is kept where that read fails; the plans on
 * offer are not read again then. A read answered after the page is gone, or after a newer read
 * began, is dropped.
 */
function useBillingRead(named: string | null): {
  read: Read;
  reload: () => void;
  refresh: () => void;
} {
  const workspace = useCurrentWorkspace();
  const workspaces = useWorkspacesClient();
  const billing = useBillingClient();
  const [read, setRead] = useState<Read>({ status: "loading" });
  const shown = useRef<Read>(read);
  shown.current = read;
  const generation = useRef(0);
  const inFlight = useRef(0);

  const load = useCallback(
    async (show: "loading" | "kept" | "kept_on_failure") => {
      const mine = ++generation.current;
      inFlight.current += 1;
      const settle = (next: Read) => {
        if (mine === generation.current) setRead(next);
      };
      if (show === "loading") settle({ status: "loading" });
      try {
        const organizations = await workspaces.listOrganizations();
        const organization =
          named === null
            ? organizationOf(organizations, workspace.id)
            : (organizations.find((o) => o.id === named) ?? null);
        if (organization === null) return settle({ status: "not_admin" });
        const held =
          show === "kept_on_failure" &&
          shown.current.status === "ready" &&
          shown.current.organization.id === organization.id
            ? shown.current
            : null;
        const [state, plans, history] = await Promise.all([
          billing.getBilling(organization.id),
          held?.plans ??
            billing
              .listPlans(organization.id)
              .then(byEmails)
              .catch(() => null),
          billing.listHistory(organization.id).catch(() => held?.history ?? null),
        ]);
        settle({ status: "ready", organization, billing: state, plans, history });
      } catch (error) {
        const code = billingErrorCode(error);
        if (code === "payments_unavailable") return settle({ status: "unavailable" });
        if (code === "not_found") return settle({ status: "not_admin" });
        if (show === "kept_on_failure") return;
        settle({ status: "error", message: billingReadFailure(error) });
      } finally {
        inFlight.current -= 1;
      }
    },
    [billing, workspaces, workspace.id, named],
  );

  useEffect(() => {
    void load("loading");
    return () => {
      generation.current += 1;
    };
  }, [load]);

  // With the layout, so the page listens from when it shows.
  const ready = read.status === "ready";
  useLayoutEffect(() => {
    if (!ready) return;
    const onFocus = () => {
      if (inFlight.current === 0) void load("kept_on_failure");
    };
    // From the browser's cache the page shows what it did when it was left.
    const onShow = (event: PageTransitionEvent) => {
      if (event.persisted) onFocus();
    };
    window.addEventListener("focus", onFocus);
    window.addEventListener("pageshow", onShow);
    return () => {
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("pageshow", onShow);
    };
  }, [ready, load]);

  return {
    read,
    reload: useCallback(() => void load("loading"), [load]),
    refresh: useCallback(() => void load("kept"), [load]),
  };
}

const STATUS_WORDS: Record<Subscription["status"], string> = {
  active: "Active",
  incomplete: "Waiting for the first payment",
  payment_due: "Payment due",
  unpaid: "Unpaid",
  paused: "Paused",
  ended: "Ended",
};

/** What the page's one boxed panel says of a payment that waits on an admin. */
function paymentNeeded(
  due: Exclude<PaymentDue, "renewing">,
  subscription: Subscription,
  billing: BillingState,
): string {
  const now = Date.now();
  switch (due) {
    case "renewal_failed":
      return renewalFailed(subscription, billing.balance, now);
    case "renewal_unconfirmed": {
      const waits =
        "The renewal's invoice is not paid yet: your bank may ask you to confirm the payment.";
      const lends = lendsNow(billing, now);
      if (lends === null) return waits;
      return lends
        ? `${waits} Its emails can be sent meanwhile, for a limited time.`
        : `${waits} The plan's emails are added once it is paid.`;
    }
    case "first":
      return "The first payment is not confirmed. The plan's emails are added once it is.";
    case "upgrade":
      return "The upgrade's invoice waits for payment. The plan stays as it is until it is paid, and the upgrade's emails are added then.";
    case "other":
      return subscription.unpaidInvoices.length > 0
        ? "An invoice waits for payment."
        : "The subscription has a payment due.";
  }
}

const RETRY_WORDS: Partial<Record<Subscription["status"], string>> = {
  payment_due: " and is tried again",
  unpaid: " and is not tried again by itself",
};

function renewalFailed(
  subscription: Subscription,
  balance: BillingState["balance"],
  now: number,
): string {
  const failed = `The renewal's payment failed${RETRY_WORDS[subscription.status] ?? ""}.`;
  const lendingEndsAt = subscription.failingRenewal?.lendingEndsAt ?? null;
  if (lendingEndsAt !== null && lendingEndsAt > now) {
    return `${failed} You can send from the plan's emails until ${formatDate(lendingEndsAt)} at the latest.`;
  }
  // The balance shows what can be sent: unread, or with a paid period, nothing has stopped that
  // this page knows of.
  if (balance === null || paidPeriodAt(balance, now) !== null) return failed;
  return `${failed} Sending from the plan's emails has stopped${failingIsLatest(subscription) ? " until it is paid" : ""}.`;
}

/** What an admin can do in the billing portal about the payment. */
function portalAdvice(due: PaymentDue, subscription: Subscription): string {
  if (!payable(subscription)) return "The invoices are in the billing portal.";
  return due === "renewal_failed"
    ? "Pay the invoice in the billing portal, or add a card there: adding one can pay the open invoice right away, though the portal mentions only future payments."
    : "Pay the invoice in the billing portal.";
}

/** The renewal in progress, which asks nothing of the admin. */
function renewingNote(subscription: Subscription, billing: BillingState): string {
  const now = Date.now();
  const lends = lendsNow(billing, now) ? " Its emails can already be sent." : "";
  return renewalNotIssued(subscription, now)
    ? `The renewal's invoice is not issued yet, so there is nothing to pay.${lends}`
    : `The renewal's payment is being collected, usually within a few hours.${lends} Nothing is needed from you unless your bank asks you to confirm the payment, in the billing portal.`;
}

/** The ID of the Buy credits section, which the Plan section links to. */
const BUY_CREDITS_ID = "buy-credits";
const SECTION_IDS = [BUY_CREDITS_ID];

function BillingReady({
  read,
  refresh,
  done,
  refused,
  clearNotice,
}: {
  read: Ready;
  refresh: () => void;
  done: Done;
  refused: Refused;
  clearNotice: () => void;
}) {
  const { organization, billing, plans, history } = read;
  const subscription = billing.subscription;
  const portal = usePortal(organization.id, refresh);
  const [quote, setQuote] = useState<UpgradePreview | null>(null);
  // A paid upgrade's plan, until the processor's report puts it in force.
  const [confirming, setConfirming] = useState<number | null>(null);
  const due = subscription === null ? null : paymentDue(subscription, Date.now());
  const goneChangeAt = goneChangeScheduledAt(billing, history, Date.now());
  useEffect(() => {
    if (confirming !== null && subscription?.plan?.emailsPerMonth === confirming) {
      setConfirming(null);
    }
  }, [confirming, subscription?.plan?.emailsPerMonth]);
  const awaitingUpgrade =
    confirming !== null && subscription?.plan?.emailsPerMonth !== confirming ? confirming : null;

  // The page's one boxed panel: an open quote holds its own payment, so it stays; an upgrade just
  // paid is not asked for again while its report is on the way.
  const waiting =
    quote !== null || due === "renewing" || (due === "upgrade" && awaitingUpgrade !== null)
      ? null
      : due;

  useScrollToSection(SECTION_IDS);

  // A paid upgrade's plan shows once the processor's event is recorded: read once more later.
  const [rereadAt, setRereadAt] = useState(0);
  useEffect(() => {
    if (rereadAt === 0) return;
    const timer = setTimeout(refresh, UPGRADE_REREAD_MS);
    return () => clearTimeout(timer);
  }, [rereadAt, refresh]);

  return (
    <>
      {subscription !== null && waiting !== null ? (
        <Panel title="A payment needs you">
          <div className="stack-tight">
            <p>
              {paymentNeeded(waiting, subscription, billing)} {portalAdvice(waiting, subscription)}
            </p>
            <PortalButton portal={portal} />
          </div>
        </Panel>
      ) : null}
      {quote === null ? null : (
        <UpgradeQuote
          organizationId={organization.id}
          quote={quote}
          inForce={subscription?.plan?.emailsPerMonth === quote.plan.emailsPerMonth}
          onClose={(message, outcome) => {
            setQuote(null);
            done(message, outcome === "kept" ? null : quote.plan.emailsPerMonth);
            if (outcome === "paid") {
              setConfirming(quote.plan.emailsPerMonth);
              setRereadAt(Date.now());
            }
          }}
          refresh={refresh}
        />
      )}
      <Section title="Plan">
        <div className="stack">
          {subscription === null ? (
            <p className="muted">
              This organization has no subscription. Open one of its workspaces to choose a plan.
            </p>
          ) : (
            <PlanSummary
              organizationId={organization.id}
              subscription={subscription}
              done={done}
              refresh={refresh}
            />
          )}
          {subscription !== null && due === "renewing" ? (
            <p>{renewingNote(subscription, billing)}</p>
          ) : null}
          {goneChangeAt === null ? null : (
            <p>
              The plan change scheduled on {formatDate(goneChangeAt)} no longer shows as scheduled.{" "}
              {subscription?.endsAtRenewal
                ? "Cancelling the subscription drops a scheduled change. If you keep the subscription, schedule the change again."
                : "Cancelling the subscription in the billing portal drops a scheduled change, and keeping it later does not bring the change back. To make the change, schedule it again."}
            </p>
          )}
          {subscription?.status === "ended" && subscription.unpaidInvoices.length > 0 ? (
            <p>{ENDED_WITH_OPEN_INVOICE}</p>
          ) : null}
          {billing.creditPack === null ? null : (
            // Before the portal, which sells no credits: the way to send more without changing the plan is named first.
            <p>
              Need more emails this period? <Link to={`#${BUY_CREDITS_ID}`}>Buy credits</Link>{" "}
              without changing the plan.
            </p>
          )}
          {subscription !== null && subscription.status !== "ended" && waiting === null ? (
            <div className="stack-tight">
              <p className="muted">
                The payment method, the invoices and cancelling the subscription are in the billing
                portal of our payment processor. It brings you back here.
              </p>
              <PortalButton portal={portal} />
            </div>
          ) : null}
        </div>
      </Section>
      <Section title="This period">
        <PeriodSummary billing={billing} />
      </Section>
      {/* The server answers a pack exactly when credits.checkout would sell this organization one. */}
      {billing.creditPack === null ? null : (
        <Section title="Buy credits" id={BUY_CREDITS_ID}>
          <BuyCredits
            organizationId={organization.id}
            pack={billing.creditPack}
            refused={refused}
            refresh={refresh}
          />
        </Section>
      )}
      {subscription === null ? null : (
        <Section title="Change the plan">
          <PlanChange
            // A new plan or scheduled change is a new form: no choice outlives what it was for.
            key={`${subscription.plan?.emailsPerMonth}:${subscription.scheduledChange?.at}`}
            organizationId={organization.id}
            subscription={subscription}
            due={due}
            plans={plans}
            quoting={quote !== null}
            awaitingUpgrade={awaitingUpgrade}
            onQuote={(preview) => {
              clearNotice();
              setQuote(preview);
            }}
            done={done}
            refresh={refresh}
          />
        </Section>
      )}
      <Section title="History">
        <BillingHistory history={history} />
      </Section>
      <Section title="Organization name">
        {/* A name read anew starts the form again, so Save never sends back a name replaced elsewhere. */}
        <OrganizationName
          key={`${organization.id}:${organization.name}`}
          organization={organization}
          done={done}
        />
      </Section>
    </>
  );
}

/**
 * Why a rename was refused: the API's code, `still_signed_in` once the session check after an
 * unauthorized answer finds the user signed in, or `unexpected` for no answer or another code.
 */
type RenameRefusal =
  | "validation_error"
  | "forbidden"
  | "not_found"
  | "unauthorized"
  | "still_signed_in"
  | "unexpected";

const RENAME_MESSAGES: Record<RenameRefusal, string> = {
  // Core's display-name rules: 1 to 100 characters once trimmed, with no control, format, or
  // separator characters, which tabs, line breaks and invisible characters are, in plain words.
  validation_error:
    "Give the organization a name of up to 100 characters, with no tabs, line breaks or invisible characters.",
  forbidden: "Only the organization's admins can rename it.",
  not_found: "You are no longer an admin of this organization, or it is gone. Reload the page.",
  unauthorized: SESSION_ENDED,
  still_signed_in: STILL_SIGNED_IN,
  // A rename is idempotent: one whose answer was lost is safe to send again.
  unexpected: "The name may have been saved. Save it again: saving the same name twice is safe.",
};

function renameRefusal(error: unknown): RenameRefusal {
  const code = workspacesErrorCode(error);
  return code === "validation_error" ||
    code === "forbidden" ||
    code === "not_found" ||
    code === "unauthorized"
    ? code
    : "unexpected";
}

/**
 * The organization's name, which its admins see beside its workspaces, and a form to rename it
 * with the workspace-name rules. A rename says so in the page's notice, which reads the
 * organization again.
 */
function OrganizationName({ organization, done }: { organization: Organization; done: Done }) {
  const client = useWorkspacesClient();
  const reread = useRereadAfterRefusal();
  const [name, setName] = useState(organization.name);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<RenameRefusal | null>(null);
  const errorId = useId();
  const hintId = useId();
  const fieldId = useId();

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    const trimmed = name.trim();
    // `required` lets a name of spaces through; the API would refuse it.
    if (trimmed === "") {
      setRefusal("validation_error");
      return;
    }
    setBusy(true);
    setRefusal(null);
    try {
      const renamed = await client.renameOrganization(organization.id, trimmed);
      setName(renamed.name);
      done(`Renamed to ${renamed.name}.`);
    } catch (caught) {
      setRefusal(renameRefusal(caught));
      // Called only once the session check finds the user still signed in.
      reread(caught, () =>
        setRefusal((shown) => (shown === "unauthorized" ? "still_signed_in" : shown)),
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="stack" onSubmit={(event) => void onSubmit(event)} aria-busy={busy}>
      {refusal === null ? null : (
        <p className="form-error" role="alert" id={errorId}>
          {RENAME_MESSAGES[refusal]}
        </p>
      )}
      <div className="field">
        <label htmlFor={fieldId}>Name</label>
        <input
          id={fieldId}
          className="input"
          type="text"
          required
          maxLength={100}
          autoComplete="organization"
          aria-invalid={refusal === "validation_error" ? true : undefined}
          aria-describedby={refusal === null ? hintId : `${errorId} ${hintId}`}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <p className="field-hint" id={hintId}>
          What its admins see beside its workspaces. It renames no workspace.
        </p>
      </div>
      <div>
        <Button type="submit" disabled={busy}>
          Save
        </Button>
      </div>
    </form>
  );
}

function PlanSummary({
  organizationId,
  subscription,
  done,
  refresh,
}: {
  organizationId: string;
  subscription: Subscription;
  done: Done;
  refresh: () => void;
}) {
  const client = useBillingClient();
  const reread = useRereadAfterRefusal();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function cancelChange() {
    setBusy(true);
    setError(null);
    try {
      const { cancelled } = await client.cancelPlanChange(organizationId);
      done(cancelled ? "The plan change is cancelled." : "No plan change was scheduled.");
    } catch (caught) {
      setError(billingActionFailure(caught, "The change could not be cancelled."));
      reread(caught, setError);
      if (billingErrorCode(caught) === "conflict") refresh();
    } finally {
      setBusy(false);
    }
  }

  const change = subscription.scheduledChange;
  return (
    <div className="stack-tight">
      {error === null ? null : (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <ul className="summary-list" aria-label="Plan">
        <SummaryItem label="Plan">
          {subscription.plan === null
            ? "A plan no longer on offer"
            : `${planEmails(subscription.plan)}, ${formatPrice(subscription.plan)} a month`}
        </SummaryItem>
        <SummaryItem label="Status">{STATUS_WORDS[subscription.status]}</SummaryItem>
        {subscription.status === "ended" && subscription.endedAt !== null ? (
          <SummaryItem label="Ended on">{formatDate(subscription.endedAt)}</SummaryItem>
        ) : subscription.renewsAt === null ? null : (
          <SummaryItem label={subscription.endsAtRenewal ? "Ends on" : "Renews on"}>
            {formatDate(subscription.renewsAt)}
          </SummaryItem>
        )}
        {change === null ? null : (
          <SummaryItem label="Next plan">
            <span className="stack-tight">
              <span>
                {change.plan === null
                  ? "Another plan"
                  : `${planEmails(change.plan)}, ${formatPrice(change.plan)} a month,`}{" "}
                from {formatDate(change.at)}
              </span>
              <span className="muted">
                Cancelling the subscription drops this change, and keeping it later does not bring
                the change back.
              </span>
              <span>
                <Button size="small" disabled={busy} onClick={() => void cancelChange()}>
                  {busy ? "Cancelling…" : "Cancel the change"}
                </Button>
              </span>
            </span>
          </SummaryItem>
        )}
      </ul>
    </div>
  );
}

function PeriodSummary({ billing }: { billing: BillingState }) {
  const balance = billing.balance;
  if (balance === null) {
    return (
      <p className="muted">
        This period's emails could not be read just now. The plan and its payments are not affected.
        Reload the page to try again.
      </p>
    );
  }
  const allowance = balance.allowance;
  const now = Date.now();
  // The budget holds an ended period until the next one is pushed, and may hold one not yet
  // begun; either counts nothing left, so only its dates are said.
  const outside = allowance !== null && (allowance.end <= now || allowance.start > now);
  return (
    <div className="stack-tight">
      <ul className="summary-list" aria-label="This period">
        {allowance === null ? (
          <SummaryItem label="Emails">No emails this period</SummaryItem>
        ) : outside ? (
          <SummaryItem label={allowance.end <= now ? "Last period" : "Next period"}>
            {formatDate(allowance.start)} to {formatDate(allowance.end)}
          </SummaryItem>
        ) : (
          <>
            <SummaryItem label="Used">
              <span className="numeric">
                {formatCount(allowance.emails - allowance.left)} of {formatCount(allowance.emails)}
              </span>
            </SummaryItem>
            <SummaryItem label="Left">
              <span className="numeric">{formatCount(allowance.left)}</span>
            </SummaryItem>
            <SummaryItem label="Period">
              {formatDate(allowance.start)} to {formatDate(allowance.end)}
            </SummaryItem>
          </>
        )}
        <SummaryItem label="Credits left">
          <span className="numeric">{formatCount(balance.creditsLeft)}</span>
        </SummaryItem>
      </ul>
      <p className="muted">
        {allowance === null || !outside
          ? "Used counts the emails sent and those being sent. "
          : allowance.start > now
            ? "The next period has not begun. "
            : billing.subscription?.status === "ended"
              ? "The last period has ended. "
              : billing.subscription?.unpaidInvoices.some((i) => i.kind === "renewal")
                ? "The last period has ended; the plan's emails are added once the renewal is paid. "
                : "The last period has ended; the next one starts with the plan's renewal. "}
        {billing.subscription?.status !== "ended"
          ? "Sends use the period's emails first, then credits. When both run out, emails wait until the next period or a larger plan."
          : allowance === null || outside
            ? "Sends use credits, while there are any."
            : "Sends use the period's emails first, then credits."}
      </p>
    </div>
  );
}

/** "3 packs: 30,000 credits". */
function packWords(packs: number, pack: CreditPack): string {
  return `${packs} ${packs === 1 ? "pack" : "packs"}: ${formatCount(packs * pack.credits)} credits`;
}

/**
 * What the page says above the form of a credit checkout that was refused; a refusal that means
 * the organization may not buy now is said as the page's notice instead (`NOT_FOR_SALE_REFUSALS`).
 */
function creditCheckoutFailure(error: unknown): string {
  switch (billingErrorCode(error)) {
    case "validation_error":
      return "That number of packs is not sold. The page now shows the packs on sale.";
    default:
      return billingActionFailure(error, "The checkout could not be opened.");
  }
}

/**
 * The refusals that mean the organization may not buy now: said as the page's notice, and the
 * billing is read again, which answers no pack then, so the form goes.
 */
const NOT_FOR_SALE_REFUSALS: Partial<Record<BillingErrorCode, string>> = {
  payments_unavailable: "Credits are not sold here.",
  conflict:
    "The organization has no open workspace, so it can buy no credits. Nothing was charged.",
  subscription_required:
    "Credits are sold only while the plan is paid for. Once its payment is confirmed, reload the page to buy them.",
};

/**
 * Credit packs, bought on the processor's hosted checkout, which shows the price: the packs the
 * API sells, with their credits, expiry and refund terms.
 */
function BuyCredits({
  organizationId,
  pack,
  refused,
  refresh,
}: {
  organizationId: string;
  pack: CreditPack;
  refused: Refused;
  refresh: () => void;
}) {
  const client = useBillingClient();
  const reread = useRereadAfterRefusal();
  const fieldId = useId();
  const hintId = useId();
  const [chosen, setPacks] = useState(1);
  // A re-read after validation_error may lower maxPacks below the earlier choice.
  const packs = Math.min(chosen, pack.maxPacks);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useMounted();

  useEndBusyOnReturn(setBusy);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const { url } = await client.startCreditCheckout(organizationId, packs);
      if (mounted()) window.location.assign(url);
    } catch (caught) {
      setBusy(false);
      const code = billingErrorCode(caught);
      const notForSale = code === null ? undefined : NOT_FOR_SALE_REFUSALS[code];
      if (notForSale !== undefined) {
        refused(notForSale);
        return;
      }
      setError(creditCheckoutFailure(caught));
      reread(caught, setError);
      if (code === "validation_error") refresh();
    }
  }

  return (
    <form className="stack" onSubmit={(event) => void onSubmit(event)} aria-busy={busy}>
      <p className="muted">
        Credits let any workspace of the organization send beyond the plan's emails.
      </p>
      {error === null ? null : (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="field credit-packs">
        <label htmlFor={fieldId}>Packs</label>
        <select
          id={fieldId}
          className="select"
          value={packs}
          disabled={busy}
          aria-describedby={hintId}
          onChange={(event) => setPacks(Number(event.target.value))}
        >
          {Array.from({ length: pack.maxPacks }, (_, index) => index + 1).map((n) => (
            <option key={n} value={n}>
              {packWords(n, pack)}
            </option>
          ))}
        </select>
        <p className="field-hint" id={hintId}>
          The checkout shows the price before you pay. Credits expire {pack.expiryDays} days after
          payment and are non-refundable, except where the law requires.
        </p>
      </div>
      <div>
        <Button type="submit" disabled={busy}>
          {busy ? "Opening the checkout…" : "Continue to checkout"}
        </Button>
      </div>
    </form>
  );
}

/**
 * Ends a redirect's busy state when the browser's Back brings the page from its cache, as from
 * the processor's checkout or portal, so its button works again.
 */
function useEndBusyOnReturn(setBusy: (busy: boolean) => void) {
  useEffect(() => {
    const onShow = (event: PageTransitionEvent) => {
      if (event.persisted) setBusy(false);
    };
    window.addEventListener("pageshow", onShow);
    return () => window.removeEventListener("pageshow", onShow);
  }, [setBusy]);
}

function usePortal(organizationId: string, refresh: () => void) {
  const client = useBillingClient();
  const reread = useRereadAfterRefusal();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useMounted();

  useEndBusyOnReturn(setBusy);

  async function open() {
    setBusy(true);
    setError(null);
    try {
      const { url } = await client.openPortal(organizationId);
      if (mounted()) window.location.assign(url);
    } catch (caught) {
      setBusy(false);
      setError(billingActionFailure(caught, "The billing portal could not be opened."));
      reread(caught, setError);
      if (billingErrorCode(caught) === "conflict") refresh();
    }
  }
  return { busy, error, open };
}

function PortalButton({ portal }: { portal: ReturnType<typeof usePortal> }) {
  return (
    <div className="stack-tight">
      {portal.error === null ? null : (
        <p className="form-error" role="alert">
          {portal.error}
        </p>
      )}
      <div>
        <Button disabled={portal.busy} onClick={() => void portal.open()}>
          {portal.busy ? "Opening the billing portal…" : "Open the billing portal"}
        </Button>
      </div>
    </div>
  );
}

/** Why the plan cannot change now, in words; null when it can. */
function noChangeReason(subscription: Subscription, due: PaymentDue | null): string | null {
  const ends = subscription.renewsAt === null ? "its renewal" : formatDate(subscription.renewsAt);
  if (subscription.status === "ended") {
    return "The subscription has ended. Open a workspace of this organization to choose a plan again.";
  }
  if (subscription.endsAtRenewal) {
    return `The subscription is cancelled, so it ends on ${ends} and its plan cannot change. To keep it, renew it in the billing portal.`;
  }
  if (subscription.status === "paused") {
    return "The subscription is paused. Resume it in the billing portal before you change the plan.";
  }
  if (due === "renewing") return "The plan can change once the renewal's payment is confirmed.";
  if (subscription.status !== "active" || due !== null) {
    return "The plan can change once the payment due is made, above.";
  }
  if (subscription.plan === null) {
    return "The current plan is no longer on offer, so it cannot change here. The billing portal can cancel it.";
  }
  return null;
}

/** What the chosen plan would do: the form's hint, its button and its action follow from it. */
type Intent = "none" | "upgrade" | "upgrade_blocked" | "downgrade";

function intentOf(plan: Plan | null, subscription: Subscription): Intent {
  const current = subscription.plan;
  if (plan === null || current === null || plan.emailsPerMonth === current.emailsPerMonth) {
    return "none";
  }
  if (plan.emailsPerMonth < current.emailsPerMonth) return "downgrade";
  return subscription.scheduledChange === null ? "upgrade" : "upgrade_blocked";
}

const BUTTON_WORDS: Record<Intent, { idle: string; busy: string }> = {
  none: { idle: "Change the plan", busy: "Changing…" },
  upgrade: { idle: "Preview the upgrade", busy: "Previewing…" },
  upgrade_blocked: { idle: "Preview the upgrade", busy: "Previewing…" },
  downgrade: { idle: "Switch at renewal", busy: "Scheduling…" },
};

function hintOf(intent: Intent, subscription: Subscription): string {
  switch (intent) {
    case "none":
      return "Choose a plan. A larger one starts now, and a smaller one at the renewal.";
    case "upgrade":
      return "An upgrade starts now: you see the charge for the rest of this period before you confirm.";
    case "upgrade_blocked":
      return "A plan change is scheduled. Cancel it, under Plan, before you upgrade.";
    case "downgrade":
      return `A plan with fewer emails starts at the renewal${subscription.renewsAt === null ? "" : `, on ${formatDate(subscription.renewsAt)}`}. Nothing is charged now.`;
  }
}

function PlanChange({
  organizationId,
  subscription,
  due,
  plans,
  quoting,
  awaitingUpgrade,
  onQuote,
  done,
  refresh,
}: {
  organizationId: string;
  subscription: Subscription;
  due: PaymentDue | null;
  plans: Plan[] | null;
  quoting: boolean;
  /** A paid upgrade's emails, while its plan is not yet in force. */
  awaitingUpgrade: number | null;
  onQuote: (preview: UpgradePreview) => void;
  done: Done;
  refresh: () => void;
}) {
  const client = useBillingClient();
  const reread = useRereadAfterRefusal();
  const hintId = useId();
  const [chosen, setChosen] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (awaitingUpgrade !== null) {
    return (
      <div className="stack-tight">
        <p className="muted">
          The upgrade to {planEmails({ emailsPerMonth: awaitingUpgrade })} is being confirmed by the
          payment processor. The plan can change again once it shows here.
        </p>
        <div>
          <Button size="small" onClick={refresh}>
            Check again
          </Button>
        </div>
      </div>
    );
  }
  const reason = noChangeReason(subscription, due);
  if (reason !== null) return <p className="muted">{reason}</p>;
  if (plans === null) {
    return (
      <p className="muted">The plans could not be read just now. Reload the page to try again.</p>
    );
  }

  const current = subscription.plan?.emailsPerMonth ?? null;
  const scheduled = subscription.scheduledChange;
  const plan = plans.find((p) => p.emailsPerMonth === chosen) ?? null;
  const intent = intentOf(plan, subscription);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (plan === null || busy || (intent !== "upgrade" && intent !== "downgrade")) return;
    setBusy(true);
    setError(null);
    try {
      if (intent === "upgrade") {
        onQuote(await client.previewUpgrade(organizationId, plan.emailsPerMonth));
      } else {
        const { scheduledChange } = await client.schedulePlanChange(
          organizationId,
          plan.emailsPerMonth,
        );
        done(
          `The plan changes to ${planEmails(scheduledChange.plan)} on ${formatDate(scheduledChange.at)}. Until then it stays as it is.`,
        );
      }
    } catch (caught) {
      const code = billingErrorCode(caught);
      setError(
        code === "conflict"
          ? intent === "upgrade"
            ? "The upgrade cannot be previewed now: a plan change is scheduled, an invoice waits for payment, or this period's payment is not recorded yet. The page now shows where it stands."
            : "The change cannot be scheduled now. The page now shows where it stands."
          : billingActionFailure(
              caught,
              intent === "upgrade"
                ? "The upgrade could not be previewed."
                : "The change could not be scheduled.",
            ),
      );
      reread(caught, setError);
      if (code === "conflict" || code === "validation_error") refresh();
    } finally {
      setBusy(false);
    }
  }

  const words = BUTTON_WORDS[intent];
  return (
    <form className="stack" onSubmit={(event) => void onSubmit(event)} aria-busy={busy}>
      {error === null ? null : (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <PlanChoice
        plans={plans}
        selected={chosen ?? current}
        isDisabled={(p) =>
          quoting ||
          p.emailsPerMonth === current ||
          p.emailsPerMonth === scheduled?.plan?.emailsPerMonth
        }
        isMarked={(p) =>
          p.emailsPerMonth === current || p.emailsPerMonth === scheduled?.plan?.emailsPerMonth
        }
        onChoose={setChosen}
        describedBy={hintId}
        mark={(p) =>
          p.emailsPerMonth === current ? (
            <span className="plan-current"> Current plan</span>
          ) : scheduled !== null && p.emailsPerMonth === scheduled.plan?.emailsPerMonth ? (
            <span className="plan-current"> From {formatDate(scheduled.at)}</span>
          ) : null
        }
      />
      <p className="field-hint" id={hintId}>
        {hintOf(intent, subscription)}
      </p>
      <div>
        <Button
          type="submit"
          variant="primary"
          disabled={busy || quoting || (intent !== "upgrade" && intent !== "downgrade")}
        >
          {busy ? words.busy : words.idle}
        </Button>
      </div>
    </form>
  );
}

/**
 * An upgrade's quote, in the page's one boxed panel: what confirming it charges and adds. After
 * an unknown outcome only the same quote can be confirmed again, since the server keeps its claim
 * and never upgrades twice for it; after a refusal it can only be closed.
 */
type QuoteState =
  | { step: "offered" }
  | { step: "unknown" }
  | { step: "refused"; message: string }
  | { step: "payment"; url: string };

/** How a quote closed: the plan kept, the upgrade submitted, or its payment made too. */
type QuoteOutcome = "kept" | "submitted" | "paid";

function UpgradeQuote({
  organizationId,
  quote,
  inForce,
  onClose,
  refresh,
}: {
  organizationId: string;
  quote: UpgradePreview;
  /** Whether the billing read shows the subscription on the quote's plan. */
  inForce: boolean;
  /** Closes the quote with what the page then says. */
  onClose: (message: string, outcome: QuoteOutcome) => void;
  refresh: () => void;
}) {
  const client = useBillingClient();
  const reread = useRereadAfterRefusal();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const linkRef = useRef<HTMLSpanElement>(null);
  const [state, setState] = useState<QuoteState>({ step: "offered" });
  // Once a try got no answer, the upgrade may have gone through: the page never says it did not.
  const [triedUnknown, setTriedUnknown] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const target = planEmails(quote.plan);

  useEffect(() => {
    headingRef.current?.focus();
  }, []);
  useEffect(() => {
    if (state.step === "payment") linkRef.current?.querySelector("a")?.focus();
  }, [state.step]);

  // Its payment was made, as in another tab: the link has nothing left to pay. A quote with no
  // answer stays, since only confirming it again records what it bought.
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  const paidElsewhere = inForce && state.step === "payment";
  useEffect(() => {
    if (paidElsewhere) close.current(`The upgrade to ${target} is submitted.`, "submitted");
  }, [paidElsewhere, target]);

  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      const outcome = await client.confirmUpgrade(organizationId, quote.quoteId);
      if (outcome.paymentStatus === "paid") {
        onClose(
          `The upgrade to ${target} is paid. The plan shows it once the payment processor confirms it, usually within a minute.`,
          "paid",
        );
      } else if (outcome.paymentUrl !== null) {
        setState({ step: "payment", url: outcome.paymentUrl });
        refresh();
      } else {
        onClose(
          `The upgrade to ${target} is submitted. Its emails are added once the payment is confirmed.`,
          "submitted",
        );
      }
    } catch (caught) {
      switch (billingErrorCode(caught)) {
        case "payment_processor_failed":
          setTriedUnknown(true);
          setState({ step: "unknown" });
          refresh();
          break;
        case "conflict":
          setState({
            step: "refused",
            message: triedUnknown
              ? "The quote cannot be confirmed again: its upgrade may already be submitted. The plan shows it once the payment processor confirms it; the page now shows where it stands."
              : "The upgrade could not be confirmed: the quote expired or was used, another upgrade is being confirmed, an invoice waits for payment, or the payment processor refused it. The page now shows where it stands.",
          });
          refresh();
          break;
        case "not_found":
          setState({
            step: "refused",
            message: "This quote is not on record. Close it and preview the upgrade again.",
          });
          break;
        case "unauthorized":
        case "forbidden":
        case "validation_error":
        case "payments_unavailable":
          // Refused before the quote was claimed: nothing was tried.
          setError(billingActionFailure(caught, "The upgrade could not be confirmed."));
          reread(caught, setError);
          break;
        default:
          // No answer, or one the page cannot read: the server may have claimed and sent it.
          setTriedUnknown(true);
          setState({ step: "unknown" });
          refresh();
      }
    } finally {
      setBusy(false);
    }
  }

  let body: ReactNode;
  switch (state.step) {
    case "offered":
    case "unknown":
      body = (
        <>
          {state.step === "unknown" ? (
            <p className="form-error" role="alert">
              No answer came back, so the upgrade may or may not have gone through. Confirm again:
              the same quote never upgrades twice.
            </p>
          ) : null}
          <p>
            You are charged {formatCents(quote.amountDueCents, quote.currency)} now, for the rest of
            this period. {formatCount(quote.emailsAdded)} emails are added to this period once it is
            paid, and the plan renews at {formatPrice(quote.plan)} a month.
          </p>
          <p className="muted">
            This quote can be confirmed until {formatDateTime(quote.expiresAt)}.
          </p>
          <div className="form-actions">
            <Button variant="primary" disabled={busy} onClick={() => void confirm()}>
              {busy
                ? "Confirming…"
                : state.step === "unknown"
                  ? "Confirm again"
                  : "Confirm the upgrade"}
            </Button>
            {state.step === "unknown" ? null : (
              <Button disabled={busy} onClick={() => onClose("The plan stays as it is.", "kept")}>
                Keep the current plan
              </Button>
            )}
          </div>
        </>
      );
      break;
    case "refused":
      body = (
        <>
          <p className="form-error" role="alert">
            {state.message}
          </p>
          <div>
            <Button
              onClick={() =>
                onClose(
                  triedUnknown
                    ? "The page shows the plan as the payment processor last reported it."
                    : "The plan stays as it is.",
                  "kept",
                )
              }
            >
              Close
            </Button>
          </div>
        </>
      );
      break;
    case "payment":
      body = (
        <>
          <p>
            The upgrade is submitted, and its payment needs you. Its emails are added once it is
            paid.
          </p>
          <p>
            <span ref={linkRef}>
              <WebLink href={state.url}>Complete the payment</WebLink>
            </span>
          </p>
          <div>
            <Button onClick={() => onClose(`The upgrade to ${target} is submitted.`, "submitted")}>
              Done
            </Button>
          </div>
        </>
      );
      break;
  }

  return (
    <Panel title={`Upgrade to ${target}`} headingRef={headingRef}>
      <div className="stack">
        {error === null ? null : (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        {body}
      </div>
    </Panel>
  );
}

const ACTION_WORDS: Record<HistoryEntry["action"], string> = {
  checkout_started: "Started a checkout",
  upgrade_confirmed: "Confirmed an upgrade",
  plan_change_scheduled: "Scheduled a plan change",
  plan_change_cancelled: "Cancelled a plan change",
  portal_opened: "Opened the billing portal",
};

function BillingHistory({ history }: { history: HistoryEntry[] | null }) {
  if (history === null) {
    return (
      <p className="muted">The history could not be read just now. Reload the page to try again.</p>
    );
  }
  return (
    <div className="stack-tight">
      <Table
        caption="Billing history"
        columns={["What", "When", "By"]}
        rows={history.map((entry) => [
          ACTION_WORDS[entry.action],
          formatDateTime(entry.at),
          entry.by === null ? <span className="muted">A deleted user</span> : entry.by.email,
        ])}
        empty={<p className="muted">No billing action yet.</p>}
        stackWhenNarrow
      />
      <p className="muted">
        The admins' billing actions, newest first. Invoices and payments are in the billing portal.
      </p>
    </div>
  );
}
