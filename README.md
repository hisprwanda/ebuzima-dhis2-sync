# eBuzima DHIS2 Sync

By HISP Rwanda.


A DHIS2 web app that computes aggregate numbers from ERPNext Healthcare
(Patient Encounter, Patient, Lab Test, Inpatient Record, …) and pushes them to
one or more DHIS2 data sets through `/api/dataValueSets`, manually or on a schedule.

## Features

- **Several data sets at once**: pick any number of aggregate data sets; each has its own
  facilities, indicator mappings, identifier scheme and schedule.
- **Organisation unit navigation**: choose the DHIS2 org unit for each ERPNext company by browsing
  the org unit tree. Units not assigned to the data set are flagged.
- **Map by UID, code or name**: per data set, choose how org units, data elements and category
  option combos are identified in the data that is sent (`orgUnitIdScheme`, `dataElementIdScheme`,
  `categoryOptionComboIdScheme`).
- **Bulk import** of facility and indicator mappings from CSV or JSON, matched by UID, code or name,
  with a review table before anything is applied. CSV templates can be downloaded.
- **Save and export**: mappings are saved in the DHIS2 data store (`erpnext-sync/config`) and can be
  exported/imported as JSON (all settings, or one data set), or as CSV.
- **Cron schedule per data set**, executed by the included runner (see below).
- **ERPNext navigation**: browse ERPNext the way you browse DHIS2. Pick the doctype from a searchable list
  (with a "Healthcare doctypes only" switch), then choose its date field, company field and sum field from
  the doctype's real fields, and build filters with a field / operator / value editor instead of raw JSON.
  The *ERPNext explorer* tab lets you try a doctype or report against a company and date range, see the
  records or rows it returns, and add it as a mapping once the numbers look right.
- **ERPNext reports as a data source**: map a Script Report, Query Report or Report Builder report (including
  custom reports) to DHIS2. Two modes: *one number for one data element* (pick the value column, a row
  filter such as `gender = Female`, and sum/count/first/max/min), or *many numbers* where each report row
  names its data element (and optionally category option combo and org unit) by UID, code or name.
  Report filters can use the tokens `{company}`, `{from_date}`, `{to_date}`, `{period}` and `{year}`, which are
  filled in for every facility and period. Mappings that share a report and filters run it once per
  facility and period. Report mappings are saved and moved with the JSON export/import (the CSV export
  covers doctype mappings only).
- **Relative periods for every data set**: Daily, Monthly, Quarterly and Yearly data sets all support
  "last N completed periods", "current period(s) to date", "year to date" and "last year", both when sending
  and on schedules. On the Send tab, *Same relative period for every data set* applies one choice to all
  data sets at once, each resolved in its own period type.
- **Daily data sets** (alongside Monthly, Quarterly and Yearly): send a single day or a **date range**
  (From / To, plus "Last 7 / 30 days" shortcuts, up to 366 days). Each day is computed and imported as
  its own DHIS2 period (`yyyyMMdd`).
- **Sync status and history**: every manual or scheduled run is recorded per period with its result
  (Success / Partly sent / Failed) and the counts imported, updated, ignored and failed, including the
  reason for each problem. See the *Sync status* tab.

The ERPNext API key/secret stays in this browser's localStorage only. It is never saved to DHIS2 or
included in exports.

## Using the app

1. **Connection & data sets**: ERPNext URL, API key/secret, then select data sets.
2. **ERPNext explorer**: browse and test ERPNext doctypes and reports, then add them as mappings.
3. **Mappings** (one tab per data set):
   - *Identifiers*: UID / Code / Name for org units, data elements and category option combos.
   - *Facilities*: ERPNext Company → org unit (tree browser). "Add all ERPNext companies" fills the list.
   - *Indicators*: an ERPNext doctype query (`count` or `sum`) or an ERPNext report → data element + category option combo.
   - *Bulk import*: see below.
4. **Send data**: choose the period (for Daily data sets a date range), compute a preview, optionally
   dry-run, then send. Each period is imported separately, so one rejected day does not stop the rest.
5. **Sync status**: history of all runs (manual and scheduled), filterable by data set and result,
   with per-period details for anything that was not a clean success.
6. **Schedule**: enable a cron schedule per data set. Save settings afterwards.

### Bulk import formats

Facilities CSV (headers are case-insensitive; `,` `;` or tab separators):

```
company,orgunit_code
My Hospital Ltd,OU_0001
```
Use `orgunit_uid`, `orgunit_code`, `orgunit_name` (or a plain `orgunit` column) and pick the matching
"Match org units by" option.

Indicators CSV:

```
label,doctype,dateField,companyField,aggregation,sumField,filters,dataElement_code,categoryOptionCombo_name
OPD visits,Patient Encounter,encounter_date,company,count,,"[[""docstatus"",""="",1]]",OPD_VISITS,default
```
Columns `dataElement_uid|code|name` and `categoryOptionCombo_uid|code|name` (or plain `dataElement` /
`categoryOptionCombo`). If the category option combo is blank and the data element has only one, it is
used automatically. The CSV exported from the Mappings tab can be edited and re-imported.

## Scheduling

A DHIS2 app only runs while it is open in a browser, so scheduled sending is done by a small Node.js
program, `runner/sync-runner.mjs` (a single-file build is in `runner/dist/sync-runner.mjs`; rebuild it
with `yarn build:runner`). It reads the saved schedules from the DHIS2 data store and writes the result
of each run back, which the Schedule tab shows as "Last run".

```
export DHIS2_URL=https://dhis2.example.org
export DHIS2_TOKEN=d2pat_xxx            # or DHIS2_USER / DHIS2_PASSWORD
export ERP_API_KEY=xxx
export ERP_API_SECRET=xxx
# export ERP_URL=https://erp.example.org   # only if the app uses a relative proxy URL

node sync-runner.mjs --list                 # schedules and next runs
node sync-runner.mjs --run-now --dry-run    # test, nothing saved in DHIS2
node sync-runner.mjs --run-now --dataset <UID>

# run continuously, either:
* * * * * node /path/sync-runner.mjs --tick >> /var/log/erpnext-dhis2.log 2>&1   # crontab
node sync-runner.mjs --daemon                                                    # systemd / pm2 / Docker
```

- Requires Node.js 18+. The runner machine needs network access to both ERPNext and DHIS2, so CORS
  is not an issue there.
- The DHIS2 account must be able to read the `erpnext-sync` data store namespace (use the account that
  saved the settings, or share the entries) and have data entry rights on the org units.
- **Daily data sets**: "Last day to send" is yesterday or today, and *Days to send* (e.g. 3) re-sends the
  last N days on every run so late-entered records are picked up (re-sending overwrites). Backfill a range
  with `node sync-runner.mjs --run-now --dataset <UID> --from 2026-10-01 --to 2026-10-31`
  (add `--dry-run` to test first).
- Every run, including failures, is written to the history shown on the Sync status tab.
- Cron uses the runner machine's time zone. "Last completed period" is resolved when the job runs
  (e.g. a monthly job on the 1st sends the previous month).
- Safety: if any value cannot be computed in ERPNext, or a mapping is invalid, the run sends nothing
  for that data set and records the error.

## Large installations (hundreds of facilities)

The app is built so that a run does not overload ERPNext or DHIS2:

- **Grouped queries.** A doctype mapping with a company field is answered with ONE ERPNext request for all
  facilities (grouped by company) instead of one per facility, so 600 facilities x 6 mappings is about 6
  requests, not 3,600. A mapping without a company field is asked once and shared. The first time it uses
  grouping on an ERPNext server it cross-checks the result against a plain count, and if the server does not
  support grouping (or answers differently) it falls back to one request per company and remembers that.
- **Throttling.** At most 3 ERPNext requests run at once (change it under *Load control* on the Connection
  tab), optionally with a pause between requests.
- **Retries.** ERPNext timeouts, dropped connections and 429/502/503/504 responses are retried with a growing
  wait (and the server's `Retry-After`). Real errors such as 403 or a bad filter are not retried.
- **DHIS2 batches.** Each period is imported in batches (5,000 values by default), with retries on 429/502/503/504
  and dropped connections. If one batch fails, the others still go in and the period is shown as *Partly sent*
  with the number of values to redo; sending it again is safe.
- **Reports** cannot be grouped, because they run per company through the `{company}` token. For many facilities
  use a report in *rows* mode that returns one row per organisation unit: it runs once.
- **Where to run it.** Use the scheduled runner (off-peak) for big loads. The runner reads the same load
  settings and logs how many ERPNext requests it made, e.g.
  `ERPNext requests: 9 (retried 1, grouped queries 6, ungrouped fallbacks 0)`.

## ERPNext setup

- Create an API key/secret for a user with read access to the mapped doctypes
  (User → API Access → Generate Keys).
- **CORS** (browser use only): serve both behind one reverse proxy (e.g. nginx `/erp/` → ERPNext), or allow
  your DHIS2 origin in ERPNext `site_config.json`: `"allow_cors": "https://your-dhis2-host"`, then
  `bench restart`.

```
location /erp/ {
    proxy_pass http://erpnext-host:8000/;
    proxy_set_header Host $host;
}
```

## Filters

A JSON array of `[field, operator, value]`, e.g. `[["sex","=","Female"],["docstatus","=",1]]`.
The chosen period is applied automatically to the mapping's date field, and the company to its company
field.

## Build and install

```
yarn install
yarn start         # dev server against your DHIS2 instance
yarn build         # build/bundle/ebuzima-dhis2-sync-2.0.0.zip  <- upload this in App Management
yarn build:runner  # runner/dist/sync-runner.mjs
yarn test:unit
```

## Notes

- Supported period types: Daily, Monthly, Quarterly, Yearly.
- A date range makes one ERPNext query per day x facility x mapping, so very long ranges on many
  facilities take a while; prefer the runner for large backfills.
- Import strategy is CREATE_AND_UPDATE, so re-sending a period overwrites it.
- Settings saved by the earlier single-data-set version are upgraded automatically; save once to keep
  the upgrade.
- Review the starter templates: field names differ between ERPNext versions and customisations.

## Large installations (thousands of mappings)

Settings are stored as a small `config` entry (connection, limits, schedules) plus one `ds-<DataSetUID>`
entry per data set in the `erpnext-sync` data store namespace, so mappings spread over many data sets stay
small per request. Installations saved by earlier versions are read as before and converted on the next
save. The mapping list has search and paging, and the scheduled runner only loads the data sets that are due.

If a single data set holds several thousand mappings and saving fails with HTTP 413, raise the reverse proxy
upload limit (nginx: `client_max_body_size 20m;`).

## Aggregation types

Besides **count** and **sum**, a doctype mapping can use:

| Aggregation | What it does |
| --- | --- |
| Count distinct patients | Each patient (or other field) once, e.g. patients tested for HIV |
| New cases | Patients with no earlier matching record at that facility (first ever diagnosis / first ANC visit) |
| Repeat visits | Records that are not the patient's first |
| N or more records | Patients with at least N records in the period (e.g. 4+ ANC visits) |
| Bed-days | Days a bed was occupied inside the period (admission day counts, discharge day does not) |

Other options on the same mapping:

* **Split into category option combos** by the value of a field (sex), or by age group. A field or date of
  birth on the same doctype is done by ERPNext (fast, one query per group). A field on the patient record
  reads the records one by one.
* **Child table condition** (e.g. `Patient Encounter Diagnosis` with `diagnosis like %Malaria%`): only records
  that have a matching child row are used.
* **Calculation**: a ratio / percentage of two other mappings of the data set, matched by label.
  Tick “helper only” on the two parts if they should not be sent themselves.

Aggregations that read individual records stop a period that needs more than 200,000 records (setting
`erpMaxRows`, `erpPageSize` in the load controls) so that one mapping cannot overload ERPNext.
The starter templates cover OPD, malaria, HIV, TB, maternal health, immunization, nutrition, inpatient,
pharmacy, laboratory and finance. Templates marked “(custom, edit)” use doctypes or fields that standard
ERPNext Healthcare does not have; change them to your own.

## Organisation unit groups

On the Mappings tab, under Facilities, pick one or more organisation unit groups. Every unit of those groups
that is assigned to the data set is listed (searchable, 50 per page) with a company selector per row;
the choice is saved straight into the facility list. “Match companies by name” fills empty rows when the
company name equals the unit name, and “Add all unmapped units” adds every unit as a row to complete later.
Companies already used by another row are not offered again. The organisation unit picker can also be
limited to one group.

## Values that already exist in DHIS2

Each data set has a setting “When a value already exists in DHIS2” (Send data tab and Schedule tab; saved
with the data set, so scheduled runs obey it too):

* **Update only values entered by this account; keep values entered by other users** (default). Before an
  import the app reads the existing values of the period and their author (`storedBy`). Values somebody
  else typed or imported are never changed. Values sent earlier by the same account are updated when ERPNext
  gives a new number. If the existing values cannot be read, the period is not sent.
* **Never change existing values**: DHIS2 import strategy `CREATE`; only missing values are added.
* **Overwrite existing values**: the old behaviour (`CREATE_AND_UPDATE`).

The “same account” is the one the app runs as (the logged-in user) or, for the runner, the DHIS2 user of its
token. Values sent from the app by one person and by the runner as another account therefore count as
“entered by someone else” for each other; use “Overwrite” for such a data set if both should update.
Kept values are counted on the Sync status tab (“existing kept”).

## Diagnoses across several forms, linked records, results and stock

For indicators that one form cannot answer (Malaria, and any other diagnosis). All of this runs in the
record-reading engine, so these mappings are slower than a plain count; each period reads the records it needs.

- **Diagnosis table.** Set *Child table doctype* to the table that really holds diagnoses (in eBuzima:
  `Selected Diagnosis`, not `Patient Encounter Diagnosis`). If it is a separate doctype rather than a child table,
  give the *link field* that points to the record. *Diagnosis lookup → find the diagnosis rows first* reads the (few)
  diagnosis rows of the period before the (many) visits; rows are found by their creation date with 3 days of margin
  (`childWindowDays` in the JSON export changes that), so a diagnosis added more than 3 days after the visit is missed.
- **Several forms, one indicator.** *Add a form counted in the same indicator* adds Outpatient Consultation,
  Patient Encounter, Inpatient, Antenatal, Maternity ... Each form has its own date, diagnosis conditions and filters;
  records are added together, patients are de-duplicated across forms for *distinct*, *new* and *repeat*.
- **Linked records.** *Must have* / *Must NOT have* a record of the same patient dated within N days before and/or
  after the visit: a positive test within 3 days (3 before, 3 after), a delivery in the previous 42 days (42 before,
  0 after). A linked form that is a child table with no patient of its own (Rapid Test rows) names its *Parent form*;
  patient, company and date are then read from the parent.
- **Free-text results.** *Result field* and *class* keep only results that classify as, e.g., `positive`. Text is
  normalised (markup, accents, case) and matched against ordered regular-expression rules, first match wins. The
  built-in rules are a small generic set; add your site's own spellings. The **Test** box lists the results no rule
  recognised, they are never guessed.
- **Age on the visit date.** A split by age group from the patient record can measure age on each visit
  (*Age is measured on → date of each visit*) instead of the last day of the period.
- **Stock.** Aggregation *Stock*: closing / opening balance, received, issued, or stock-out days of the items matching
  a pattern, from the Stock Ledger Entry of each facility's company. Stock-out days are days on which the end-of-day
  balance is zero or below, for a facility that has had stock of those items.

The eBuzima templates are marked *(check fields)*: field and form names are assumptions to confirm on your site
(the Test box shows what was read per form). For very large sites (hundreds of thousands of visits a month) computing
these in the database and sending the results is still the faster route.

## ERPNext compatibility

Written against the standard REST API (`frappe.client.get_list`, `get_count`, `frappe.desk.form.load.getdoctype`,
`frappe.utils.change_log.get_versions`), which is the same in Frappe 14 and 15. Tested against a simulated server only;
with ERPNext 14.67 / Healthcare 14.0 / Frappe 14.74 the Healthcare doctypes are the standard v14 ones, and eBuzima's
custom forms are read by the field names you configure. If a server refuses a grouped query (`group_by` / `sum()`),
the app falls back to one query per facility (counts), or to reading the rows and adding them up itself (earlier
records for new/repeat cases, stock ledger sums), which is slower but gives the same numbers.

## Reading from a ClickHouse replica (version 2)

Version 2 can read the health data from a **ClickHouse replica** of ERPNext / eBuzima instead of the ERPNext API. Choose
*Data source → ClickHouse replica* on the Connection tab. Everything else (mappings, facilities, breakdowns, several forms,
linked records, stock, DHIS2 sending, schedules) works the same. Existing installations keep reading from ERPNext until you switch.

**How it connects.** The app sends read-only `SELECT` queries to ClickHouse's HTTP interface (port 8123, or 8443 with TLS)
with HTTP Basic authentication (the user name and password). The user name and password are kept in this browser only, never
in DHIS2 or in exports. Scheduled runs read `CH_USER` and `CH_PASSWORD` from the environment (and `CH_URL` if the app uses a
relative proxy URL).

**Settings.** *Database* (where the replicated tables are), *Table prefix* (`tab`, so the Patient Encounter form is the table
`` `tabPatient Encounter` ``), *Read with FINAL* (used only for tables whose engine merges rows, such as ReplacingMergeTree, so
superseded versions are not counted), *Leave out cancelled documents* (`docstatus = 2`) and an optional *deleted-rows column*
(rows where it is not 0 are left out).

**What you need on the ClickHouse side**

1. **A dedicated read-only user** limited to the replica database, ideally with quotas, for example:
   ```sql
   CREATE USER sync_reader IDENTIFIED WITH sha256_password BY '...' HOST IP '10.0.0.0/8' SETTINGS readonly = 1;
   GRANT SELECT ON ebuzima.* TO sync_reader;
   GRANT SELECT ON system.columns, system.tables TO sync_reader;
   ```
   The app sends no query settings, so a `readonly = 1` user works. It reads `system.columns` and `system.tables` to list forms and fields.
2. **HTTPS.** A DHIS2 page served over HTTPS cannot call a plain-HTTP ClickHouse (browsers block mixed content). Use port 8443 with a
   certificate, or put a reverse proxy in front.
3. **CORS**, because the browser calls ClickHouse from the DHIS2 address. Either let a reverse proxy add the headers
   (`Access-Control-Allow-Origin: https://your-dhis2`, `Access-Control-Allow-Headers: authorization, content-type`,
   `Access-Control-Allow-Methods: POST, OPTIONS`, and answer the `OPTIONS` pre-flight), or in ClickHouse's `config.xml` define
   `http_options_response` with those headers. The scheduled runner does not need CORS.

**Differences from ERPNext to be aware of**

- Report mappings are not available (they are ERPNext's own feature); use doctype mappings, which cover counts, sums, distinct counts,
  several forms, linked records and stock.
- Forms and fields are read from the ClickHouse table definitions, so field *types* are inferred from the column types
  (Date, DateTime, number, text) and company, patient, item links are recognised by their column names.
- Text comparison in ClickHouse is case-sensitive (`=` on `Malaria` does not match `malaria`); the *contains* operator is not.
- Date-only bounds on a DateTime column cover the whole last day, as in ERPNext.
- Free-text values are escaped, and field and table names are checked, before they go into a query.
