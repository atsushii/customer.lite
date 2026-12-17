// SPDX-License-Identifier: AGPL-3.0-only
import type { TemplateData } from "../templates/render";
import { normalizeEmail } from "../email";
import { constantTimeEqual } from "../hash";
import type { CommandEnv, ProjectCommand, ProjectTx } from "../ports";
import { readPage, type Page, type PagePosition } from "../page";
import { produceMessageEvent } from "../messages/events";
import { updateMessage } from "../messages/transitions";
import type { Attributes, CustomerRecord } from "../records";
import { hashUnsubscribeToken } from "../unsubscribe/one-click";

export const upsertCustomer: ProjectCommand<
  { id: string; email?: string | null | undefined; attributes?: Attributes | undefined },
  CustomerRecord
> = async (tx, input, env) => {
  const now = env.clock.now();
  const existing = await tx.customers.get(input.id);
  const customer: CustomerRecord = existing
    ? {
        ...existing,
        email: input.email === undefined ? existing.email : input.email,
        attributes: { ...existing.attributes, ...input.attributes },
        updatedAt: now,
      }
    : {
        id: input.id,
        email: input.email ?? null,
        attributes: input.attributes ?? {},
        unsubscribedAt: null,
        createdAt: now,
        updatedAt: now,
      };
  await tx.customers.put(customer);
  return customer;
};

export const getCustomer: ProjectCommand<{ id: string }, CustomerRecord | null> = (tx, input) =>
  tx.customers.get(input.id);

/** Reads only the requested customer's preview data in the selected project (ADR 0072). */
export const getEmailPreviewData: ProjectCommand<
  { customerId: string; eventId?: string | undefined },
  TemplateData | null
> = async (tx, { customerId, eventId }) => {
  const customer = await tx.customers.get(customerId);
  if (customer === null) return null;
  const data = { id: customer.id, email: customer.email, attributes: customer.attributes };
  if (eventId === undefined) return { customer: data, event: null };
  const event = await tx.events.get(eventId);
  return event?.customerId === customerId ? { customer: data, event: event.properties } : null;
};

/**
 * The newest created customer whose email is `email`, compared in `normalizeEmail`'s form:
 * emails are not unique, and an address's case does not make it another address. The port
 * takes the address in that form (ADR 0058).
 */
export const getCustomerByEmail: ProjectCommand<{ email: string }, CustomerRecord | null> = (
  tx,
  input,
) => tx.customers.getByEmail(normalizeEmail(input.email));

/** A page of the project's customers, the newest created first. */
export const listCustomers: ProjectCommand<
  { limit: number; after: PagePosition | null },
  Page<CustomerRecord>
> = (tx, input) =>
  readPage(
    input.limit,
    (limit) => tx.customers.list({ limit, after: input.after }),
    (c) => ({ at: c.createdAt, id: c.id }),
  );

/** Records the customer's unsubscribe; an unsubscribed customer is returned unchanged. */
async function unsubscribe(
  tx: ProjectTx,
  env: CommandEnv,
  customer: CustomerRecord,
): Promise<CustomerRecord> {
  if (customer.unsubscribedAt !== null) return customer;
  const now = env.clock.now();
  const unsubscribed = { ...customer, unsubscribedAt: now, updatedAt: now };
  await tx.customers.put(unsubscribed);
  return unsubscribed;
}

export const unsubscribeCustomer: ProjectCommand<{ id: string }, CustomerRecord | null> = async (
  tx,
  input,
  env,
) => {
  const existing = await tx.customers.get(input.id);
  return existing === null ? null : unsubscribe(tx, env, existing);
};

/**
 * One-click unsubscribe (RFC 8058, ADR 0036): unsubscribes the customer of the
 * message whose latest attempt was sent with `token`. Every refusal (no such
 * message, no token, a wrong token, a deleted customer) is the same `not_found`,
 * so the answer reveals nothing about the project's messages or customers. The
 * message whose link unsubscribes the customer records it as its fact (ADR 0047);
 * a link used after the customer is already unsubscribed records nothing.
 */
export const unsubscribeByLink: ProjectCommand<
  { messageId: string; token: string },
  { status: "unsubscribed" | "not_found" }
> = async (tx, input, env) => {
  const message = await tx.messages.get(input.messageId);
  if (
    message?.unsubscribeTokenHash == null ||
    !constantTimeEqual(hashUnsubscribeToken(input.token), message.unsubscribeTokenHash)
  ) {
    return { status: "not_found" };
  }
  const customer = await tx.customers.get(message.customerId);
  if (customer === null) return { status: "not_found" };
  if (customer.unsubscribedAt === null) {
    const { unsubscribedAt } = await unsubscribe(tx, env, customer);
    await updateMessage(tx, env, message, { unsubscribedAt });
    await produceMessageEvent(tx, env, message, {
      type: "message.unsubscribed",
      at: unsubscribedAt ?? env.clock.now(),
      first: true,
    });
  }
  return { status: "unsubscribed" };
};
