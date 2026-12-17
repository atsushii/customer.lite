// SPDX-License-Identifier: AGPL-3.0-only
/**
 * A select of codes in words, with `any` for no filter. A code the link names that is not
 * offered, such as a workflow since deleted, is kept as an option of its own, as given.
 */
export function CodeSelect({
  id,
  value,
  any,
  options,
  onChange,
}: {
  id: string;
  value: string | undefined;
  any: string;
  options: readonly (readonly [code: string, words: string])[];
  onChange: (value: string) => void;
}) {
  const offered = value === undefined || options.some(([code]) => code === value);
  return (
    <select
      id={id}
      className="select"
      value={value ?? ""}
      onChange={(event) => onChange(event.target.value)}
    >
      <option value="">{any}</option>
      {options.map(([code, words]) => (
        <option key={code} value={code}>
          {words}
        </option>
      ))}
      {offered ? null : <option value={value}>{value}</option>}
    </select>
  );
}
