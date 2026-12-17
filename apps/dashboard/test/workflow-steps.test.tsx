// SPDX-License-Identifier: AGPL-3.0-only
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import {
  ConditionStep,
  DelayStep,
  ExitStep,
  SendEmailStep,
  StepSummary,
  TriggerStep,
  TriggerSummary,
  UnknownStep,
  type StepOf,
  type StepProps,
} from "../src/workflows";

/** Renders a step in edit mode with its own state, so successive edits build on each other. */
function editing<S>(
  Step: (props: StepProps<S>) => React.ReactNode,
  initial: NoInfer<S>,
  issues?: StepProps<S>["issues"],
) {
  const onChange = vi.fn<(step: S) => void>();
  function Harness() {
    const [step, setStep] = useState(initial);
    return (
      <Step
        step={step}
        mode="edit"
        issues={issues}
        onChange={(next) => {
          onChange(next);
          setStep(next);
        }}
      />
    );
  }
  render(<Harness />);
  return { onChange, last: () => onChange.mock.lastCall?.[0] };
}

const HOSTILE = `<img src=x onerror="alert(1)"><b>bold</b>`;

/** The element that marks a text as the workflow author's own. */
function authorMark(text: string): HTMLElement | null {
  return screen.getByText(text).closest("[data-author-text]");
}

describe("TriggerStep", () => {
  it("sets a once trigger with a saved audience and a local date in its named zone", async () => {
    const user = userEvent.setup();
    const { last } = editing(TriggerStep, { type: "event", event: "signup" });
    await user.selectOptions(screen.getByLabelText("Start workflow"), "once");
    const at = screen.getByLabelText("Local date and time");
    fireEvent.change(at, { target: { value: "2026-12-10T09:30" } });
    await user.clear(screen.getByLabelText("Time zone"));
    await user.type(screen.getByLabelText("Time zone"), "Asia/Tokyo");
    await user.type(screen.getByLabelText("Saved audience ID"), "aud_japan");
    expect(last()).toEqual({
      type: "once",
      at: "2026-12-10T09:30",
      timezone: "Asia/Tokyo",
      recipients: { inAudience: "aud_japan" },
    });
  });

  it("says which event starts a run, with the event name as the author's text", () => {
    render(<TriggerStep step={{ type: "event", event: "signup.completed" }} mode="view" />);
    expect(screen.getByText(/when/i).textContent).toBe("When signup.completed is received");
    expect(authorMark("signup.completed")).toHaveClass("author-text-mono");
  });

  it("edits the event name and keeps fields it does not know", async () => {
    const user = userEvent.setup();
    const { last } = editing(TriggerStep, { type: "event", event: "a", filter: { x: 1 } });
    const input = screen.getByRole("textbox", { name: "Event name" });
    await user.clear(input);
    await user.type(input, "order.paid");
    expect(last()).toEqual({ type: "event", event: "order.paid", filter: { x: 1 } });
  });

  it("shows an unknown trigger type raw and offers no fields", () => {
    render(<TriggerStep step={{ type: "schedule", cron: HOSTILE }} mode="edit" />);
    expect(screen.getByText(/unknown trigger type/i)).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(document.querySelector("img")).toBeNull();
  });
});

describe("DelayStep", () => {
  const delay = (seconds: number): StepOf<"delay"> => ({ id: "wait", type: "delay", seconds });

  it.each([
    [259_200, "Wait 3 days"],
    [86_400, "Wait 1 day"],
    [5_400, "Wait 90 minutes"],
    [7_200, "Wait 2 hours"],
    [61, "Wait 61 seconds"],
    [1, "Wait 1 second"],
  ])("says %i seconds as %s", (seconds, wording) => {
    render(<DelayStep step={delay(seconds)} mode="view" />);
    expect(screen.getByText(wording)).toBeInTheDocument();
  });

  it("edits the wait as a number and a unit", async () => {
    const user = userEvent.setup();
    const { last } = editing(DelayStep, delay(259_200));
    const amount = screen.getByRole("spinbutton", { name: "Wait" });
    expect(amount).toHaveValue(3);
    expect(screen.getByRole("combobox", { name: "Unit" })).toHaveValue("86400");

    await user.clear(amount);
    await user.type(amount, "2");
    expect(last()).toEqual(delay(172_800));
    await user.selectOptions(screen.getByRole("combobox", { name: "Unit" }), "Hours");
    expect(last()).toEqual(delay(7_200));
  });

  it("sends an empty wait as not a number, so the server reports the field", async () => {
    const user = userEvent.setup();
    const { last } = editing(DelayStep, delay(60));
    await user.clear(screen.getByRole("spinbutton", { name: "Wait" }));
    expect(last()?.seconds).toBeNaN();
    expect(screen.getByRole("spinbutton", { name: "Wait" })).toHaveValue(null);
  });

  it("settles on a wait that rounds to zero, such as -0.4 seconds", async () => {
    const user = userEvent.setup();
    const { last } = editing(DelayStep, delay(61));
    const amount = screen.getByRole("spinbutton", { name: "Wait" });
    await user.clear(amount);
    await user.type(amount, "-0.4");
    expect(last()?.seconds).toBe(0);
    expect(Object.is(last()?.seconds, -0)).toBe(false);
    // Waits are whole seconds, so the field shows the wait that will be saved.
    expect(amount).toHaveValue(0);
  });

  it("shows a wait changed from outside even after the field was typed in", async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <DelayStep step={delay(3_600)} mode="edit" onChange={() => undefined} />,
    );
    await user.type(screen.getByRole("spinbutton", { name: "Wait" }), ".");
    rerender(<DelayStep step={delay(7_200)} mode="edit" onChange={() => undefined} />);
    expect(screen.getByRole("spinbutton", { name: "Wait" })).toHaveValue(2);
  });

  it("picks the unit again when the wait changes from outside", () => {
    const { rerender } = render(<DelayStep step={delay(86_400)} mode="edit" />);
    rerender(<DelayStep step={delay(90)} mode="edit" />);
    expect(screen.getByRole("combobox", { name: "Unit" })).toHaveValue("1");
    expect(screen.getByRole("spinbutton", { name: "Wait" })).toHaveValue(90);
  });

  it("keeps fields it does not know", async () => {
    const user = userEvent.setup();
    const { last } = editing(DelayStep, { ...delay(60), jitter: 5 } as StepOf<"delay">);
    await user.selectOptions(screen.getByRole("combobox", { name: "Unit" }), "Hours");
    expect(last()).toMatchObject({ seconds: 3_600, jitter: 5 });
  });

  it("shows an issue next to the wait", () => {
    render(
      <DelayStep
        step={delay(60)}
        mode="edit"
        issues={[{ path: "seconds", message: "Too big: expected number to be <=31536000" }]}
      />,
    );
    const amount = screen.getByRole("spinbutton", { name: "Wait" });
    expect(amount).toHaveAttribute("aria-invalid", "true");
    expect(amount).toHaveAccessibleDescription(/too big/i);
  });
});

describe("ConditionStep", () => {
  const condition = (
    fields: Partial<StepOf<"condition">> & Pick<StepOf<"condition">, "operator">,
  ): StepOf<"condition"> => ({ id: "check", type: "condition", attribute: "plan", ...fields });

  it("says the test in words, with the attribute and value as the author's", () => {
    render(<ConditionStep step={condition({ operator: "equals", value: "pro" })} mode="view" />);
    expect(screen.getByText(/^If/).textContent).toBe('If plan equals "pro"');
    expect(authorMark("plan")).toHaveClass("author-text-mono");
    expect(authorMark('"pro"')).not.toBeNull();
  });

  it("tells a number from text, and words the operators without a value", () => {
    const { unmount } = render(
      <ConditionStep step={condition({ operator: "not_equals", value: 3 })} mode="view" />,
    );
    expect(screen.getByText(/^If/).textContent).toBe("If plan does not equal 3");
    unmount();
    render(<ConditionStep step={condition({ operator: "not_exists" })} mode="view" />);
    expect(screen.getByText(/^If/).textContent).toBe("If plan has no value");
  });

  it("says that a run whose condition is not met exits", () => {
    render(<ConditionStep step={condition({ operator: "exists" })} mode="view" />);
    expect(screen.getByText(/met: the run continues/i)).toBeInTheDocument();
    expect(screen.getByText(/not met: the run exits/i)).toBeInTheDocument();
  });

  it("drops the value for an operator that takes none, and starts one for one that needs it", async () => {
    const user = userEvent.setup();
    const { last } = editing(ConditionStep, condition({ operator: "equals", value: "pro" }));
    await user.selectOptions(screen.getByRole("combobox", { name: "Check" }), "has a value");
    expect(last()).toEqual(condition({ operator: "exists" }));
    expect(last()).not.toHaveProperty("value");
    expect(screen.queryByRole("textbox", { name: "Value" })).toBeNull();

    await user.selectOptions(screen.getByRole("combobox", { name: "Check" }), "equals");
    expect(last()).toEqual(condition({ operator: "equals", value: "" }));
  });

  it("keeps fields it does not know through operator changes both ways", async () => {
    const user = userEvent.setup();
    const { last } = editing(ConditionStep, {
      ...condition({ operator: "equals", value: "pro" }),
      note: "keep",
    } as StepOf<"condition">);
    await user.selectOptions(screen.getByRole("combobox", { name: "Check" }), "has no value");
    expect(last()).toMatchObject({ operator: "not_exists", note: "keep" });
    await user.selectOptions(screen.getByRole("combobox", { name: "Check" }), "does not equal");
    expect(last()).toMatchObject({ operator: "not_equals", value: "", note: "keep" });
  });

  it("shows a value that an operator without one also carries", () => {
    render(<ConditionStep step={condition({ operator: "exists", value: "pro" })} mode="view" />);
    expect(authorMark('"pro"')).not.toBeNull();
    expect(screen.getByText(/which this check does not take/)).toBeInTheDocument();
  });

  it("edits the attribute and a text, number, or true-or-false value", async () => {
    const user = userEvent.setup();
    const { last } = editing(ConditionStep, condition({ operator: "equals", value: "pro" }));
    await user.clear(screen.getByRole("textbox", { name: "Attribute" }));
    await user.type(screen.getByRole("textbox", { name: "Attribute" }), "seats");

    await user.selectOptions(screen.getByRole("combobox", { name: "Value type" }), "Number");
    await user.type(screen.getByRole("spinbutton", { name: "Value" }), "5");
    expect(last()).toEqual(condition({ attribute: "seats", operator: "equals", value: 5 }));

    await user.selectOptions(screen.getByRole("combobox", { name: "Value type" }), "True or false");
    await user.selectOptions(screen.getByRole("combobox", { name: "Value" }), "false");
    expect(last()).toEqual(condition({ attribute: "seats", operator: "equals", value: false }));
  });

  it("shows an issue next to the value", () => {
    render(
      <ConditionStep
        step={condition({ operator: "equals", value: "" })}
        mode="edit"
        issues={[{ path: "value", message: "equals and not_equals need a value" }]}
      />,
    );
    expect(screen.getByRole("textbox", { name: "Value" })).toHaveAccessibleDescription(
      /need a value/,
    );
  });
});

describe("SendEmailStep", () => {
  const email = (fields: Partial<StepOf<"send_email">> = {}): StepOf<"send_email"> => ({
    id: "welcome",
    type: "send_email",
    from: "hello@example.test",
    subject: "Welcome aboard",
    body: "Hi there",
    ...fields,
  });

  it("shows the sender, subject, and body as the author's text", () => {
    render(<SendEmailStep step={email()} mode="view" />);
    for (const text of ["hello@example.test", "Welcome aboard", "Hi there"]) {
      expect(authorMark(text)).not.toBeNull();
    }
    expect(authorMark("hello@example.test")).toHaveClass("author-text-mono");
    expect(screen.getByText("From")).toBeInTheDocument();
    expect(screen.getByText("Subject")).toBeInTheDocument();
  });

  it("shows markup in the body as text, never as HTML", () => {
    render(<SendEmailStep step={email({ subject: HOSTILE, body: HOSTILE })} mode="view" />);
    expect(document.querySelector("img, b")).toBeNull();
    expect(screen.getAllByText(HOSTILE)).toHaveLength(2);
  });

  it("keeps the body's line breaks", () => {
    render(<SendEmailStep step={email({ body: "Line one\nLine two" })} mode="view" />);
    expect(screen.getByText(/Line one/).textContent).toBe("Line one\nLine two");
  });

  it("clamps a long or many-line body and lets it be expanded", async () => {
    const user = userEvent.setup();
    render(<SendEmailStep step={email({ body: "1\n2\n3\n4\n5" })} mode="view" />);
    const toggle = screen.getByRole("button", { name: "Show full body" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    const body = document.getElementById(toggle.getAttribute("aria-controls")!)!;
    expect(body).toHaveAttribute("data-clamped", "true");
    await user.click(toggle);
    expect(screen.getByRole("button", { name: "Show less" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    expect(body).toHaveAttribute("data-clamped", "false");
  });

  it("shows a long body whole, with no toggle, where it is asked to", () => {
    render(<SendEmailStep step={email({ body: "1\n2\n3\n4\n5" })} mode="view" fullBody />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText(/^1/).closest("[data-clamped]")).toBeNull();
  });

  it("has no toggle for a short body", () => {
    render(<SendEmailStep step={email()} mode="view" />);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("clamps one long line too", () => {
    render(<SendEmailStep step={email({ body: "word ".repeat(80) })} mode="view" />);
    expect(screen.getByRole("button", { name: "Show full body" })).toBeInTheDocument();
  });

  it("edits the sender, subject, and body", async () => {
    const user = userEvent.setup();
    const { last } = editing(SendEmailStep, email({ from: "", subject: "", body: "" }));
    await user.type(screen.getByRole("textbox", { name: "From" }), "team@example.test");
    await user.type(screen.getByRole("textbox", { name: "Subject" }), "Hi");
    await user.type(screen.getByRole("textbox", { name: "Body" }), "One{enter}Two");
    expect(last()).toEqual(email({ from: "team@example.test", subject: "Hi", body: "One\nTwo" }));
  });

  // ADR 0054: the HTML part is shown as its source, never rendered.
  it("shows an html as its source, as the author's text, and nothing for a text-only step", () => {
    const { unmount } = render(
      <SendEmailStep step={email({ html: `<p>Hi</p>${HOSTILE}` })} mode="view" />,
    );
    expect(screen.getByText("HTML body")).toBeInTheDocument();
    expect(document.querySelector("p img, img, b")).toBeNull();
    expect(authorMark(`<p>Hi</p>${HOSTILE}`)).toHaveClass("author-text-mono");
    unmount();
    render(<SendEmailStep step={email()} mode="view" />);
    expect(screen.queryByText("HTML body")).toBeNull();
  });

  it("clamps a long html and lets it be expanded on its own", async () => {
    const user = userEvent.setup();
    render(<SendEmailStep step={email({ html: "<p>1</p>\n2\n3\n4\n5" })} mode="view" />);
    expect(screen.queryByRole("button", { name: "Show full body" })).toBeNull();
    const toggle = screen.getByRole("button", { name: "Show full HTML" });
    const html = document.getElementById(toggle.getAttribute("aria-controls")!)!;
    expect(html).toHaveAttribute("data-clamped", "true");
    await user.click(toggle);
    expect(html).toHaveAttribute("data-clamped", "false");
  });

  it("shows the html's invisible and bidi characters as code points, left to right, keeping its lines", () => {
    const html = '<a href="https://good.example.test/\u202etxt.exe">Go</a>\n<p>a\u200bb</p>';
    render(<SendEmailStep step={email({ html })} mode="view" />);
    const shown = '<a href="https://good.example.test/⟨U+202E⟩txt.exe">Go</a>\n<p>a⟨U+200B⟩b</p>';
    const block = screen.getByText(
      (_, element) => element?.textContent === shown && element.tagName === "SPAN",
    );
    expect(block.closest("[data-author-text]")).toHaveAttribute("dir", "ltr");
  });

  it("keeps a long html clamped where the body is shown whole", () => {
    render(
      <SendEmailStep
        step={email({ body: "1\n2\n3\n4\n5", html: "<p>1</p>\n2\n3\n4\n5" })}
        mode="view"
        fullBody
      />,
    );
    expect(screen.queryByRole("button", { name: "Show full body" })).toBeNull();
    expect(screen.getByRole("button", { name: "Show full HTML" })).toBeInTheDocument();
  });

  it("edits one body format at a time and preserves both versions and tracking overrides", async () => {
    const user = userEvent.setup();
    const initial = email({ body: "Hello", html: "<p>Hello</p>", tracking: { clicks: false } });
    const { last } = editing(SendEmailStep, initial);
    expect(screen.getByRole("textbox", { name: "Body" })).toBeVisible();
    expect(screen.queryByRole("textbox", { name: "HTML body" })).toBeNull();
    expect(screen.queryByRole("checkbox", { name: "Do not track clicks" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "HTML" }));
    expect(screen.queryByRole("textbox", { name: "Body" })).toBeNull();
    await user.type(screen.getByRole("textbox", { name: "HTML body" }), "!");
    await user.click(screen.getByRole("button", { name: "Plain text" }));
    expect(screen.getByRole("textbox", { name: "Body" })).toHaveValue("Hello");
    expect(last()).toEqual({ ...initial, html: "<p>Hello</p>!" });
    await user.click(screen.getByRole("button", { name: /Tracking settings/ }));
    expect(screen.getByRole("checkbox", { name: "Do not track clicks" })).toBeChecked();
  });

  it("reveals a newly invalid body after HTML was selected without changing either value", async () => {
    const user = userEvent.setup();
    const step = email({ body: "", html: "<p>Welcome</p>" });
    const { rerender } = render(<SendEmailStep step={step} mode="edit" />);
    await user.click(screen.getByRole("button", { name: "HTML" }));
    rerender(
      <SendEmailStep
        step={step}
        mode="edit"
        issues={[{ path: "body", message: "Enter the text body." }]}
      />,
    );
    expect(screen.getByRole("textbox", { name: "Body" })).toHaveAccessibleDescription(
      expect.stringContaining("Enter the text body."),
    );
    await user.click(screen.getByRole("button", { name: "HTML" }));
    expect(screen.getByRole("textbox", { name: "HTML body" })).toHaveValue("<p>Welcome</p>");
  });

  it("turns off spell checking and autocorrection in the html field", async () => {
    render(<SendEmailStep step={email()} mode="edit" />);
    await userEvent.setup().click(screen.getByRole("button", { name: "HTML" }));
    const field = screen.getByRole("textbox", { name: "HTML body" });
    expect(field).toHaveAttribute("spellcheck", "false");
    expect(field).toHaveAttribute("autocapitalize", "off");
    expect(field).toHaveAttribute("autocorrect", "off");
  });

  it("edits the html, and drops it when emptied so the step is text only again", async () => {
    const user = userEvent.setup();
    const { last } = editing(SendEmailStep, email());
    await user.click(screen.getByRole("button", { name: "HTML" }));
    const field = screen.getByRole("textbox", { name: "HTML body" });
    expect(field).toHaveValue("");
    await user.type(field, "<p>Hi</p>");
    expect(last()).toEqual(email({ html: "<p>Hi</p>" }));
    await user.clear(field);
    expect(last()).toEqual(email());
    expect(Object.keys(last()!)).not.toContain("html");
  });

  it("shows an issue next to the html", () => {
    render(
      <SendEmailStep
        step={email({ html: " " })}
        mode="edit"
        issues={[{ path: "html", message: "must not be only white space" }]}
      />,
    );
    expect(screen.getByRole("textbox", { name: "HTML body" })).toHaveAccessibleDescription(
      expect.stringContaining("must not be only white space"),
    );
  });

  it("shows each issue next to its field", () => {
    render(
      <SendEmailStep
        step={email()}
        mode="edit"
        issues={[
          { path: "from", message: "Invalid email address" },
          { path: "subject", message: "Too small" },
        ]}
      />,
    );
    expect(screen.getByRole("textbox", { name: "From" })).toHaveAccessibleDescription(
      "Invalid email address",
    );
    expect(screen.getByRole("textbox", { name: "Subject" })).toHaveAccessibleDescription(
      expect.stringContaining("Too small"),
    );
    expect(screen.getByRole("textbox", { name: "Body" })).not.toHaveAttribute("aria-invalid");
  });
});

describe("ExitStep", () => {
  it("says the run exits here, in both modes", () => {
    const { unmount } = render(<ExitStep step={{ id: "stop", type: "exit" }} mode="view" />);
    expect(screen.getByText("The run exits here.")).toBeInTheDocument();
    unmount();
    render(<ExitStep step={{ id: "stop", type: "exit" }} mode="edit" />);
    expect(screen.getByText("The run exits here.")).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).toBeNull();
  });
});

describe("UnknownStep", () => {
  const step = { id: "later", type: "send_sms", to: HOSTILE, nested: { a: [1, 2] } };

  it.each(["view", "edit"] as const)(
    "shows the type and the raw step as escaped text in %s mode",
    async (mode) => {
      const user = userEvent.setup();
      render(<UnknownStep step={step} mode={mode} />);
      expect(screen.getByText(/unknown step type/i)).toBeInTheDocument();
      expect(authorMark("send_sms")).not.toBeNull();
      const raw = screen.getByText("Raw step", { selector: "summary" });
      await user.click(raw);
      const details = raw.closest("details")!;
      expect(details).toHaveAttribute("open");
      expect(within(details).getByText(/"to":/).textContent).toBe(JSON.stringify(step, null, 2));
      expect(document.querySelector("img")).toBeNull();
      expect(screen.queryByRole("textbox")).toBeNull();
    },
  );
});

describe("StepSummary, a step's one line on its node", () => {
  const line = (step: Parameters<typeof StepSummary>[0]["step"]) => {
    const { container, unmount } = render(<StepSummary step={step} />);
    const text = container.textContent;
    unmount();
    return text;
  };

  it("says each known step in the dashboard's words", () => {
    expect(line({ id: "w", type: "delay", seconds: 259_200 })).toBe("Wait 3 days");
    expect(
      line({ id: "c", type: "condition", attribute: "plan", operator: "equals", value: "pro" }),
    ).toBe('If plan equals "pro"');
    expect(line({ id: "c", type: "condition", attribute: "plan", operator: "not_exists" })).toBe(
      "If plan has no value",
    );
    expect(line({ id: "x", type: "exit" })).toBe("The run exits here");
  });

  it("is the subject of a send step, as the author's text", () => {
    render(
      <StepSummary
        step={{ id: "s", type: "send_email", from: "a@example.test", subject: HOSTILE, body: "b" }}
      />,
    );
    expect(authorMark(HOSTILE)).toHaveAttribute("data-author-text", "tinted");
    expect(document.querySelector("img, b")).toBeNull();
  });

  it("says in the dashboard's own words that a send step has no subject", () => {
    render(
      <StepSummary
        step={{ id: "s", type: "send_email", from: "a@example.test", subject: "", body: "b" }}
      />,
    );
    expect(screen.getByText("No subject").closest("[data-author-text]")).toBeNull();
  });

  it("names a type it does not know, and says when it cannot read a known one", () => {
    render(<StepSummary step={{ id: "t", type: "send_sms" }} />);
    expect(screen.getByText(/unknown step type/i)).toBeInTheDocument();
    expect(authorMark("send_sms")).toHaveClass("author-text-mono");
    expect(line({ id: "w", type: "delay", seconds: "60" })).toBe(
      "Has fields this dashboard cannot read",
    );
  });
});

describe("TriggerSummary", () => {
  it("says which event starts a run, or names a trigger type it does not know", () => {
    const { container, unmount } = render(
      <TriggerSummary trigger={{ type: "event", event: "signup.completed" }} />,
    );
    expect(container.textContent).toBe("When signup.completed is received");
    expect(authorMark("signup.completed")).toHaveClass("author-text-mono");
    unmount();
    render(<TriggerSummary trigger={{ type: "schedule" }} />);
    expect(screen.getByText(/unknown trigger type/i)).toBeInTheDocument();
    expect(authorMark("schedule")).not.toBeNull();
  });
});
