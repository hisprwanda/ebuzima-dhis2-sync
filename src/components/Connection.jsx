import {
  Button,
  Checkbox,
  InputField,
  MultiSelectField,
  MultiSelectOption,
  NoticeBox,
  SingleSelectField,
  SingleSelectOption,
} from "@dhis2/ui";
import React, { useState } from "react";
import { getVersions, testConnection } from "../lib/erpnext.mjs";
import { isCH, SOURCES, sourceReady } from "../lib/source.mjs";
import { DEFAULT_LIMITS } from "../lib/limits.mjs";
import { newDataset } from "../lib/store.mjs";
import { srcName } from "../lib/source.mjs";

const LIMIT_FIELDS = [
  [
    "erpConcurrency",
    `${srcName()} requests at the same time`,
    `Lower it if ${srcName()} is slow`,
  ],
  [
    "erpDelayMs",
    `Pause between ${srcName()} requests (ms)`,
    "Spaces requests out",
  ],
  [
    "erpRetries",
    `Retries when ${srcName()} is busy`,
    "Waits longer after each retry",
  ],
  ["dhisBatchSize", "Values per DHIS2 import request", "Big periods are split"],
  [
    "dhisDelayMs",
    "Pause between DHIS2 imports (ms)",
    "Only matters for many batches",
  ],
];

const Connection = ({
  config,
  update,
  creds,
  stored,
  updateCreds,
  dataSets,
}) => {
  const ch = isCH(config);
  const setCh = (patch) => update({ ch: { ...(config.ch || {}), ...patch } });
  const [status, setStatus] = useState(null);
  const [testing, setTesting] = useState(false);

  const test = async () => {
    setTesting(true);
    setStatus(null);
    try {
      const user = await testConnection(config.baseUrl, creds);
      if (ch) {
        const missing = !user.tables
          ? ` No table starting with “${creds.prefix ?? "tab"}” was found in database ${creds.database}: check the database name and the table prefix.`
          : !user.hasCompany
            ? ` ${user.tables} tables found, but not ${creds.prefix ?? "tab"}Company (facilities are read from it).`
            : ` ${user.tables} replicated tables found in ${user.database}.`;
        setStatus({
          ok: !!user.tables,
          text: `Connected to ClickHouse ${user.version} as ${user.user}.${missing}`,
          chInfo: true,
        });
      } else {
        setStatus({
          ok: true,
          text: `Connected to ERPNext as ${user}`,
          versions: null,
          loadingVersions: true,
        });
        const versions = await getVersions(config.baseUrl, creds);
        setStatus({
          ok: true,
          text: `Connected to ERPNext as ${user}`,
          versions,
        });
      }
    } catch (e) {
      setStatus({
        ok: false,
        text: `${e.message}. If this is a network error, check CORS or use a reverse proxy (see README).`,
      });
    }
    setTesting(false);
  };

  const selected = config.datasets.map((d) => d.dataSetId);

  const onSelect = (next) => {
    const removed = config.datasets.filter((d) => !next.includes(d.dataSetId));
    const loses = removed.filter(
      (d) => d.mappings.length || d.facilities.length,
    );
    if (
      loses.length &&
      !window.confirm(
        `Removing ${loses.length} data set(s) also deletes their mappings, facilities and schedules. Continue?`,
      )
    ) {
      return;
    }
    update({
      datasets: next.map(
        (id) =>
          config.datasets.find((d) => d.dataSetId === id) || newDataset(id),
      ),
    });
  };

  return (
    <>
      <div className="section">
        <h2>Data source</h2>
        <div className="row">
          <SingleSelectField
            label="Read the health data from"
            selected={config.dataSource || "clickhouse"}
            onChange={({ selected }) => {
              setStatus(null);
              update({ dataSource: selected });
            }}
          >
            {SOURCES.map((o) => (
              <SingleSelectOption
                key={o.value}
                value={o.value}
                label={o.label}
              />
            ))}
          </SingleSelectField>
        </div>
        <div className="row">
          <InputField
            label={ch ? "ClickHouse URL (HTTP interface)" : "ERPNext URL"}
            placeholder={
              ch
                ? "https://clickhouse.example.org:8443"
                : "https://erp.example.org"
            }
            value={config.baseUrl}
            onChange={({ value }) => update({ baseUrl: value || "" })}
          />
        </div>
        {ch ? (
          <>
            <div className="row">
              <InputField
                label="User name"
                value={stored.chUser || ""}
                onChange={({ value }) =>
                  updateCreds({ ...stored, chUser: value || "" })
                }
              />
              <InputField
                label="Password"
                type="password"
                value={stored.chPassword || ""}
                onChange={({ value }) =>
                  updateCreds({ ...stored, chPassword: value || "" })
                }
              />
            </div>
            <div className="row">
              <InputField
                label="Database"
                placeholder="ebuzima"
                helpText="The database that holds the replicated tables"
                value={config.ch?.database || ""}
                onChange={({ value }) => setCh({ database: value || "" })}
              />
              <InputField
                label="Table prefix"
                placeholder="tab"
                helpText="ERPNext tables are called tabPatient, tabPatient Encounter, ..."
                value={config.ch?.prefix ?? "tab"}
                onChange={({ value }) => setCh({ prefix: value ?? "" })}
              />
              <InputField
                label="Deleted-rows column (optional)"
                placeholder="_is_deleted"
                helpText="Rows where it is not 0 are left out"
                value={config.ch?.deletedColumn || ""}
                onChange={({ value }) => setCh({ deletedColumn: value || "" })}
              />
            </div>
            <div className="row">
              <Checkbox
                label="Read with FINAL (tables that keep several versions of a row, such as ReplacingMergeTree)"
                checked={config.ch?.final !== false}
                onChange={({ checked }) => setCh({ final: checked })}
              />
              <Checkbox
                label="Leave out cancelled documents (docstatus 2)"
                checked={config.ch?.excludeCancelled !== false}
                onChange={({ checked }) => setCh({ excludeCancelled: checked })}
              />
            </div>
            <p className="hint">
              The user name and password are kept only in this browser, not in
              DHIS2 or in exports. Use a dedicated read-only ClickHouse user
              limited to this database. Scheduled runs read CH_USER and
              CH_PASSWORD from environment variables (see the Schedule tab). The
              ClickHouse server must use HTTPS and allow this DHIS2 address
              (CORS), see the README.
            </p>
          </>
        ) : (
          <>
            <div className="row">
              <InputField
                label="API key"
                value={creds.apiKey || ""}
                onChange={({ value }) =>
                  updateCreds({ ...stored, apiKey: value || "" })
                }
              />
              <InputField
                label="API secret"
                type="password"
                value={creds.apiSecret || ""}
                onChange={({ value }) =>
                  updateCreds({ ...stored, apiSecret: value || "" })
                }
              />
            </div>
            <p className="hint">
              The API key and secret are kept only in this browser, not in
              DHIS2. Scheduled runs read them from environment variables instead
              (see the Schedule tab).
            </p>
          </>
        )}
        <Button
          onClick={test}
          loading={testing}
          disabled={!sourceReady(config.baseUrl, creds)}
        >
          Test connection
        </Button>
        {status && (
          <div style={{ marginTop: 12 }}>
            <NoticeBox
              valid={status.ok}
              error={!status.ok}
              title={status.ok ? "Success" : "Problem"}
            >
              {status.text}
              {status.ok && !status.loadingVersions && !status.chInfo && (
                <ul className="versions">
                  {status.versions ? (
                    <>
                      <li>
                        ERPNext version:{" "}
                        {status.versions.erpnext || "not reported"}
                      </li>
                      <li>
                        Healthcare module version:{" "}
                        {status.versions.healthcare ||
                          (status.versions.erpnext
                            ? "not installed as a separate app (older ERPNext versions include it inside ERPNext)"
                            : "not reported")}
                      </li>
                      {status.versions.frappe && (
                        <li>Frappe framework: {status.versions.frappe}</li>
                      )}
                    </>
                  ) : (
                    <li>
                      Versions could not be read (this API user may not be
                      allowed to).
                    </li>
                  )}
                </ul>
              )}
            </NoticeBox>
          </div>
        )}
      </div>

      <div className="section">
        <h2>DHIS2 data sets</h2>
        <div className="row">
          <MultiSelectField
            label="Aggregate data sets to send to"
            selected={selected}
            filterable
            clearable
            onChange={({ selected: next }) => onSelect(next)}
          >
            {dataSets.map((ds) => (
              <MultiSelectOption
                key={ds.id}
                value={ds.id}
                label={`${ds.displayName} (${ds.periodType})`}
              />
            ))}
          </MultiSelectField>
        </div>
        <p className="hint">
          Each selected data set gets its own facilities, indicator mappings,
          identifier scheme and schedule on the next tabs.
        </p>
      </div>

      <div className="section">
        <h2>Load control</h2>
        <p className="hint">
          Keeps big runs (hundreds of facilities) from overloading {srcName()} or
          DHIS2. Both the app and the scheduled runner use these saved values.
          Leave a field empty for its default.
        </p>
        <div className="row">
          {LIMIT_FIELDS.map(([key, label, help]) => (
            <InputField
              key={key}
              label={label}
              type="number"
              min="0"
              placeholder={String(DEFAULT_LIMITS[key])}
              helpText={help}
              value={config.limits?.[key] ?? ""}
              onChange={({ value }) =>
                update({ limits: { ...(config.limits || {}), [key]: value } })
              }
            />
          ))}
        </div>
        <Button
          small
          onClick={() => update({ limits: {} })}
          disabled={!Object.keys(config.limits || {}).length}
        >
          Reset to defaults
        </Button>
      </div>
    </>
  );
};

export default Connection;
