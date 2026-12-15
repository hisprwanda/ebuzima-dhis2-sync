// Free-text result classification (positive / negative / ...), shared by the app and the runner.
//
// Lab results are typed by hand ("Pos", "+++", "<p>Negative</p>", "P. falciparum seen"), so a plain
// "= Positive" filter misses most of them. A rule list maps the text to a class instead:
//   - the text is first normalised: HTML / rich-text markup removed, accents removed, lower case,
//     white space collapsed
//   - the rules are tried top to bottom, the first pattern (a regular expression) that matches wins
//     (so put "negative" rules before "positive" ones: "not detected" must not match "detected")
//   - text no rule matches is "unclassified" and is reported, never guessed
// The built-in rule set is deliberately small and generic; a facility's own spellings are added as
// rules on the mapping.

export function normalizeText(value) {
    let s = String(value === null || value === undefined ? '' : value)
    s = s
        .replace(/<[^>]*>/g, ' ')
        .replace(/&nbsp;/gi, ' ')
        .replace(/&amp;/gi, '&')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&#?\w+;/g, ' ')
    s = s.normalize('NFD').replace(/[̀-ͯ]/g, '')
    return s.toLowerCase().replace(/\s+/g, ' ').trim()
}

export const PRESETS = {
    generic: [
        {
            cls: 'negative',
            pattern:
                '^(-|neg\\.?)$|\\b(negative|negatif|not detected|non[- ]?reactive|not seen|absent|no (malaria )?(parasites?|plasmodium)( seen| found| detected| present)?)\\b',
        },
        {
            cls: 'positive',
            pattern:
                '^(\\+{1,4}|pos\\.?)$|\\b[1-4] ?\\+|\\b(positive|positif|detected|reactive|plasmodium|falciparum|parasites? (seen|found|present|detected))\\b',
        },
    ],
}

// -> [{ cls, re }]; throws an error naming the rule when a pattern is not a valid expression
export function compileRules(rules) {
    const list = Array.isArray(rules) && rules.length ? rules : PRESETS.generic
    return list
        .filter((r) => r && r.cls && r.pattern)
        .map((r) => {
            try {
                return { cls: String(r.cls).trim(), re: new RegExp(r.pattern, 'i') }
            } catch (e) {
                throw new Error(`The result rule for “${r.cls}” is not a valid pattern: ${e.message}`)
            }
        })
}

// -> class name, or null when empty or no rule matches
export function classifyValue(value, compiled) {
    const text = normalizeText(value)
    if (!text) return null
    for (const r of compiled) if (r.re.test(text)) return r.cls
    return null
}

// Count of the most frequent texts no rule matched, for the "check your rules" report.
export function topUnclassified(map, n = 10) {
    return [...map.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, n)
        .map(([text, count]) => ({ text, count }))
}
