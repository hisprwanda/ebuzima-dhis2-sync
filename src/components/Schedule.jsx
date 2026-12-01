import { useConfig } from '@dhis2/app-runtime'
import {
    Checkbox,
    InputField,
    NoticeBox,
    SingleSelectField,
    SingleSelectOption,
} from '@dhis2/ui'
import React from 'react'
import { nextRuns, validateCron } from '../lib/cron.mjs'
import { relativeCountLabel, relativeOptions } from '../lib/periods.mjs'
import { isReady } from '../lib/sync.mjs'
import ExistingValues from './ExistingValues.jsx'
import StateBadge from './StateBadge.jsx'

const PRESETS = [
    { label: 'Daily at 02:00', cron: '0 2 * * *' },
    { label: 'Weekly, Monday at 03:00', cron: '0 3 * * 1' },
    { label: 'Monthly, 1st at 02:00', cron: '0 2 1 * *' },
    { label: 'Quarterly, 1st of Jan/Apr/Jul/Oct at 02:00', cron: '0 2 1 1,4,7,10 *' },
]

const fmt = (d) =>
    d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })

const ScheduleCard = ({ ds, meta, last, onChange }) => {
    const s = ds.schedule
    const cronError = validateCron(s.cron)
    const preset = PRESETS.findIndex((p) => p.cron === s.cron)
    const runs = !cronError ? nextRuns(s.cron, new Date(), 3) : []
    const set = (patch) => onChange({ schedule: { ...s, ...patch } })
    const daily = meta?.periodType === 'Daily'
    const type = meta?.periodType || 'Monthly'
    const sparse =
        daily && runs.length > 1 && runs[1].getTime() - runs[0].getTime() > 36 * 3600 * 1000

    return (
        <div className="card">
            <h2>{meta?.displayName || ds.dataSetId}</h2>
            {!isReady(ds) && (
                <NoticeBox warning title="Mappings incomplete">
                    Add facilities and complete every indicator mapping, otherwise scheduled runs will
                    fail.
                </NoticeBox>
            )}
            <Checkbox
                label="Run this data set on a schedule"
                checked={!!s.enabled}
                onChange={({ checked }) => set({ enabled: checked })}
            />
            <div className="row" style={{ marginTop: 12 }}>
                <SingleSelectField
                    label="Frequency"
                    selected={preset >= 0 ? String(preset) : 'custom'}
                    onChange={({ selected }) =>
                        selected === 'custom' ? set({}) : set({ cron: PRESETS[Number(selected)].cron })
                    }
                >
                    {PRESETS.map((p, i) => (
                        <SingleSelectOption key={i} value={String(i)} label={p.label} />
                    ))}
                    <SingleSelectOption value="custom" label="Custom cron expression" />
                </SingleSelectField>
                <InputField
                    label="Cron expression (minute hour day month weekday)"
                    value={s.cron}
                    error={!!cronError}
                    validationText={cronError || ''}
                    onChange={({ value }) => set({ cron: value || '' })}
                />
                <SingleSelectField
                    label="Relative period to send"
                    selected={s.period || 'previous'}
                    onChange={({ selected }) => set({ period: selected })}
                >
                    {relativeOptions(type).map((o) => (
                        <SingleSelectOption key={o.value} value={o.value} label={o.label} />
                    ))}
                </SingleSelectField>
                {(!s.period || s.period === 'previous' || s.period === 'current') && (
                    <InputField
                        label={`${relativeCountLabel(type)}, ending on that period`}
                        type="number"
                        min="1"
                        max={daily ? 31 : 12}
                        value={String(s.days || 1)}
                        onChange={({ value }) =>
                            set({ days: Math.max(1, Math.min(daily ? 31 : 12, Number(value) || 1)) })
                        }
                    />
                )}
            </div>
            <p className="hint">
                Sending more than one period each run (for example 3) also picks up records that were
                entered late. Re-sending a period simply updates its values. “Year to date” and “Last
                year” send every period of that year.
            </p>
            {sparse && (
                <p className="hint bad">
                    This is a daily data set but the schedule runs less often than daily, so some
                    days would never be sent. Consider “Daily at 02:00”.
                </p>
            )}
            <ExistingValues ds={ds} onChange={onChange} />
            <Checkbox
                label="Dry run only (validate in DHIS2, do not save)"
                checked={!!s.dryRun}
                onChange={({ checked }) => set({ dryRun: checked })}
            />
            {runs.length > 0 && (
                <p className="hint">
                    Next runs (server time zone may differ): {runs.map(fmt).join(' · ')}
                </p>
            )}
            {last && (
                <p>
                    Last scheduled run {new Date(last.at).toLocaleString()}:{' '}
                    <StateBadge state={last.state} dryRun={last.dryRun} /> {last.message}
                </p>
            )}
        </div>
    )
}

const Schedule = ({ config, updateDataset, metas, history, dirty }) => {
    const { baseUrl } = useConfig()
    let dhis2Url = ''
    try {
        dhis2Url = new URL(baseUrl, window.location.href).toString().replace(/\/$/, '')
    } catch (e) {
        dhis2Url = 'https://your-dhis2-host'
    }

    if (!config.datasets.length) {
        return (
            <NoticeBox title="No data sets">Select data sets on the Connection tab first.</NoticeBox>
        )
    }

    return (
        <>
            <NoticeBox title="How scheduling works">
                A DHIS2 app only runs while someone has it open, so it cannot send data by itself.
                Set each data set's schedule here and save. A small runner program
                (<span className="mono">runner/sync-runner.mjs</span>) on any always-on machine
                reads these saved schedules and does the sending.
            </NoticeBox>
            {dirty && (
                <div style={{ marginTop: 12 }}>
                    <NoticeBox warning title="Unsaved changes">
                        The runner only sees saved settings. Click “Save settings” after editing.
                    </NoticeBox>
                </div>
            )}

            <div className="section" style={{ marginTop: 20 }}>
                {config.datasets.map((ds) => (
                    <ScheduleCard
                        key={ds.dataSetId}
                        ds={ds}
                        meta={metas[ds.dataSetId]}
                        last={history.find((e) => e.source === 'scheduled' && e.dataSetId === ds.dataSetId)}
                        onChange={(patch) => updateDataset(ds.dataSetId, patch)}
                    />
                ))}
            </div>

            <div className="section">
                <h2>Setting up the runner</h2>
                <p className="hint">
                    Needs Node.js 18 or newer. Use a DHIS2 account that can read the data store
                    namespace <span className="mono">erpnext-sync</span> (ideally the one that saved
                    these settings) and enter data for the organisation units.
                </p>
                <pre className="code">{`export DHIS2_URL=${dhis2Url}
export DHIS2_TOKEN=d2pat_xxxxxxxx        # or DHIS2_USER + DHIS2_PASSWORD
export ERP_API_KEY=xxxx
export ERP_API_SECRET=xxxx
# export ERP_URL=${config.baseUrl || 'https://erp.example.org'}   # only if the app uses a relative proxy URL

node sync-runner.mjs --list          # show schedules and next runs
node sync-runner.mjs --run-now --dry-run   # test without saving anything
# backfill a date range of a daily data set:
node sync-runner.mjs --run-now --dataset <UID> --from 2026-10-01 --to 2026-10-15`}</pre>
                <p className="hint">Then pick one way to run it continuously:</p>
                <pre className="code">{`# A) system crontab: checks the schedules every minute
* * * * * cd /opt/erpnext-dhis2-sync && node sync-runner.mjs --tick >> /var/log/erpnext-dhis2.log 2>&1

# B) as a long-running process (systemd, pm2, Docker, ...)
node sync-runner.mjs --daemon`}</pre>
                <p className="hint">
                    Each run is recorded on the Sync status tab and shown here as “Last scheduled run”. If any value of a period
                    cannot be computed in ERPNext, that period is not sent and the error is
                    recorded, so you never get partly filled periods; other periods still go out.
                </p>
            </div>
        </>
    )
}

export default Schedule
