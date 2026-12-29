import { execFileSync } from 'node:child_process';
import console from 'node:console';
import { randomUUID } from 'node:crypto';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

const count = value => Number.isSafeInteger(value) && value >= 0;
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const sha = /^[0-9a-f]{40}$/;
const reportSha = /^[0-9a-f]{7,40}$/;
const v4AttributionCounts = [
  'dead_code_introduced', 'dead_code_inherited',
  'complexity_introduced', 'complexity_inherited', 'complexity_worsened',
  'duplication_introduced', 'duplication_inherited', 'duplication_demoted',
  'invalid_suppression_marker_introduced', 'invalid_suppression_marker_inherited',
  'invalid_threshold_override_introduced', 'invalid_threshold_override_inherited',
  'styling_introduced', 'styling_inherited', 'diff_risk_introduced',
];
const v4SummaryCounts = [
  'dead_code_findings', 'complexity_findings', 'duplication_clone_groups',
  'invalid_suppression_marker_findings', 'invalid_threshold_override_findings', 'total_findings',
];

function matchesHead(value, head) {
  return typeof value === 'string' && reportSha.test(value) && head.startsWith(value);
}

function hasValidByRule(value) {
  return record(value) && Object.values(value).every(count);
}

function ruleTotal(value) {
  return Object.values(value).reduce((total, amount) => total + amount, 0);
}

function hasValidSummary(summary) {
  if (!record(summary) || !v4SummaryCounts.every(key => count(summary[key]))) return false;
  if (typeof summary.dead_code_has_errors !== 'boolean') return false;
  if (!(summary.max_cyclomatic === null || count(summary.max_cyclomatic))) return false;
  if (!hasValidByRule(summary.by_rule)) return false;
  const grouped = v4SummaryCounts.slice(0, -1).reduce((total, key) => total + summary[key], 0);
  const byRule = ruleTotal(summary.by_rule);
  return summary.total_findings === grouped && summary.total_findings === byRule;
}

function hasFindingShape(finding, allowLocations = false) {
  if (!record(finding) || typeof finding.rule !== 'string' || !finding.rule) return false;
  if (record(finding.location) && typeof finding.location.path === 'string') return true;
  return allowLocations && Array.isArray(finding.locations) && finding.locations.length > 0
    && finding.locations.every(item => record(item) && typeof item.path === 'string');
}

function hasCountedFindings(findings, total) {
  return count(total) && Array.isArray(findings) && findings.length === total;
}

function hasRuleSummary(summary, total) {
  return record(summary) && count(total) && summary.total_findings === total
    && hasValidByRule(summary.by_rule) && ruleTotal(summary.by_rule) === total;
}

function hasFindingSection(section, totalKey = 'total_findings') {
  return record(section) && section.schema_version === 1
    && hasCountedFindings(section.findings, section[totalKey])
    && hasRuleSummary(section.summary, section[totalKey])
    && section.findings.every(finding => hasFindingShape(finding, true));
}

function hasAttributedFinding(finding) {
  if (!hasFindingShape(finding) || !record(finding.details)) return false;
  if (typeof finding.details.introduced !== 'boolean') return false;
  return finding.details.attribution === undefined
    || ['introduced', 'inherited', 'worsened'].includes(finding.details.attribution);
}

function hasValidDuplication(duplication, summary) {
  if (!record(duplication) || duplication.schema_version !== 1) return false;
  const total = duplication.summary?.total_findings;
  return total === summary.duplication_clone_groups
    && hasCountedFindings(duplication.findings, total)
    && hasRuleSummary(duplication.summary, total)
    && duplication.findings.every(finding => hasFindingShape(finding, true));
}

function hasRequiredHealthSections(sections) {
  return Array.isArray(sections)
    && ['complexity', 'vital-signs', 'css'].every(section => sections.includes(section));
}

function hasAttributedHealthFindings(findings, total) {
  return hasCountedFindings(findings, total) && findings.every(hasAttributedFinding);
}

function hasValidHealth(health, summary) {
  if (!record(health) || health.schema_version !== 1) return false;
  const total = health.summary?.total_findings;
  return total === summary.complexity_findings
    && hasRequiredHealthSections(health.sections)
    && hasRuleSummary(health.summary, total)
    && hasAttributedHealthFindings(health.findings, total);
}

function hasValidArchitecture(architecture) {
  return hasFindingSection(architecture)
    && architecture.total_findings === architecture.summary.total_findings;
}

function isDegradedDiagnostic(diagnostic) {
  return diagnostic.degrades_analysis === true
    || ['base_snapshot_skipped', 'base-snapshot-skipped'].includes(diagnostic.kind);
}

function hasValidDiagnostics(diagnostics) {
  if (diagnostics === undefined) return true;
  return Array.isArray(diagnostics) && diagnostics.every(diagnostic => record(diagnostic)
    && typeof diagnostic.kind === 'string' && typeof diagnostic.message === 'string'
    && (diagnostic.path === undefined || typeof diagnostic.path === 'string')
    && (diagnostic.degrades_analysis === undefined || typeof diagnostic.degrades_analysis === 'boolean'));
}

function deadCodeHasErrors(findings) {
  return findings.some(finding => finding.severity === 'error' || finding.details?.effective_severity === 'error');
}

function hasValidDeadCode(deadCode, summary) {
  return hasFindingSection(deadCode)
    && deadCode.total_findings === summary.dead_code_findings
    && deadCode.findings.every(hasAttributedFinding)
    && summary.dead_code_has_errors === deadCodeHasErrors(deadCode.findings);
}

function hasValidTypeAware(report) {
  return record(report.type_aware) && typeof report.type_aware.enabled === 'boolean'
    && (report.type_aware.version === null || typeof report.type_aware.version === 'string')
    && hasValidDiagnostics(report.workspace_diagnostics);
}

function hasV4Sections(report) {
  if (!hasValidSummary(report.summary)) return false;
  return [
    hasValidDeadCode(report.dead_code, report.summary),
    hasValidDuplication(report.duplication, report.summary),
    hasValidHealth(report.health, report.summary),
    hasValidArchitecture(report.architecture),
    hasValidTypeAware(report),
  ].every(Boolean);
}

function isAudit(report, base, head) {
  if (!record(report)) return false;
  return [
    report.kind === 'audit',
    report.command === 'audit',
    report.protocol_version === 1,
    report.schema_version === 1,
    report.version === '4.0.1',
    ['pass', 'warn', 'fail'].includes(report.verdict),
    count(report.changed_files_count),
    report.base_ref === base,
    matchesHead(report.head_sha, head),
    report.attribution?.gate === 'new-only',
    (report.base_snapshot_skipped === undefined || typeof report.base_snapshot_skipped === 'boolean')
      && report.base_snapshot_skipped !== true,
    report.exit_code === (report.verdict === 'fail' ? 1 : 0),
    hasV4Sections(report),
  ].every(Boolean);
}

function hasValidAttribution(attribution) {
  return record(attribution) && v4AttributionCounts.every(key => count(attribution[key]));
}

function isGateOutcome(outcome) {
  return record(outcome) && ['pass', 'warn', 'fail', 'skipped'].includes(outcome.status)
    && typeof outcome.enforced === 'boolean';
}

function hasConsistentGates(report, status) {
  const gates = report.gate_outcomes;
  if (!record(gates) || !Object.values(gates).every(isGateOutcome)) return false;
  const verdictGate = gates['audit-verdict'];
  const additionalFailure = Object.entries(gates).some(([key, outcome]) =>
    key !== 'audit-verdict' && (outcome.status === 'skipped' || (outcome.status === 'fail' && outcome.enforced)));
  return [
    status === (report.verdict === 'fail' ? 1 : 0),
    report.exit_code === status,
    verdictGate?.status === report.verdict,
    verdictGate?.enforced === true,
    !additionalFailure,
  ].every(Boolean);
}

export function classifyAudit(report, status, base, head) {
  const error = reason => ({ label: 'Audit execution error', reason, exit: 2 });
  if (status !== 0 && status !== 1) return error('Fallow exited with status ' + (Number.isSafeInteger(status) ? status : 'unknown') + '.');
  if (!sha.test(base) || !sha.test(head)) return error('Invalid comparison SHA.');
  if (!isAudit(report, base, head)) return error('Invalid or incomplete changed-code audit JSON.');
  if (!hasValidAttribution(report.attribution)) return error('Missing or invalid finding attribution.');
  if ((report.workspace_diagnostics ?? []).some(isDegradedDiagnostic)) return error('Fallow reported degraded analysis or skipped base data; the audit is unverified.');
  if (!hasConsistentGates(report, status)) return error('Fallow exit status or analysis gates disagree with the audit verdict.');
  return {
    label: { pass: 'Clean', warn: 'Warnings', fail: 'Introduced findings' }[report.verdict],
    reason: { pass: 'No counted findings in the audited scope.', warn: 'Advisory warnings require review.', fail: 'Introduced findings require review (advisory, not a merge gate).' }[report.verdict],
    exit: 0,
    report,
  };
}

const list = value => Array.isArray(value) ? value : [];

const maxExamples = 10;
const maxArtifactFindings = 200;
const attributionCounts = [
  'dead_code_introduced', 'dead_code_inherited',
  'complexity_introduced', 'complexity_inherited', 'complexity_worsened',
  'duplication_introduced', 'duplication_inherited', 'duplication_demoted',
  'styling_introduced', 'styling_inherited', 'diff_risk_introduced',
];

// Encode punctuation/control characters rather than letting PR-controlled
// identifiers inject Markdown or workflow commands.
function displayIdentifier(value) {
  if (typeof value !== 'string' || !value) return 'unknown';
  return value.slice(0, 160).replace(/[^A-Za-z0-9_./ -]/gu,
    character => '\\u{' + character.codePointAt(0).toString(16) + '}');
}

function location(file, line) {
  return { path: displayIdentifier(file), line: count(line) ? line : null };
}

function findingDetails(finding) {
  return record(finding) && record(finding.details) ? finding.details : {};
}

function findingCoordinates(finding) {
  return record(finding) && record(finding.location) ? finding.location : {};
}

function formatLocation({ path, line }) {
  return '`' + path + (line === null ? '' : ':' + line) + '`';
}

function isWorsenedComplexity(details) {
  return details.attribution === 'worsened';
}

function includesComplexityIdentity(details) {
  return details.introduced === true || isWorsenedComplexity(details);
}

function complexityIdentity(finding) {
  const details = findingDetails(finding);
  if (!includesComplexityIdentity(details)) return null;
  const coordinates = findingCoordinates(finding);
  return {
    kind: 'complexity', attribution: isWorsenedComplexity(details) ? 'worsened' : 'introduced',
    name: displayIdentifier(details.name),
    ...location(coordinates.path, coordinates.line),
  };
}

function* complexityIdentities(report) {
  for (const finding of list(report.health?.findings)) {
    const identity = complexityIdentity(finding);
    if (identity) yield identity;
  }
}

function isIntroducedClone(group) {
  const details = record(group?.details) ? group.details : {};
  return details.introduced === true || group?.introduced === true;
}

function duplicationLocations(group) {
  if (Array.isArray(group?.locations)) {
    return group.locations.filter(instance => typeof instance?.path === 'string').slice(0, 2);
  }
  const single = group?.location;
  return record(single) && typeof single.path === 'string' ? [single] : [];
}

function duplicationIdentity(locations) {
  return {
    kind: 'duplication', attribution: 'introduced',
    locations: locations.map(instance => location(instance.path, instance.line)),
  };
}

function* duplicationIdentities(report) {
  for (const group of list(report.duplication?.findings)) {
    if (!isIntroducedClone(group)) continue;
    const locations = duplicationLocations(group);
    if (locations.length) yield duplicationIdentity(locations);
  }
}

function isIntroducedDeadCode(issue, details) {
  return details.introduced === true || (record(issue) && issue.introduced === true);
}

function deadCodeCoordinates(issue, details) {
  const coordinates = findingCoordinates(issue);
  return { path: coordinates.path ?? details.path, line: coordinates.line ?? details.line };
}

function deadCodeIdentity(issue) {
  const details = findingDetails(issue);
  if (!isIntroducedDeadCode(issue, details)) return null;
  const coordinates = deadCodeCoordinates(issue, details);
  if (typeof coordinates.path !== 'string') return null;
  return {
    kind: 'dead_code', attribution: 'introduced', rule: displayIdentifier(issue.rule),
    ...location(coordinates.path, coordinates.line),
  };
}

function* deadCodeIdentities(report) {
  for (const issue of list(report.dead_code?.findings)) {
    const identity = deadCodeIdentity(issue);
    if (identity) yield identity;
  }
}

function* findingIdentities(report) {
  yield* complexityIdentities(report);
  yield* duplicationIdentities(report);
  yield* deadCodeIdentities(report);
}

function formatFinding(finding) {
  switch (finding.kind) {
    case 'complexity':
      return (finding.attribution === 'worsened' ? 'Worsened' : 'Introduced')
        + ' complexity: ' + formatLocation(finding) + ' — `' + finding.name + '`';
    case 'duplication':
      return 'Introduced duplication: ' + finding.locations.map(formatLocation).join(' and ');
    case 'dead_code':
      return 'Introduced dead code (`' + finding.rule + '`): ' + formatLocation(finding);
  }
}

// Retain a bounded structured projection rather than copying source fragments,
// arbitrary diagnostics or suggested commands into a downloadable artifact.
export function artifactReport(result, base, head) {
  const { report } = result;
  if (!report) throw new Error('Cannot retain an invalid audit.');
  const findings = [];
  let truncated = false;
  for (const finding of findingIdentities(report)) {
    if (findings.length === maxArtifactFindings) {
      truncated = true;
      break;
    }
    findings.push(finding);
  }
  return {
    kind: 'fallow-ci-audit-summary', schema_version: 1,
    source_schema_version: report.schema_version,
    fallow_version: typeof report.version === 'string' && /^\d+\.\d+\.\d+$/.test(report.version) ? report.version : null,
    verdict: report.verdict, base_ref: base, head_sha: head,
    changed_files_count: report.changed_files_count,
    total_findings: report.summary.total_findings,
    health_sections: [...report.health.sections],
    type_aware: report.type_aware.enabled ? 'enabled' : 'not enabled',
    attribution: Object.fromEntries(attributionCounts.filter(key => count(report.attribution[key]))
      .map(key => [key, report.attribution[key]])),
    findings, findings_truncated: truncated,
  };
}

function appendAttribution(lines, report) {
  const { attribution } = report;
  lines.push('', 'Changed files: ' + report.changed_files_count, '',
    '| Analysis | Introduced | Inherited |', '| --- | ---: | ---: |');
  for (const [key, label] of [['dead_code', 'Dead code'], ['complexity', 'Complexity'], ['duplication', 'Duplication'], ['styling', 'Styling']]) {
    const measured = suffix => count(attribution[key + '_' + suffix]) ? attribution[key + '_' + suffix] : 'Not reported';
    lines.push('| ' + label + ' | ' + measured('introduced') + ' | ' + measured('inherited') + ' |');
  }
  lines.push('| Total findings | ' + report.summary.total_findings + ' | — |');
  if (count(attribution.complexity_worsened)) lines.push('', 'Worsened complexity: ' + attribution.complexity_worsened);
  if (count(attribution.diff_risk_introduced)) lines.push('', 'Introduced diff risks: ' + attribution.diff_risk_introduced);
}

function appendAnalysisNotes(lines, report) {
  const diagnostics = list(report.workspace_diagnostics);
  if (diagnostics.some(diagnostic => diagnostic.kind === 'boundaries-not-configured')) {
    lines.push('', 'Not evaluated: architecture boundaries (not configured).');
  }
  if (diagnostics.some(diagnostic => diagnostic.kind === 'rule-packs-not-configured')) {
    lines.push('', 'Not evaluated: rule-pack policy (not configured).');
  }
  if (!report.type_aware.enabled) lines.push('', 'Type-aware analysis: not enabled.');
  lines.push('', 'Health sections: ' + report.health.sections.join(', ') + '.');
}

function appendFindingExamples(lines, report) {
  const examples = [];
  for (const finding of findingIdentities(report)) {
    if (examples.length === maxExamples) break;
    examples.push('- ' + formatFinding(finding));
  }
  if (examples.length) lines.push('', 'Examples of introduced or worsened findings (up to 10):', '', ...examples);
}

export function summarize(result) {
  const lines = ['## Fallow: ' + result.label, '', result.reason];
  if (result.report) {
    appendAttribution(lines, result.report);
    appendAnalysisNotes(lines, result.report);
    appendFindingExamples(lines, result.report);
    lines.push('', 'See the audit log for all findings and the CI artifact for bounded structured finding identities; inherited debt is not a merge gate.');
  }
  return lines.join('\n') + '\n';
}

function hasUniqueHead(prefix, expected) {
  try {
    // Fallow emits an abbreviated SHA. Require it to identify exactly the
    // checked-out commit, not merely share a textual prefix with the head.
    const matches = execFileSync('git', ['rev-parse', '--disambiguate=' + prefix],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return matches === expected;
  } catch {
    return false;
  }
}

function logSummary(summary) {
  console.log(summary);
  if (!process.env.GITHUB_STEP_SUMMARY) return;
  try {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  } catch {
    console.log('::warning::Could not write Fallow job summary; verdict preserved in the audit log.');
  }
}

function logProtected(value) {
  // Disable workflow commands for PR-controlled paths/messages in raw output.
  const token = randomUUID();
  console.log('::stop-commands::' + token);
  try {
    console.log(value);
  } finally {
    console.log('::' + token + '::');
  }
}

function validatedResult(file, status, base, head) {
  let report;
  try { report = JSON.parse(readFileSync(file, 'utf8')); } catch { /* classify incomplete output */ }
  const result = classifyAudit(report, /^\d+$/.test(status ?? '') ? Number(status) : 2, base, head);
  if (result.report && !hasUniqueHead(result.report.head_sha, head)) {
    return { label: 'Audit execution error', reason: 'Reported head SHA does not uniquely resolve to the expected commit.', exit: 2 };
  }
  return result;
}

function retainArtifact(result, artifact, base, head) {
  if (!result.report || !artifact) return result;
  try {
    // Only validated, exact-head reports are retained. An existing path is
    // not overwritten, since it might contain stale or untrusted content.
    writeFileSync(artifact, JSON.stringify(artifactReport(result, base, head), null, 2) + '\n', {
      mode: 0o600, flag: 'wx',
    });
    return result;
  } catch {
    return { label: 'Audit execution error', reason: 'Cannot retain validated audit report.', exit: 2 };
  }
}

function logDiagnostics(file) {
  if (!file) return true;
  try {
    const diagnostics = readFileSync(file, 'utf8');
    if (diagnostics) logProtected(diagnostics);
    return true;
  } catch {
    return false;
  }
}

function main() {
  const [file, status, base, head, artifact, diagnostics] = process.argv.slice(2);
  const result = logDiagnostics(diagnostics)
    ? retainArtifact(validatedResult(file, status, base, head), artifact, base, head)
    : { label: 'Audit execution error', reason: 'Cannot read audit diagnostics.', exit: 2 };
  logSummary(summarize(result));
  if (result.report) logProtected(JSON.stringify(result.report, null, 2));
  if (result.exit) console.log('::error::' + result.reason);
  else if (result.label !== 'Clean') console.log('::warning::Fallow ' + result.label + '. Review the audit report.');
  process.exitCode = result.exit;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
