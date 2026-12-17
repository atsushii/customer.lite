// SPDX-License-Identifier: AGPL-3.0-only
import type { ReactNode } from "react";
import type { Plan } from "./billing-client";
import { formatPrice, planEmails } from "./words";

/** The plans by their emails a month, smallest first, as every plan choice shows them. */
export function byEmails(plans: readonly Plan[]): Plan[] {
  return [...plans].sort((a, b) => a.emailsPerMonth - b.emailsPerMonth);
}

/**
 * The plans as radios in a ruled list, each its emails a month and its price: the subscribe
 * screen's choice and the Billing page's. `plans` are shown in the order given (`byEmails`).
 */
export function PlanChoice({
  plans,
  selected,
  isDisabled,
  onChoose,
  isMarked,
  describedBy,
  mark,
}: {
  plans: readonly Plan[];
  selected: number | null;
  isDisabled?: (plan: Plan) => boolean;
  onChoose: (emailsPerMonth: number) => void;
  /**
   * A plan that is disabled but read, not dimmed: the plan in force, or one scheduled, each with
   * its mark.
   */
  isMarked?: (plan: Plan) => boolean;
  describedBy?: string;
  /** Words after a plan's price, such as "Current plan". */
  mark?: (plan: Plan) => ReactNode;
}) {
  return (
    <fieldset className="field-set plan-choice" aria-describedby={describedBy}>
      <legend>Plan</legend>
      {plans.map((plan) => (
        <label
          key={plan.emailsPerMonth}
          className={isMarked?.(plan) === true ? "plan-option plan-option-marked" : "plan-option"}
        >
          <input
            type="radio"
            name="plan"
            value={plan.emailsPerMonth}
            checked={selected === plan.emailsPerMonth}
            disabled={isDisabled?.(plan) ?? false}
            onChange={() => onChoose(plan.emailsPerMonth)}
          />
          <span className="plan-emails">{planEmails(plan)}</span>
          <span className="plan-price">
            {formatPrice(plan)} a month
            {mark?.(plan)}
          </span>
        </label>
      ))}
    </fieldset>
  );
}
