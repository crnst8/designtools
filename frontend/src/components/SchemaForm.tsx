// A form built from a tool's JSON Schema.
//
// The schemas come from the MCP server itself (zod -> JSON Schema), so this has
// to cope with whatever they contain rather than with a fixed set of tools. It
// renders the shallow, common cases properly — string, number, boolean, enum —
// and falls back to a JSON textarea for arrays and nested objects, which is
// honest: a generic form builder that guesses at `items[0].url` would be worse
// than a textarea you can see.

import { useMemo } from "react";
import type { JsonSchema } from "../lib/api";

export type FormValues = Record<string, string>;

interface Props {
  schema: JsonSchema;
  values: FormValues;
  onChange: (next: FormValues) => void;
}

/** Field values are held as strings and coerced on submit — see `buildArguments`. */
export function buildArguments(
  schema: JsonSchema,
  values: FormValues
): { args: Record<string, unknown>; errors: string[] } {
  const args: Record<string, unknown> = {};
  const errors: string[] = [];
  const props = schema.properties ?? {};
  const required = new Set(schema.required ?? []);

  for (const [key, prop] of Object.entries(props)) {
    const raw = values[key];
    if (raw === undefined || raw === "") {
      if (required.has(key)) errors.push(`${key} is required`);
      continue;
    }
    switch (prop.type) {
      case "boolean":
        args[key] = raw === "true";
        break;
      case "number":
      case "integer": {
        const n = Number(raw);
        if (Number.isNaN(n)) errors.push(`${key} must be a number`);
        else args[key] = n;
        break;
      }
      case "array":
      case "object":
        try {
          args[key] = JSON.parse(raw);
        } catch {
          errors.push(`${key} must be valid JSON`);
        }
        break;
      default:
        args[key] = raw;
    }
  }
  return { args, errors };
}

/** A JSON skeleton for an array/object field, so the textarea isn't a blank stare. */
function placeholderFor(prop: JsonSchema): string {
  if (prop.type === "array") {
    const item = prop.items;
    if (item?.type === "object" && item.properties) {
      const first = Object.keys(item.properties).slice(0, 2);
      return `[{ ${first.map((k) => `"${k}": ""`).join(", ")} }]`;
    }
    return `["…"]`;
  }
  if (prop.type === "object") return `{ }`;
  return "";
}

export default function SchemaForm({ schema, values, onChange }: Props) {
  const fields = useMemo(() => Object.entries(schema.properties ?? {}), [schema]);
  const required = new Set(schema.required ?? []);

  if (!fields.length) return <p className="mcp__noargs">This tool takes no arguments.</p>;

  const set = (key: string, value: string) => onChange({ ...values, [key]: value });

  return (
    <div className="mcp__fields">
      {fields.map(([key, prop]) => {
        const label = (
          <span className="mcp__label">
            {key}
            {required.has(key) && <i className="mcp__req" title="required" />}
            <em>{prop.type ?? "any"}</em>
          </span>
        );
        const value = values[key] ?? "";

        return (
          <label className="mcp__field" key={key}>
            {label}
            {prop.enum ? (
              <select value={value} onChange={(e) => set(key, e.target.value)}>
                <option value="">—</option>
                {prop.enum.map((o) => (
                  <option key={String(o)} value={String(o)}>
                    {String(o)}
                  </option>
                ))}
              </select>
            ) : prop.type === "boolean" ? (
              <select value={value} onChange={(e) => set(key, e.target.value)}>
                <option value="">—</option>
                <option value="true">true</option>
                <option value="false">false</option>
              </select>
            ) : prop.type === "array" || prop.type === "object" ? (
              <textarea
                rows={3}
                spellCheck={false}
                placeholder={placeholderFor(prop)}
                value={value}
                onChange={(e) => set(key, e.target.value)}
              />
            ) : (
              <input
                type={prop.type === "number" || prop.type === "integer" ? "number" : "text"}
                spellCheck={false}
                value={value}
                onChange={(e) => set(key, e.target.value)}
              />
            )}
            {prop.description && <span className="mcp__hint">{prop.description}</span>}
          </label>
        );
      })}
    </div>
  );
}
