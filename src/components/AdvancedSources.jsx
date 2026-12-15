import {
  Button,
  InputField,
  MultiSelectField,
  SingleSelectField,
  SingleSelectOption,
} from "@dhis2/ui";
import React from "react";
import { PRESETS } from "../lib/classify.mjs";
import { DATE_TYPES, isCompanyLink, searchDoctypes } from "../lib/erpnext.mjs";
import { STOCK_METRICS } from "../lib/stock.mjs";
import { useDoctypeFields } from "../lib/useErp.js";
import DoctypeFilters from "./DoctypeFilters.jsx";
import ErpPicker from "./ErpPicker.jsx";
import { FieldSelect } from "./MappingSource.jsx";

// Options beyond a single form: more forms counted as one indicator, linked records, diagnosis lookup
// mode, free-text result classes, age on the visit date and stock options. Doctypes and fields are
// picked from ERPNext exactly like on the main form.
const isLinkish = (f) => f.fieldtype === "Link" || f.fieldtype === "Data";
const isTextual = (f) =>
  [
    "Data",
    "Small Text",
    "Text",
    "Long Text",
    "Text Editor",
    "Select",
    "Link",
    "Markdown Editor",
    "HTML Editor",
  ].includes(f.fieldtype);
const VOUCHERS = [
  "Purchase Receipt",
  "Purchase Invoice",
  "Stock Entry",
  "Delivery Note",
  "Sales Invoice",
  "Stock Reconciliation",
  "Material Transfer",
  "Material Issue",
  "Material Receipt",
];

const DoctypePick = ({
  label,
  value,
  onChange,
  baseUrl,
  creds,
  live,
  tables = "no",
  help,
}) => (
  <ErpPicker
    label={label}
    value={value || ""}
    disabled={!live}
    deps={[baseUrl, tables]}
    help={help}
    fetchOptions={(txt) => searchDoctypes(baseUrl, creds, { txt, tables })}
    onChange={onChange}
  />
);

const ClassSelect = ({ value, onChange, classes }) => (
  <SingleSelectField
    label="Count only results classed as"
    selected={value || ""}
    onChange={({ selected }) => onChange(selected)}
  >
    {value && !classes.includes(value) && (
      <SingleSelectOption value={value} label={`${value} (no such rule)`} />
    )}
    {classes.map((c) => (
      <SingleSelectOption key={c} value={c} label={c} />
    ))}
  </SingleSelectField>
);

const FormBlock = ({ item, onChange, onRemove, title, link, env, classes }) => {
  const { baseUrl, creds, live } = env;
  const own = useDoctypeFields(baseUrl, creds, item.doctype).fields;
  const parent = useDoctypeFields(baseUrl, creds, item.parentDoctype).fields;
  const child = useDoctypeFields(baseUrl, creds, item.childDoctype).fields;
  // when the form is a child table, patient / company / date are fields of its parent form
  const head = item.parentDoctype ? parent : own;
  const hint = item.parentDoctype ? "Field of the parent form" : undefined;
  return (
    <div className="filters">
      <div className="label">{title}</div>
      {link && (
        <div className="row">
          <SingleSelectField
            label="Rule"
            selected={item.type === "excludes" ? "excludes" : "requires"}
            onChange={({ selected }) => onChange({ type: selected })}
          >
            <SingleSelectOption
              value="requires"
              label="Must have this linked record"
            />
            <SingleSelectOption
              value="excludes"
              label="Must NOT have this linked record"
            />
          </SingleSelectField>
        </div>
      )}
      <div className="row">
        <DoctypePick
          label="Form (doctype)"
          value={item.doctype}
          {...env}
          tables="any"
          onChange={(doctype) =>
            onChange({
              doctype,
              dateField: "",
              companyField: "",
              resultField: "",
              filters: "",
              childLink: "",
            })
          }
        />
        <DoctypePick
          label="Parent form (only if this form is a child table)"
          value={item.parentDoctype}
          {...env}
          help="Patient, company and date are then taken from the parent, e.g. Rapid Test rows → Lab Request"
          onChange={(parentDoctype) =>
            onChange({
              parentDoctype: parentDoctype || "",
              dateField: "",
              companyField: "",
              entityField: "",
            })
          }
        />
      </div>
      <div className="row">
        <FieldSelect
          label="Date field"
          value={item.dateField}
          fields={head}
          help={hint}
          filter={(f) => DATE_TYPES.includes(f.fieldtype)}
          onChange={(dateField) => onChange({ dateField })}
        />
        {link ? (
          <FieldSelect
            label="Patient field"
            value={item.entityField}
            fields={head}
            help={hint}
            filter={isLinkish}
            onChange={(entityField) => onChange({ entityField })}
          />
        ) : (
          <FieldSelect
            label="Company field"
            value={item.companyField}
            fields={head}
            help={hint}
            allowNone
            filter={isCompanyLink}
            onChange={(companyField) => onChange({ companyField })}
          />
        )}
      </div>
      {link && (
        <div className="row">
          <InputField
            label="Days before the record"
            type="number"
            min="0"
            value={String(item.beforeDays ?? 0)}
            onChange={({ value }) =>
              onChange({ beforeDays: value === "" ? "" : Number(value) })
            }
          />
          <InputField
            label="Days after the record"
            type="number"
            min="0"
            value={String(item.afterDays ?? 0)}
            onChange={({ value }) =>
              onChange({ afterDays: value === "" ? "" : Number(value) })
            }
          />
        </div>
      )}
      <div className="row">
        <FieldSelect
          label="Result field (free text, optional)"
          value={item.resultField}
          fields={own}
          allowNone
          filter={isTextual}
          onChange={(resultField) =>
            onChange({
              resultField,
              resultClass: resultField ? item.resultClass : "",
            })
          }
        />
        {item.resultField && (
          <ClassSelect
            value={item.resultClass}
            classes={classes}
            onChange={(resultClass) => onChange({ resultClass })}
          />
        )}
      </div>
      <div className="row">
        <DoctypePick
          label="Diagnosis / condition table (optional)"
          value={item.childDoctype}
          {...env}
          tables="any"
          help="e.g. Selected Diagnosis"
          onChange={(childDoctype) =>
            onChange({
              childDoctype: childDoctype || "",
              childFilters: "",
              childLink: "",
            })
          }
        />
        {item.childDoctype && (
          <FieldSelect
            label="Link field (only if it is a separate doctype)"
            value={item.childLink}
            fields={child}
            allowNone
            filter={(f) => f.fieldtype === "Link" || f.fieldtype === "Data"}
            help="Empty = a child table of this form"
            onChange={(childLink) => onChange({ childLink })}
          />
        )}
      </div>
      <DoctypeFilters
        value={item.filters}
        fields={own}
        onChange={(filters) => onChange({ filters })}
      />
      {item.childDoctype && (
        <>
          <div className="label">Conditions on {item.childDoctype}</div>
          <DoctypeFilters
            value={item.childFilters}
            fields={child}
            onChange={(childFilters) => onChange({ childFilters })}
          />
        </>
      )}
      <Button small destructive onClick={onRemove}>
        Remove
      </Button>
    </div>
  );
};

export default function AdvancedSources({
  m,
  onChange,
  agg,
  baseUrl,
  creds,
  live,
  childFields,
}) {
  const env = { baseUrl, creds, live };
  const sources = m.sources || [];
  const links = m.links || [];
  const rules = (m.classify && m.classify.rules) || [];
  const shownRules = rules.length ? rules : PRESETS.generic;
  const classes = [...new Set(shownRules.map((r) => r.cls).filter(Boolean))];
  const patch = (key, list, i) => (o) =>
    onChange({ [key]: list.map((x, j) => (j === i ? { ...x, ...o } : x)) });
  const remove = (key, list, i) => () =>
    onChange({ [key]: list.filter((_, j) => j !== i) });
  const setRules = (next) => onChange({ classify: { rules: next } });

  if (agg === "stock") {
    const s = m.stock || {};
    const set = (o) => onChange({ stock: { ...s, ...o } });
    const vouchers = [...new Set([...VOUCHERS, ...(s.voucherTypes || [])])];
    return (
      <div className="filters">
        <div className="label">Stock ledger</div>
        <div className="row">
          <SingleSelectField
            label="What to measure"
            selected={s.metric || ""}
            onChange={({ selected }) => set({ metric: selected })}
          >
            {STOCK_METRICS.map((x) => (
              <SingleSelectOption
                key={x.value}
                value={x.value}
                label={x.label}
              />
            ))}
          </SingleSelectField>
          <InputField
            label="Items (pattern over item code and name)"
            value={s.itemPattern || ""}
            helpText="Regular expression, e.g. artem.*lumef|^ACT"
            onChange={({ value }) => set({ itemPattern: value })}
          />
        </div>
        <div className="row">
          {(s.metric === "received" || s.metric === "issued") && (
            <MultiSelectField
              label="Voucher types (empty = all)"
              selected={s.voucherTypes || []}
              onChange={({ selected }) => set({ voucherTypes: selected })}
            >
              {vouchers.map((v) => (
                <SingleSelectOption key={v} value={v} label={v} />
              ))}
            </MultiSelectField>
          )}
          {s.metric === "stockoutdays" && (
            <SingleSelectField
              label="Count stock-outs"
              selected={s.level || "class"}
              onChange={({ selected }) => set({ level: selected })}
            >
              <SingleSelectOption
                value="class"
                label="For the items together"
              />
              <SingleSelectOption
                value="item"
                label="Item by item (item-days)"
              />
            </SingleSelectField>
          )}
        </div>
        <p className="hint">
          Uses the Stock Ledger Entry of each facility’s company. Narrow it with
          the filters above, e.g. not cancelled or one warehouse type. Stock-out
          days are days on which the end-of-day balance is zero or below, for a
          facility that has had stock of these items.
        </p>
      </div>
    );
  }

  return (
    <div className="filters">
      <div className="label">
        Several forms, linked records and results (optional)
      </div>
      {m.childDoctype && (
        <div className="row">
          <SingleSelectField
            label="Diagnosis lookup"
            selected={m.childMode === "child-first" ? "child-first" : "parent"}
            onChange={({ selected }) => onChange({ childMode: selected })}
          >
            <SingleSelectOption
              value="parent"
              label="Read the records first, then check the diagnosis"
            />
            <SingleSelectOption
              value="child-first"
              label="Find the diagnosis rows first (faster for a rare diagnosis)"
            />
          </SingleSelectField>
          <FieldSelect
            label="Link field (only if the diagnosis is a separate doctype)"
            value={m.childLink}
            fields={childFields}
            allowNone
            filter={(f) => f.fieldtype === "Link" || f.fieldtype === "Data"}
            help="Empty = a child table of the form"
            onChange={(childLink) => onChange({ childLink })}
          />
        </div>
      )}
      {sources.map((s, i) => (
        <FormBlock
          key={i}
          item={s}
          env={env}
          classes={classes}
          title={`Also count this form (${i + 2})`}
          onChange={patch("sources", sources, i)}
          onRemove={remove("sources", sources, i)}
        />
      ))}
      <Button
        small
        onClick={() =>
          onChange({
            sources: [
              ...sources,
              {
                doctype: "",
                childDoctype: m.childDoctype || "",
                childFilters: m.childFilters || "",
                childLink: m.childLink || "",
                childMode: m.childMode || "",
              },
            ],
          })
        }
      >
        Add a form counted in the same indicator
      </Button>
      {links.map((l, i) => (
        <FormBlock
          key={i}
          link
          item={l}
          env={env}
          classes={classes}
          title={`Linked record ${i + 1} (same patient, dated within a window)`}
          onChange={patch("links", links, i)}
          onRemove={remove("links", links, i)}
        />
      ))}
      <Button
        small
        onClick={() =>
          onChange({
            links: [
              ...links,
              {
                type: "requires",
                doctype: "",
                entityField: m.entityField || "patient",
                beforeDays: 3,
                afterDays: 3,
              },
            ],
          })
        }
      >
        Add a linked record rule
      </Button>
      {(links.some((l) => l.resultField) ||
        sources.some((s) => s.resultField) ||
        m.resultField) && (
        <>
          <div className="label">
            Result rules (first match wins; accents, case and markup are
            ignored)
          </div>
          {shownRules.map((r, i) => (
            <div className="row" key={i}>
              <InputField
                label="Class"
                value={r.cls || ""}
                onChange={({ value }) =>
                  setRules(
                    shownRules.map((x, j) =>
                      j === i ? { ...x, cls: value } : x,
                    ),
                  )
                }
              />
              <InputField
                label="Pattern (regular expression)"
                value={r.pattern || ""}
                onChange={({ value }) =>
                  setRules(
                    shownRules.map((x, j) =>
                      j === i ? { ...x, pattern: value } : x,
                    ),
                  )
                }
              />
              <Button
                small
                destructive
                onClick={() => setRules(shownRules.filter((_, j) => j !== i))}
              >
                Remove
              </Button>
            </div>
          ))}
          <Button
            small
            onClick={() => setRules([...shownRules, { cls: "", pattern: "" }])}
          >
            Add a rule
          </Button>
          <p className="hint">
            Test it below: results no rule recognises are listed, never guessed.
          </p>
        </>
      )}
      {m.breakdown && m.breakdown.by === "age" && (
        <div className="row">
          <SingleSelectField
            label="Age is measured on"
            selected={m.ageAt === "record" ? "record" : "period"}
            onChange={({ selected }) => onChange({ ageAt: selected })}
          >
            <SingleSelectOption
              value="period"
              label="The last day of the period"
            />
            <SingleSelectOption
              value="record"
              label="The date of each visit (needs the patient’s date of birth)"
            />
          </SingleSelectField>
        </div>
      )}
    </div>
  );
}
