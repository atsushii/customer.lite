// SPDX-License-Identifier: AGPL-3.0-only
import { useRef, useState, type ReactNode } from "react";
import type { Customer } from "../../project/project-client";
import { useProjectClient } from "../../project/project-read";
import { readRefusal } from "../../project/refusals";
import { Button } from "../../ui/Button";
import { useFocusAfterRender } from "../../ui/use-focus-after-render";
import { TextField } from "../../workflows/fields";
import { useRereadAfterRefusal } from "../../workspaces/reread";
import { busyChangeRefusal, workspacesErrorCode } from "../../workspaces/workspaces-client";

const STANDARD_FIELDS = [
  ["firstName", "First name"],
  ["lastName", "Last name"],
  ["company", "Company"],
  ["jobTitle", "Job title"],
  ["phone", "Phone"],
  ["country", "Country"],
  ["locale", "Locale"],
  ["timezone", "Time zone"],
] as const;

type Attributes = Customer["attributes"];
type StandardKey = (typeof STANDARD_FIELDS)[number][0];
type StandardDraft = Partial<Record<StandardKey, string>>;
const standardKeys = new Set<string>(STANDARD_FIELDS.map(([key]) => key));

function customJson(attributes: Attributes): string {
  return JSON.stringify(
    Object.fromEntries(Object.entries(attributes).filter(([key]) => !standardKeys.has(key))),
    null,
    2,
  );
}

function parseCustom(text: string): Attributes {
  const parsed: unknown = JSON.parse(text.trim() === "" ? "{}" : text);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("Enter a JSON object.");
  }
  const entries = Object.entries(parsed);
  for (const [key, value] of entries) {
    // The API's record parser omits this key even though it occurs in valid JSON.
    if (key === "__proto__") throw new Error("The API does not support the __proto__ attribute.");
    if (standardKeys.has(key)) {
      throw new Error("Set standard attributes in the fields above.");
    }
    if (
      key.length === 0 ||
      key.length > 128 ||
      (value !== null &&
        typeof value !== "boolean" &&
        !(typeof value === "number" && Number.isFinite(value)) &&
        !(typeof value === "string" && value.length <= 10_000))
    ) {
      throw new Error("Use keys of 1–128 characters and text, numbers, booleans or null values.");
    }
  }
  return Object.fromEntries(entries);
}

function fieldText(value: Attributes[string] | undefined): string {
  return value == null ? "" : String(value);
}

export function CustomerAttributesForm({
  customer,
  projectId,
  onSaved,
  search,
}: {
  search: ReactNode;
  customer: Customer;
  projectId: string;
  onSaved: (customer: Customer) => void;
}) {
  const [base, setBase] = useState<Attributes | null>(null);
  const [standard, setStandard] = useState<StandardDraft>({});
  const [json, setJson] = useState("");
  const [jsonError, setJsonError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [notice, setNotice] = useState("");
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);
  const client = useProjectClient();
  const reread = useRereadAfterRefusal();
  const { control, focusAfterRender } = useFocusAfterRender();

  function edit() {
    setBase(customer.attributes);
    setStandard({});
    setJson(customJson(customer.attributes));
    setJsonError("");
    setSaveError("");
    setNotice("");
    focusAfterRender("form");
  }

  function close() {
    setBase(null);
    focusAfterRender("edit");
  }

  async function save() {
    if (base === null || inFlight.current) return;
    setSaveError("");
    let custom: Attributes;
    try {
      custom = parseCustom(json);
    } catch (error) {
      setJsonError(error instanceof SyntaxError ? "Enter valid JSON." : (error as Error).message);
      return;
    }
    const patches = Object.entries(custom).filter(
      ([key, value]) => !Object.hasOwn(base, key) || base[key] !== value,
    );
    for (const [key] of STANDARD_FIELDS) {
      const value = standard[key];
      if (value !== undefined && value !== fieldText(base[key])) patches.push([key, value || null]);
    }
    if (patches.length === 0) {
      close();
      return;
    }
    inFlight.current = true;
    setSaving(true);
    try {
      const updated = await client.updateCustomerAttributes(
        projectId,
        customer.id,
        Object.fromEntries(patches),
      );
      onSaved(updated);
      close();
      setNotice("Attributes saved.");
    } catch (error) {
      const code = workspacesErrorCode(error);
      setSaveError(
        code === "validation_error"
          ? "Check the attribute keys and values, then try again."
          : (busyChangeRefusal(error) ?? readRefusal(code)),
      );
      reread(error);
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  if (base === null) {
    return (
      <div className="stack">
        <div className="attribute-toolbar">
          {search}
          <Button ref={control("edit")} onClick={edit}>
            Edit attributes
          </Button>
        </div>
        {notice === "" ? null : <p role="status">{notice}</p>}
      </div>
    );
  }
  return (
    <form
      ref={control("form")}
      tabIndex={-1}
      aria-label="Edit attributes"
      className="stack"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <fieldset disabled={saving} className="editor-fields">
        <legend className="visually-hidden">Standard and custom attributes</legend>
        <div className="customer-standard-attributes">
          {STANDARD_FIELDS.map(([key, label]) => (
            <TextField
              key={key}
              label={label}
              value={standard[key] ?? fieldText(base[key])}
              hint={key}
              issues={[]}
              onChange={(value) => setStandard((fields) => ({ ...fields, [key]: value }))}
            />
          ))}
        </div>
        <TextField
          label="Custom attributes (JSON)"
          multiline
          mono
          hint="Enter a JSON object with text, number, boolean or null values. Use null to clear a value. Omitted keys are kept."
          value={json}
          issues={jsonError === "" ? [] : [{ path: "attributes", message: jsonError }]}
          onChange={(value) => {
            setJson(value);
            setJsonError("");
          }}
        />
      </fieldset>
      {saveError === "" ? null : (
        <p className="form-error" role="alert">
          {saveError}
        </p>
      )}
      <div className="save-bar-actions">
        <Button type="submit" variant="primary" disabled={saving}>
          {saving ? "Saving…" : "Save attributes"}
        </Button>
        <Button disabled={saving} onClick={close}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
