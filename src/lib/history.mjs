// Sync history: one entry per run (manual or scheduled) per data set.
export const HISTORY_MAX = 50
export const ISSUE_MAX = 20

const EMPTY_TOTALS = {
    periods: 0,
    periodsOk: 0,
    sent: 0,
    imported: 0,
    updated: 0,
    ignored: 0,
    deleted: 0,
    kept: 0,
    failed: 0,
}

// run: result of sendRows/runDataset, or omitted for a run that failed before sending.
export function makeEntry({ source, dataSetId, dataSetName, ranges = [], dryRun, startedAt, run, message }) {
    const issues = (run?.periods || [])
        .filter((p) => p.state !== 'success')
        .slice(0, ISSUE_MAX)
        .map((p) => ({
            period: p.period,
            state: p.state,
            imported: p.counts.imported,
            updated: p.counts.updated,
            ignored: p.counts.ignored,
            failed: p.failed,
            message: p.message,
        }))
    return {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        at: new Date().toISOString(),
        startedAt: startedAt || new Date().toISOString(),
        source,
        dataSetId,
        dataSetName: dataSetName || dataSetId,
        dryRun: !!dryRun,
        from: ranges[0]?.start || '',
        to: ranges[ranges.length - 1]?.end || '',
        state: run?.state || 'failed',
        message: run?.message || message || 'Run failed',
        totals: run?.totals || { ...EMPTY_TOTALS },
        issues,
    }
}

export function addEntry(entries, entry, max = HISTORY_MAX) {
    return [entry, ...(entries || [])].slice(0, max)
}
