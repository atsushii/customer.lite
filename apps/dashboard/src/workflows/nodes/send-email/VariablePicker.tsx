// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "../../../ui/Button";
import type { EmailPreviewSource } from "../contract";
import { flatObject, keepEnter, sampleEmail, type PreviewChoice } from "./preview";

type Part = "subject" | "body" | "html";
type Source = "customer" | "event";

function sourceFields(choice: PreviewChoice, source: Source) {
  if (choice.source === "sample") {
    const customer = source === "customer";
    const fields = flatObject(customer ? choice.sample.attributes : choice.sample.event);
    return {
      label: customer ? "Sample customer attributes" : "Sample event properties",
      fields: fields && customer ? { ...fields, id: null, email: sampleEmail(choice) } : fields,
    };
  }
  const found = choice.customer.found;
  if (!found) return { label: "Find a customer in Preview to see an example.", fields: null };
  if (source === "customer")
    return {
      label: "Selected customer " + found.customer.id,
      fields: { ...found.customer.attributes, id: found.customer.id, email: found.customer.email },
    };
  const event = found.events.find((item) => item.id === found.eventId);
  return {
    label: event ? "Selected event " + event.id : "Choose an event in Preview to see an example.",
    fields: event?.properties ?? null,
  };
}

function quote(text: string) {
  if (text.includes("}") || /[\r\n]/.test(text)) return null;
  if (!text.includes('"')) return '"' + text + '"';
  if (!text.includes("'")) return "'" + text + "'";
  return null;
}

export function VariablePicker({
  activePart,
  choice,
  renderer,
  insert,
}: {
  activePart: Part;
  choice: PreviewChoice;
  renderer: EmailPreviewSource;
  insert: (part: Part, tag: string) => void;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [capability, setCapability] = useState<"checking" | "ready" | "unavailable">("checking");
  const first = useRef<HTMLSelectElement>(null);
  useEffect(() => {
    if (!open) return;
    let active = true;
    // Only probe on demand. Send synthetic data even when the operator is previewing a real customer.
    renderer
      .preview({
        content: { subject: "Template example", body: "{{ customer.example }}" },
        sample: { attributes: { example: "supported" }, event: {} },
      })
      .then(
        (result) => {
          if (active) setCapability(result.text === "supported" ? "ready" : "unavailable");
        },
        () => {
          if (active) setCapability("unavailable");
        },
      );
    return () => {
      active = false;
    };
  }, [open, renderer]);
  useEffect(() => {
    if (open && capability === "ready") first.current?.focus();
  }, [open, capability]);
  const [source, setSource] = useState<Source>("customer");
  const [key, setKey] = useState("");
  const [fallback, setFallback] = useState("");
  const [part, setPart] = useState<Part>("body");
  const { label, fields } = sourceFields(choice, source);
  const plain = /^[a-zA-Z_][a-zA-Z_0-9-]*$/.test(key) && !key.endsWith("-");
  const quotedKey = quote(key);
  const quotedFallback = quote(fallback);
  const valid =
    key.length > 0 && key.length <= 128 && quotedKey !== null && quotedFallback !== null;
  const expression =
    source +
    (plain ? "." + key : "[" + quotedKey + "]") +
    (fallback ? " | default: " + quotedFallback : "");
  const value = fields && Object.hasOwn(fields, key) ? fields[key] : undefined;
  const useDefault =
    fallback !== "" && (value === undefined || value === "" || value === null || value === false);
  return (
    <div className="stack-tight" onKeyDown={keepEnter}>
      <Button
        type="button"
        size="small"
        aria-expanded={open}
        onClick={() => {
          if (!open) setPart(activePart);
          setCapability("checking");
          setOpen(!open);
        }}
      >
        Insert variable
      </Button>
      {open && capability === "checking" ? <p role="status">Checking variable support…</p> : null}
      {open && capability === "unavailable" ? (
        <p role="status">
          Variable insertion is unavailable because this server could not render a sample variable.
        </p>
      ) : null}
      {open && capability === "ready" ? (
        <fieldset className="field-set variable-picker">
          <legend>Insert a variable</legend>
          <label className="field">
            Field source{" "}
            <select
              className="select"
              ref={first}
              value={source}
              onChange={(event) => {
                setSource(event.target.value as Source);
                setKey("");
              }}
            >
              <option value="customer">Customer attribute</option>
              <option value="event">Event property</option>
            </select>
          </label>
          <label className="field">
            Field key{" "}
            <input
              className="input"
              aria-describedby={id + "-key-hint"}
              aria-invalid={(key !== "" && (key.length > 128 || quotedKey === null)) || undefined}
              autoComplete="off"
              list={id}
              value={key}
              onChange={(event) => setKey(event.target.value)}
            />
          </label>
          <p className="field-hint" id={id + "-key-hint"}>
            Enter a field key or choose one from the selected data.
          </p>
          <datalist id={id}>
            {Object.keys(fields ?? {}).map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
          <label className="field">
            Default text (optional){" "}
            <input
              className="input"
              aria-invalid={quotedFallback === null || undefined}
              value={fallback}
              onChange={(event) => setFallback(event.target.value)}
            />
          </label>
          <p>{label}</p>
          {key ? (
            <p role="status" aria-label="Variable example">
              <strong>Example</strong>
              {" · "}
              {fields === null ? (
                "Example unavailable"
              ) : (
                <>
                  {value === undefined ? (
                    "Missing field"
                  ) : value === null || value === "" ? (
                    "Empty value"
                  ) : (
                    <span>{String(value)}</span>
                  )}
                  {useDefault ? (
                    <>
                      {" "}
                      · Default used: <span>{fallback}</span>
                    </>
                  ) : null}
                </>
              )}
            </p>
          ) : null}
          {key && !valid ? (
            <p>Use a key of up to 128 characters and text that fits in a quoted template string.</p>
          ) : null}
          <label className="field">
            Insert into{" "}
            <select
              className="select"
              value={part}
              onChange={(event) => setPart(event.target.value as Part)}
            >
              <option value="subject">Subject</option>
              <option value="body">Body</option>
              <option value="html">HTML body</option>
            </select>
          </label>
          <Button
            type="button"
            disabled={!valid}
            onClick={() => {
              insert(part, "{{ " + expression + " }}");
              setOpen(false);
            }}
          >
            Insert into {part === "html" ? "HTML body" : part}
          </Button>
        </fieldset>
      ) : null}
    </div>
  );
}
