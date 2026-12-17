---
description: "How your application tells Customer.lite who its users are and what they do, with the customer and event records that workflows react to."
---

# Customers and events

Your application tells Customer.lite who its users are and what they do. Workflows react to both.

## Customers

A customer is one of your users, identified by **your** ID for them: the `id` you pass to `customers.upsert` (1 to 256 characters). Use the same ID your application already uses, so you never need to store a Customer.lite ID.

```sh
curl -X PUT <api-origin>/api/customers/user_123 \
  -H "Authorization: Bearer $CUSTOMER_LITE_API_KEY" \
  -H "content-type: application/json" \
  -d '{"email": "ada@example.com", "attributes": {"plan": "trial", "seats": 3}}'
```

- `email` is where messages go. A customer without one is never sent email: its send is skipped with the reason `no_address`.
- `attributes` are your data about the customer: keys up to 128 characters, values that are strings (up to 10,000 characters), numbers, booleans, or `null`. Workflow conditions read them. An upsert replaces the attributes you send and keeps the others.
- The dashboard offers these optional fields inside `attributes`: `firstName`, `lastName`, `company`, `jobTitle`, `phone`, `country`, `locale`, and `timezone`. Use the same keys when updating a customer through REST or MCP. You can also add your own keys to that object.
- `trackingOptOut` is reserved: when it is `true`, the customer's mail is never tracked, with no open image and no rewritten links ([Sending](sending.md#open-and-click-tracking)). It accepts only `true`, `false`, or `null`; any other value stored before it was reserved, such as `"yes"`, `1`, `0`, or `""`, counts as `true`.
- `unsubscribed` says whether the customer has unsubscribed ([Sending](sending.md#unsubscribe-and-suppression)).

Any other field, such as a top-level `firstName`, is refused with `validation_error`: put it in `attributes`. `unsubscribed` changes only through `customers.unsubscribe`.

`customers.upsert` is idempotent: sending the same call again leaves the same customer.

### Finding a customer

- `customers.get` reads a customer by your exact ID.
- `customers.getByEmail` finds a customer by email address, without regard to case: `Ada@Example.com` finds `ada@example.com`. Emails are not unique, so when several of your customers have the address, it answers the newest created one; the others are in `customers.list`, which lists every customer. The address goes in the request body (`POST /api/customers/by-email`), never in the URL. An address no customer has answers `not_found`, as an unknown ID does.
- `customers.list` lists your customers, the newest created first, a page at a time.

## Events

An event is something a customer did, such as `user.signed_up` or `project.created`. Record it with `events.track`:

```sh
curl -X POST <api-origin>/api/events \
  -H "Authorization: Bearer $CUSTOMER_LITE_API_KEY" \
  -H "content-type: application/json" \
  -d '{
    "customerId": "user_123",
    "name": "project.created",
    "properties": { "projectName": "Demo" },
    "idempotencyKey": "project-created-42"
  }'
```

- The customer must exist first; an unknown `customerId` answers `not_found`.
- An event is stamped with the time it is received. Back-dated events are not supported.
- Data about the event goes in `properties`, which take the same values as attributes. Any other field, such as `timestamp` or `email`, is refused with `validation_error`.
- `name` is up to 128 characters. Each live workflow whose trigger names this event starts a run for the customer.
- **Retries.** If your client may retry, send an `idempotencyKey`. A repeated call with the same key records nothing new: it returns the first call's `eventId` with `duplicate: true`, and starts no second run.

## Planned

Deleting a customer and their data through the API, inbound webhooks from other services (with signature verification and a payload mapping), and conditions over a customer's event history, are planned. Today a workflow condition reads the customer's attributes.

## Saved audiences

An audience saves a rule for selecting customers in one project. Open **Audiences** in the dashboard to build conditions from your own attribute names, or call `audiences_create` through MCP. For example, the following input selects customers in Japan who registered at least seven days ago.

```json
{
  "name": "Japan, registered at least seven days ago",
  "idempotencyKey": "japan-seven-days",
  "condition": {
    "all": [
      { "attribute": "location", "operator": "equals", "value": "japan" },
      { "attribute": "signed_up_at", "operator": "at_least_days_ago", "value": "P7D" }
    ]
  }
}
```

Set those attributes with `customers_upsert`. Numeric comparisons use JSON numbers. Store timestamps as ISO 8601 strings with a timezone, such as `2026-12-05T09:00:00+09:00`. Relative days are elapsed 24-hour periods. An attribute name can be a custom key such as `location`, `purchase_count` or `signed_up_at`.

Call `audiences_preview` with `{"recipients": {"inAudience": "aud_example"}}`, using the ID returned when you saved the audience. Each page shows matched customer IDs and their email exclusions. A customer can be unsubscribed and blocked at the same time and appears once with both reasons. Follow `nextCursor` until it is null for a complete preview. Counts on each response cover that page.

For event inactivity, a condition such as `{"event":"signed_in","operator":"not_performed","within":"P90D"}` requires a complete observation window. Saving the first audience for that event starts observation. Until 90 days have elapsed, preview reports customers with unknown history separately and gives the timestamp `fullyKnownFrom`. Those customers are excluded from the audience.
