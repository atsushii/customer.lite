// SPDX-License-Identifier: AGPL-3.0-only
import "./audiences.css";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Audience, AudiencePreview, Page, ProjectClient } from "../../project/project-client";
import { NoProject } from "../../project/NoProject";
import { LoadMore, usePagedList } from "../../project/paged-list";
import { useProjectClient, useProjectRead } from "../../project/project-read";
import { readRefusal } from "../../project/refusals";
import { PageHeader } from "../../ui/layout";
import { Button } from "../../ui/Button";
import { Table } from "../../ui/Table";
import { ErrorState, LoadingState } from "../../ui/states";
import { CustomerLink } from "../customers/CustomerLink";
import { AuthorText } from "../../workflows/AuthorText";
import { useFocusAfterRender } from "../../ui/use-focus-after-render";
import { AudienceForm, operations } from "./AudienceForm";

async function readAudiences(client: ProjectClient, projectId: string, cursor?: string) {
  const result = await client.listAudiences(projectId, cursor ? { cursor } : {});
  return { items: result.audiences, nextCursor: result.nextCursor };
}
export function Audiences() {
  const { state, reload, refresh } = useProjectRead("audiences", readAudiences);
  return (
    <>
      <PageHeader title="Audiences" />
      {state.status === "no-project" ? (
        <NoProject />
      ) : state.status === "loading" ? (
        <LoadingState label="Loading audiences" />
      ) : state.status === "error" ? (
        <ErrorState title="Could not load audiences" onRetry={reload}>
          {readRefusal(state.code)}
        </ErrorState>
      ) : (
        <AudienceList
          key={state.projectId}
          first={state.data}
          projectId={state.projectId}
          refresh={refresh}
        />
      )}
    </>
  );
}
function AudienceList({
  first,
  projectId,
  refresh,
}: {
  first: Page<Audience>;
  projectId: string;
  refresh: () => void;
}) {
  const [selected, select] = useState<Audience | null>(null),
    client = useProjectClient();
  const { control, focusAfterRender } = useFocusAfterRender();
  const list = usePagedList(first, (cursor) => readAudiences(client, projectId, cursor));
  return (
    <div className="stack">
      <section className="section">
        <h2>Saved audiences</h2>
        {list.items.length === 0 ? (
          <p>No saved audiences yet.</p>
        ) : (
          <ul className="audience-list">
            {list.items.map((a) => (
              <li key={a.id}>
                <Button aria-pressed={selected?.id === a.id} onClick={() => select(a)}>
                  <AuthorText>{a.name}</AuthorText>
                </Button>
              </li>
            ))}
          </ul>
        )}
        <LoadMore list={list} noun={["audience", "audiences"]} />
      </section>
      {selected && (
        <AudienceMembers key={selected.id} audience={selected} heading={control("saved")} />
      )}
      <AudienceForm
        projectId={projectId}
        onSaved={(a) => {
          select(a);
          refresh();
          focusAfterRender("saved");
        }}
      />
    </div>
  );
}
function Conditions({ condition }: { condition: Audience["condition"] }) {
  if ("customerKeys" in condition)
    return <p>{condition.customerKeys.length} explicitly selected customers</p>;
  const rules =
    "all" in condition ? condition.all : "any" in condition ? condition.any : [condition];
  return (
    <div>
      <p>
        {rules.length === 1
          ? "Condition"
          : "any" in condition
            ? "Match any condition"
            : "Match all conditions"}
      </p>
      <ul className="tracking-list">
        {rules.map((rule, index) => (
          <li key={index}>
            {"event" in rule ? (
              <>
                <AuthorText mono>{rule.event}</AuthorText>{" "}
                {rule.operator === "performed" ? "performed" : "not performed"} in the last{" "}
                {Number(rule.within.slice(1, -1))} days
              </>
            ) : (
              <>
                <AuthorText mono>{rule.attribute}</AuthorText> {operations[rule.operator]}{" "}
                {"value" in rule &&
                  (rule.operator === "within_last" ||
                  rule.operator === "not_within_last" ||
                  rule.operator === "at_least_days_ago" ? (
                    <>{Number(String(rule.value).slice(1, -1))} days</>
                  ) : (
                    <AuthorText mono>{JSON.stringify(rule.value)}</AuthorText>
                  ))}
              </>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
function AudienceMembers({
  audience,
  heading,
}: {
  audience: Audience;
  heading: (node: HTMLElement | null) => void;
}) {
  const { state, reload } = useProjectRead("audience:" + audience.id, (client, project) =>
    client.previewAudience(project, { recipients: { inAudience: audience.id } }),
  );
  return (
    <section className="section">
      <h2 ref={heading} tabIndex={-1}>
        <AuthorText>{audience.name}</AuthorText>
      </h2>
      <Conditions condition={audience.condition} />
      {state.status === "ready" ? (
        <Matches first={state.data} projectId={state.projectId} audienceId={audience.id} />
      ) : state.status === "error" ? (
        <ErrorState title="Could not preview audience" onRetry={reload}>
          {readRefusal(state.code)}
        </ErrorState>
      ) : (
        <LoadingState label="Checking audience" />
      )}
    </section>
  );
}
const reasonWords = {
  unsubscribed: "Unsubscribed",
  suppressed: "Blocked",
  no_address: "No email address",
};
function Matches({
  first,
  projectId,
  audienceId,
}: {
  first: AudiencePreview;
  projectId: string;
  audienceId: string;
}) {
  const client = useProjectClient(),
    [filter, setFilter] = useState("all");
  const page = useMemo(() => ({ items: [first], nextCursor: first.nextCursor }), [first]);
  const list = usePagedList(page, async (cursor) => {
    const next = await client.previewAudience(projectId, {
      recipients: { inAudience: audienceId },
      cursor,
    });
    return { items: [next], nextCursor: next.nextCursor };
  });
  const count = useRef<HTMLParagraphElement>(null);
  const focusOnCompletion = useRef(false);
  useEffect(() => {
    if (list.status === "loading") return;
    if (!list.hasMore && focusOnCompletion.current && document.activeElement === document.body) {
      count.current?.focus();
    }
    focusOnCompletion.current = false;
  }, [list.status, list.hasMore]);
  const matches = list.items.flatMap((p) => p.matches),
    eligible = matches.filter((c) => !c.exclusions.length).length;
  const unknown = list.items.reduce((n, p) => n + p.unknown, 0);
  const shown = matches.filter(
    (c) =>
      filter === "all" ||
      (filter === "eligible" ? c.exclusions.length === 0 : c.exclusions.some((r) => r === filter)),
  );
  return (
    <div className="stack-tight">
      <p role="status" tabIndex={-1} ref={count}>
        {matches.length} matched · {eligible} eligible · {matches.length - eligible} excluded
        {list.hasMore ? " so far" : ""}
      </p>
      {unknown > 0 && (
        <p>
          {unknown} customers have incomplete event history.
          {first.fullyKnownFrom !== null
            ? " Full window available " + new Date(first.fullyKnownFrom).toLocaleString() + "."
            : ""}
        </p>
      )}
      <label className="field">
        Show customers
        <select className="select" value={filter} onChange={(e) => setFilter(e.target.value)}>
          <option value="all">All matches</option>
          <option value="eligible">Eligible</option>
          {Object.entries(reasonWords).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
      </label>
      <Table
        stackWhenNarrow
        caption="Audience members"
        columns={["Customer", "Email eligibility"]}
        rowKeys={shown.map((c) => c.id)}
        rows={shown.map((c) => [
          <CustomerLink id={c.id} />,
          c.exclusions.map((r) => reasonWords[r]).join(", ") || "Eligible",
        ])}
        empty={<p>No matching customers on the pages checked.</p>}
      />
      {list.status === "error" && (
        <p role="alert">Could not load the next page. {readRefusal(list.code)}</p>
      )}
      {list.hasMore && (
        <Button
          aria-disabled={list.status === "loading"}
          onClick={(event) => {
            if (list.status === "loading") return;
            focusOnCompletion.current = event.currentTarget === document.activeElement;
            list.loadMore();
          }}
        >
          {list.status === "loading" ? "Checking…" : "Check more customers"}
        </Button>
      )}
    </div>
  );
}
