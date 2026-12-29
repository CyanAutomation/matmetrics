import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import { artifactReport, classifyAudit, summarize } from './fallow-ci-report.mjs';

const base = 'a'.repeat(40);
const head = 'b'.repeat(40);
function sampleByRule(deadCode, complexity) {
  if (deadCode) return { 'unused-file': 1 };
  if (complexity) return {
    'high-cognitive-complexity': 1, 'high-crap-score': 1, 'high-cyclomatic-complexity': 1,
  };
  return {};
}

function sampleComplexityFindings(complexity) {
  if (!complexity) return [];
  return [
    { rule: 'high-cyclomatic-complexity', location: { path: 'src/index.js', line: 1 }, details: { name: 'choose', introduced: false, attribution: 'worsened' } },
    { rule: 'high-cognitive-complexity', location: { path: 'src/index.js', line: 1 }, details: { name: 'choose', introduced: true, attribution: 'introduced' } },
    { rule: 'high-crap-score', location: { path: 'src/index.js', line: 1 }, details: { name: 'choose', introduced: false, attribution: 'worsened' } },
  ];
}

function sampleSummary(deadCode, deadCount, complexityCount, byRule) {
  return {
    dead_code_findings: deadCount, dead_code_has_errors: deadCode,
    complexity_findings: complexityCount, max_cyclomatic: complexityCount ? 5 : null,
    duplication_clone_groups: 0, invalid_suppression_marker_findings: 0,
    invalid_threshold_override_findings: 0, by_rule: byRule, total_findings: deadCount + complexityCount,
  };
}

function sampleAttribution(deadCount, complexity) {
  return {
    gate: 'new-only', worsened: 'warn',
    dead_code_introduced: deadCount, dead_code_inherited: 0,
    complexity_introduced: complexity ? 1 : 0, complexity_inherited: complexity ? 2 : 0,
    complexity_worsened: complexity ? 2 : 0,
    duplication_introduced: 0, duplication_inherited: 0, duplication_demoted: 0,
    invalid_suppression_marker_introduced: 0, invalid_suppression_marker_inherited: 0,
    invalid_threshold_override_introduced: 0, invalid_threshold_override_inherited: 0,
    styling_introduced: 0, styling_inherited: 0, diff_risk_introduced: 0,
  };
}

function sampleDeadCode(deadCode, deadCount) {
  const findings = deadCode ? [{ rule: 'unused-file', severity: 'error', location: { path: 'src/unused.js' }, details: { path: 'src/unused.js', introduced: true, effective_severity: 'error' } }] : [];
  return {
    schema_version: 1, total_findings: deadCount,
    summary: { total_findings: deadCount, by_rule: sampleByRule(deadCode, false) },
    findings,
  };
}

function sampleHealth(complexityCount, byRule, findings) {
  return {
    schema_version: 1,
    summary: { total_findings: complexityCount, by_rule: complexityCount ? byRule : {} },
    sections: ['complexity', 'vital-signs', 'css'], findings,
  };
}

function v4Sample(verdict = 'pass') {
  const deadCode = verdict === 'fail';
  const complexity = verdict === 'warn';
  const deadCount = Number(deadCode);
  const complexityCount = complexity ? 3 : 0;
  const byRule = sampleByRule(deadCode, complexity);
  const findings = sampleComplexityFindings(complexity);
  return {
    kind: 'audit', protocol_version: 1, schema_version: 1, version: '4.0.1', command: 'audit',
    verdict, exit_code: deadCode ? 1 : 0,
    changed_files_count: 2, base_ref: base, head_sha: head.slice(0, 7),
    summary: sampleSummary(deadCode, deadCount, complexityCount, byRule),
    attribution: sampleAttribution(deadCount, complexity),
    gate_outcomes: { 'audit-verdict': { status: verdict, enforced: true } },
    dead_code: sampleDeadCode(deadCode, deadCount),
    duplication: { schema_version: 1, summary: { total_findings: 0, by_rule: {} }, findings: [] },
    health: sampleHealth(complexityCount, byRule, findings),
    architecture: { schema_version: 1, total_findings: 0, summary: { total_findings: 0, by_rule: {} }, findings: [] },
    type_aware: { enabled: false, version: null }, workspace_diagnostics: [],
  };
}
const sample = v4Sample;

function duplicationSample() {
  const report = v4Sample('warn');
  const cloneRule = 'introduced-clone-group';
  const locations = ['src/clone-a.ts', 'src/clone-b.ts', 'src/clone-c.ts'];
  const clone = (fields = {}) => ({ rule: cloneRule, details: { introduced: true }, ...fields });
  report.summary.duplication_clone_groups = 4;
  report.summary.total_findings = 7;
  report.summary.by_rule = { ...report.summary.by_rule, [cloneRule]: 4 };
  report.attribution.duplication_introduced = 2;
  report.duplication = {
    schema_version: 1,
    summary: { total_findings: 4, by_rule: { [cloneRule]: 4 } },
    findings: [
      clone({ locations: locations.map((path, index) => ({ path, line: index + 1 })) }),
      { rule: cloneRule, location: { path: 'src/inherited.ts' }, details: { introduced: false, attribution: 'inherited' } },
      clone({ location: { path: 'src/single.ts', line: 9 } }),
      clone({ location: { path: 'src/empty.ts' }, locations: [] }),
    ],
  };
  return report;
}

test('introduced duplication identities keep bounded clone locations and ignore inherited or empty groups', () => {
  const result = classifyAudit(duplicationSample(), 0, base, head);
  assert.equal(result.exit, 0);
  const findings = artifactReport(result, base, head).findings.filter(finding => finding.kind === 'duplication');
  assert.equal(findings.length, 2);
  assert.deepEqual(findings[0].locations.map(location => location.path), ['src/clone-a.ts', 'src/clone-b.ts']);
  assert.deepEqual(findings[1].locations.map(location => location.path), ['src/single.ts']);
  assert.match(summarize(result), /Introduced duplication/);
});

test('artifact projection reports introduced dead code and leaves inherited identities out', () => {
  const report = v4Sample('fail');
  report.dead_code.findings = [
    { rule: 'unused-file', severity: 'error', location: { path: 'src/new.ts', line: 7 }, details: { introduced: true, effective_severity: 'error' } },
    { rule: 'unused-export', severity: 'warn', location: { path: 'src/inherited.ts', line: 9 }, details: { introduced: false, attribution: 'inherited' } },
  ];
  report.dead_code.total_findings = 2;
  report.dead_code.summary = { total_findings: 2, by_rule: { 'unused-file': 1, 'unused-export': 1 } };
  report.summary.dead_code_findings = 2;
  report.summary.total_findings = 2;
  report.summary.by_rule = { 'unused-file': 1, 'unused-export': 1 };
  report.attribution.dead_code_introduced = 1;
  report.attribution.dead_code_inherited = 1;
  const result = classifyAudit(report, 1, base, head);
  assert.equal(result.label, 'Introduced findings');
  const findings = artifactReport(result, base, head).findings;
  assert.deepEqual(findings.filter(finding => finding.kind === 'dead_code'), [
    { kind: 'dead_code', attribution: 'introduced', rule: 'unused-file', path: 'src/new.ts', line: 7 },
  ]);
});

test('artifact projection keeps introduced and worsened complexity and excludes inherited findings', () => {
  const report = v4Sample('warn');
  report.health.findings.push({
    rule: 'high-cognitive-complexity', location: { path: 'src/inherited.ts', line: 12 },
    details: { name: 'inherited', introduced: false, attribution: 'inherited' },
  });
  report.health.summary.total_findings = 4;
  report.health.summary.by_rule = {
    'high-cognitive-complexity': 2, 'high-cyclomatic-complexity': 1, 'high-crap-score': 1,
  };
  report.summary.complexity_findings = 4;
  report.summary.total_findings = 4;
  report.summary.by_rule = report.health.summary.by_rule;
  report.attribution.complexity_introduced = 1;
  report.attribution.complexity_inherited = 1;
  report.attribution.complexity_worsened = 2;
  const result = classifyAudit(report, 0, base, head);
  const findings = artifactReport(result, base, head).findings.filter(finding => finding.kind === 'complexity');
  assert.deepEqual(findings.map(finding => [finding.name, finding.attribution]), [
    ['choose', 'worsened'], ['choose', 'introduced'], ['choose', 'worsened'],
  ]);
});

test('artifact projection is null-safe and keeps the dead-code details location fallback', () => {
  const report = v4Sample();
  const result = classifyAudit(report, 0, base, head);
  report.dead_code.findings = [null, {
    rule: 'unused-file', location: null,
    details: { introduced: true, path: 'src/fallback.ts', line: 9 },
  }];
  report.health.findings = [null, {
    rule: 'high-crap-score', location: null, details: null,
  }, {
    rule: 'high-crap-score', location: null,
    details: { name: 'unlocated', introduced: true, attribution: 'introduced' },
  }];
  assert.doesNotThrow(() => artifactReport(result, base, head));
  const findings = artifactReport(result, base, head).findings;
  assert.deepEqual(findings.filter(finding => finding.kind === 'dead_code'), [
    { kind: 'dead_code', attribution: 'introduced', rule: 'unused-file', path: 'src/fallback.ts', line: 9 },
  ]);
  assert.deepEqual(findings.filter(finding => finding.kind === 'complexity'), [
    { kind: 'complexity', attribution: 'introduced', name: 'unlocated', path: 'unknown', line: null },
  ]);
});

test('Fallow 4.0.1 validates complete sections and preserves raw nonzero counts', () => {
  for (const [verdict, status, label, count] of [['pass', 0, 'Clean', 0], ['warn', 0, 'Warnings', 3], ['fail', 1, 'Introduced findings', 1]]) {
    const report = v4Sample(verdict);
    const result = classifyAudit(report, status, base, head);
    assert.equal(result.label, label);
    assert.equal(result.exit, 0);
    assert.match(summarize(result), new RegExp('\\| Total findings \\| ' + count));
  }
});

test('Fallow 4.0.1 malformed, partial, skipped, and degraded reports fail closed', () => {
  const invalid = [
    { ...v4Sample(), protocol_version: 2 },
    { ...v4Sample(), version: '4.0.0' },
    { ...v4Sample(), exit_code: 1 },
    { ...v4Sample(), summary: null },
    { ...v4Sample(), dead_code: null },
    { ...v4Sample(), health: { ...v4Sample().health, sections: null } },
    { ...v4Sample(), health: { ...v4Sample().health, sections: ['complexity', 'vital-signs'] } },
    { ...v4Sample(), dead_code: { ...v4Sample().dead_code, findings: null } },
    { ...v4Sample(), architecture: { ...v4Sample().architecture, findings: null } },
    { ...v4Sample(), duplication: { ...v4Sample().duplication, summary: null } },
    { ...v4Sample(), duplication: { ...v4Sample().duplication, summary: { total_findings: 1, by_rule: {} } } },
    { ...v4Sample(), health: { ...v4Sample().health, summary: { total_findings: 1, by_rule: {} } } },
    { ...v4Sample(), health: { ...v4Sample().health, findings: [{ rule: 'high-crap-score', location: { path: 'src/bad.js' }, details: null }] } },
    { ...v4Sample(), summary: { ...v4Sample().summary, total_findings: 99 } },
    { ...v4Sample(), workspace_diagnostics: null },
    { ...v4Sample(), base_snapshot_skipped: 'false' },
    { ...v4Sample(), workspace_diagnostics: [{ kind: 'source-parse-degraded' }] },
    { ...v4Sample(), workspace_diagnostics: [{ kind: 'base_snapshot_skipped', message: 'skipped' }] },
    { ...v4Sample(), base_snapshot_skipped: true },
    { ...v4Sample(), type_aware: null },
    { ...v4Sample(), gate_outcomes: { 'audit-verdict': { status: 'pass', enforced: true }, skipped: { status: 'skipped', enforced: false } } },
  ];
  for (const report of invalid) {
    assert.doesNotThrow(() => classifyAudit(report, 0, base, head));
    assert.equal(classifyAudit(report, 0, base, head).exit, 2);
  }
  for (const report of [null, undefined, 'bad-json-shape', []]) {
    assert.doesNotThrow(() => classifyAudit(report, 0, base, head));
    assert.equal(classifyAudit(report, 0, base, head).exit, 2);
  }
  for (const [actualBase, actualHead] of [['a'.repeat(39), head], ['A'.repeat(40), head], [base, 'b'.repeat(41)], [base, 'g'.repeat(40)], [null, head], [base, null]]) {
    assert.equal(classifyAudit(v4Sample(), 0, actualBase, actualHead).exit, 2);
  }
});

test('clean, warnings and introduced findings are distinct advisory outcomes', () => {
  for (const [verdict, status, label] of [['pass', 0, 'Clean'], ['warn', 0, 'Warnings'], ['fail', 1, 'Introduced findings']]) {
    const result = classifyAudit(sample(verdict), status, base, head);
    assert.equal(result.label, label);
    assert.equal(result.exit, 0);
    assert.match(summarize(result), /Dead code \| [01] \| 0/);
  }
});

test('runner errors, malformed/missing reports and mismatched verdicts fail visibly', () => {
  for (const [report, status, actualBase, actualHead] of [
    [sample('pass'), 2, base, head],
    [sample('pass'), 127, base, head],
    [undefined, 0, base, head],
    [{ verdict: 'pass' }, 0, base, head],
    [{ ...sample('pass'), schema_version: 16 }, 0, base, head],
    [sample('pass'), 1, base, head],
    [sample('fail'), 0, base, head],
    [sample('pass'), 0, 'c'.repeat(40), head],
    [sample('pass'), 0, base, 'c'.repeat(40)],
    [{ ...sample('pass'), attribution: { gate: 'all' } }, 0, base, head],
    [{ ...sample('pass'), attribution: { gate: 'new-only' } }, 0, base, head],
    [{ ...sample('pass'), attribution: undefined }, 0, base, head],
    [{ ...sample('pass'), attribution: null }, 0, base, head],
    [{ ...sample('pass'), attribution: [] }, 0, base, head],
    [{ ...sample('pass'), gate_outcomes: [] }, 0, base, head],
    [{ ...sample('pass'), gate_outcomes: null }, 0, base, head],
    [{ ...sample('pass'), gate_outcomes: { 'audit-verdict': { status: 'pass', enforced: true }, extra: null } }, 0, base, head],
    [{ ...sample('pass'), gate_outcomes: { 'audit-verdict': { status: 'pass', enforced: true }, extra: {} } }, 0, base, head],
    [{ ...sample('pass'), gate_outcomes: { 'audit-verdict': { status: 'pass', enforced: true }, extra: { status: 'mystery', enforced: true } } }, 0, base, head],
    [{ ...sample('pass'), gate_outcomes: { 'audit-verdict': { status: 'pass', enforced: true }, extra: { status: 'pass', enforced: 'false' } } }, 0, base, head],
    [{ ...sample('pass'), gate_outcomes: { 'audit-verdict': { status: 'pass', enforced: true }, parse: { status: 'fail', enforced: true } } }, 0, base, head],
    [{ ...sample('pass'), gate_outcomes: { 'audit-verdict': { status: 'pass', enforced: true }, parse: { status: 'skipped', enforced: true } } }, 0, base, head],
  ]) {
    const result = classifyAudit(report, status, actualBase, actualHead);
    assert.equal(result.exit, 2);
    assert.equal(result.label, 'Audit execution error');
  }
});

test('v4 distinguishes measured zero styling from skipped analyses', () => {
  const report = sample('pass');
  const summary = summarize(classifyAudit(report, 0, base, head));
  assert.match(summary, /Styling \| 0 \| 0/);
  assert.match(summary, /Health sections: complexity, vital-signs, css\./);
  delete report.workspace_diagnostics;
  assert.equal(classifyAudit(report, 0, base, head).label, 'Clean');
  report.workspace_diagnostics = [];
  report.workspace_diagnostics = [
    { kind: 'boundaries-not-configured', message: 'not configured' },
    { kind: 'rule-packs-not-configured', message: 'not configured' },
  ];
  const noted = summarize(classifyAudit(report, 0, base, head));
  assert.match(noted, /Not evaluated: architecture boundaries/);
  assert.match(noted, /Not evaluated: rule-pack policy/);
  assert.match(noted, /Type-aware analysis: not enabled/);
});

test('unenforced optional failures remain visible and skipped gate work fails closed', () => {
  const report = sample('pass');
  report.gate_outcomes.extra = { status: 'fail', enforced: false };
  assert.equal(classifyAudit(report, 0, base, head).label, 'Clean');
  report.gate_outcomes.skipped = { status: 'skipped', enforced: false };
  assert.equal(classifyAudit(report, 0, base, head).exit, 2);
});

test('degrading analysis diagnostics fail closed without blocking informational diagnostics', () => {
  const report = sample('pass');
  report.workspace_diagnostics = [{ kind: 'boundaries-not-configured', message: 'not configured' }];
  assert.equal(classifyAudit(report, 0, base, head).exit, 0);
  report.workspace_diagnostics.push({ kind: 'source-parse-degraded', message: 'degraded', degrades_analysis: true });
  assert.equal(classifyAudit(report, 0, base, head).exit, 2);
});

test('CLI keeps verdict on summary write failure and isolates raw JSON from workflow commands', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fallow-ci-report-'));
  const script = fileURLToPath(new URL('./fallow-ci-report.mjs', import.meta.url));
  try {
    // Real checkout, so the abbreviated SHA must uniquely resolve.
    const currentHead = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const path = join(dir, 'audit.json');
    const report = { ...sample('pass'), base_ref: currentHead, head_sha: currentHead.slice(0, 7),
      details: '##[error]untrusted diagnostic\n::error::untrusted diagnostic' };
    writeFileSync(path, JSON.stringify(report));
    // A directory cannot be appended to as a file, reliably including as root.
    const run = spawnSync(process.execPath, [script, path, '0', currentHead, currentHead], {
      encoding: 'utf8', env: { ...process.env, GITHUB_STEP_SUMMARY: dir },
    });
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /## Fallow: Clean/);
    assert.match(run.stdout, /::warning::Could not write Fallow job summary/);
    const stop = run.stdout.match(/::stop-commands::([0-9a-f-]+)\n/);
    assert.ok(stop);
    const jsonStart = stop.index + stop[0].length;
    const resume = run.stdout.indexOf('\n::' + stop[1] + '::', jsonStart);
    assert.ok(resume > jsonStart);
    assert.match(run.stdout.slice(jsonStart, resume), /untrusted diagnostic/);

    const error = spawnSync(process.execPath, [script, path, '2', currentHead, currentHead], {
      encoding: 'utf8', env: { ...process.env, GITHUB_STEP_SUMMARY: dir },
    });
    assert.equal(error.status, 2, error.stderr);
    assert.match(error.stdout, /## Fallow: Audit execution error/);
    assert.match(error.stdout, /::error::Fallow exited with status 2/);

    // A matching prefix for a fictitious commit must not be considered valid.
    report.base_ref = base;
    report.head_sha = head.slice(0, 7);
    writeFileSync(path, JSON.stringify(report));
    const unresolved = spawnSync(process.execPath, [script, path, '0', base, head], { encoding: 'utf8', env: { ...process.env, GITHUB_STEP_SUMMARY: dir } });
    assert.equal(unresolved.status, 2);
    assert.match(unresolved.stdout, /does not uniquely resolve/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});


test('CLI logs captured tool diagnostics with workflow commands disabled', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fallow-ci-diag-'));
  const script = fileURLToPath(new URL('./fallow-ci-report.mjs', import.meta.url));
  const currentHead = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const input = join(dir, 'audit.json');
  const output = join(dir, 'artifact.json');
  const diagnostics = join(dir, 'stderr.txt');
  const env = { ...process.env, GITHUB_STEP_SUMMARY: join(dir, 'test-summary.md') };
  try {
    writeFileSync(input, JSON.stringify({ ...sample('pass'), base_ref: currentHead, head_sha: currentHead.slice(0, 7) }));
    writeFileSync(diagnostics, 'some message\n::error::untrusted diagnostic\n');
    const run = spawnSync(process.execPath, [script, input, '0', currentHead, currentHead, output, diagnostics], { encoding: 'utf8', env });
    assert.equal(run.status, 0);
    const stop = run.stdout.match(/::stop-commands::([0-9a-f-]+)\n/);
    assert.ok(stop);
    const diagStart = stop.index + stop[0].length;
    const resume = run.stdout.indexOf('\n::' + stop[1] + '::', diagStart);
    assert.ok(resume > diagStart);
    assert.match(run.stdout.slice(diagStart, resume), /::error::untrusted diagnostic/);
    assert.doesNotMatch(run.stdout.slice(0, stop.index), /::error::untrusted diagnostic/);
    assert.doesNotMatch(run.stdout.slice(resume), /::error::untrusted diagnostic/);
    const missing = spawnSync(process.execPath, [script, input, '0', currentHead, currentHead, join(dir, 'missing-output.json'), join(dir, 'missing-stderr')], { encoding: 'utf8', env });
    assert.equal(missing.status, 2);
    assert.equal(existsSync(join(dir, 'missing-output.json')), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('structured artifact and examples are bounded, attributed, and command-safe', () => {
  const report = sample('warn');
  const complexityFindings = [
    { rule: 'high-cyclomatic-complexity', location: { path: 'src/a.js', line: 4 }, details: { introduced: false, attribution: 'worsened', name: 'f\n::error::bad`' }, raw: 'SECRET_FRAGMENT' },
    ...Array.from({ length: 210 }, (_, i) => ({ rule: 'high-cognitive-complexity', location: { path: 'src/b.js', line: i + 1 }, details: { introduced: true, attribution: 'introduced', name: 'newFn' + i } })),
  ];
  report.health.findings = complexityFindings;
  report.health.summary.total_findings = complexityFindings.length;
  report.health.summary.by_rule = { 'high-cognitive-complexity': 210, 'high-cyclomatic-complexity': 1 };
  report.summary.complexity_findings = complexityFindings.length;
  report.summary.total_findings = complexityFindings.length;
  report.summary.by_rule = { ...report.health.summary.by_rule };
  report.attribution.complexity_introduced = 210;
  report.attribution.complexity_inherited = 0;
  report.attribution.complexity_worsened = 1;
  report.duplication = { schema_version: 1, summary: { total_findings: 1, by_rule: { 'introduced-clone-group': 1 } }, findings: [
    { rule: 'introduced-clone-group', introduced: true, location: { path: 'src/c.js', line: 3 }, fragment: 'SECRET_FRAGMENT' },
  ] };
  report.summary.duplication_clone_groups = 1;
  report.summary.total_findings++;
  report.summary.by_rule['introduced-clone-group'] = 1;
  report.attribution.duplication_introduced = 1;
  report.dead_code = { schema_version: 1, total_findings: 1, summary: { total_findings: 1, by_rule: { 'unused-file': 1 } }, findings: [
    { rule: 'unused-file', severity: 'error', location: { path: 'src/unused.js' }, details: { introduced: true, path: 'src/unused.js' }, actions: ['SECRET_FRAGMENT'] },
  ] };
  report.summary.dead_code_findings = 1;
  report.summary.dead_code_has_errors = true;
  report.summary.total_findings++;
  report.summary.by_rule['unused-file'] = 1;
  report.attribution.dead_code_introduced = 1;
  const result = classifyAudit(report, 0, base, head);
  const artifact = artifactReport(result, base, head);
  assert.equal(artifact.head_sha, head);
  assert.equal(artifact.fallow_version, '4.0.1');
  assert.equal(artifact.verdict, 'warn');
  assert.equal(artifact.findings.length, 200);
  assert.equal(artifact.findings_truncated, true);
  assert.equal(artifact.findings[0].attribution, 'worsened');
  assert.equal(artifact.findings[0].path, 'src/a.js');
  assert.equal(artifact.total_findings, 213);
  assert.equal(artifact.type_aware, 'not enabled');
  assert.doesNotMatch(JSON.stringify(artifact), /SECRET_FRAGMENT|::error::|src\/inherited/);
  const summary = summarize(result);
  assert.equal(summary.match(/^- (?:Worsened|Introduced) complexity:/gm).length, 10);
  assert.doesNotMatch(summary, /SECRET_FRAGMENT|::error::|src\/inherited/);
});

test('real locked Fallow audits verify clean, warnings, findings and execution errors in a disposable Git fixture', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fallow-ci-real-'));
  const script = fileURLToPath(new URL('./fallow-ci-report.mjs', import.meta.url));
  const fallow = fileURLToPath(new URL('../node_modules/fallow/bin/fallow', import.meta.url));
  const expectedVersion = JSON.parse(readFileSync(new URL('../node_modules/fallow/package.json', import.meta.url), 'utf8')).version;
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const path = name => join(dir, name);
  const env = { ...process.env, GITHUB_STEP_SUMMARY: path('summary.md') };
  const existing = [
    'function choose(x) {',
    ...Array.from({ length: 3 }, (_, i) => '  if (x === ' + i + ') return ' + i + ';'),
    '  return -1;',
    '}',
    'console.log(choose(Number(process.argv[2])));',
    '',
  ].join('\n');
  const commit = (name, source) => {
    writeFileSync(path('src/index.js'), source);
    git('add', 'src');
    git('commit', '-m', name);
    return git('rev-parse', 'HEAD');
  };
  const audit = ref => spawnSync(process.execPath,
    [fallow, 'audit', '--config', '.fallowrc.v4.json', '--base', ref, '--gate', 'new-only', '--format', 'json'], { cwd: dir, encoding: 'utf8', env });
  const runReporter = (input, status, baseRef, headRef, artifact) =>
    spawnSync(process.execPath, [script, input, String(status), baseRef, headRef, artifact], { cwd: dir, encoding: 'utf8', env });
  try {
    git('init', '-q');
    git('config', 'user.email', 'test@example.test');
    git('config', 'user.name', 'Fallow fixture');
    mkdirSync(path('src'));
    mkdirSync(path('node_modules')); // no fixture dependencies
    writeFileSync(path('package.json'), JSON.stringify({ name: 'audit-fixture', private: true, type: 'module', main: 'src/index.js' }));
    writeFileSync(path('.fallowrc.v4.json'), JSON.stringify({
      minimumVersion: '4.0.1', entry: ['src/index.js'],
      health: { maxCognitive: 3, maxCyclomatic: 3, maxCrap: 30 },
      rules: {
        'unused-file': 'error', 'high-cyclomatic-complexity': 'error',
        'high-cognitive-complexity': 'warn', 'high-crap-score': 'warn',
      },
      duplication: { mode: 'exact', ignoreSymlinks: false, tests: { ignore: false }, ignore: [] },
    }));
    git('add', 'package.json', '.fallowrc.v4.json');
    const baseRef = commit('base', existing);

    const cases = [
      { label: 'clean', expected: 'pass', status: 0, source: existing.replace('console.log', 'console.info') },
      { label: 'warn', expected: 'warn', status: 0, source: existing.replace('  return -1;', '  if (x === 3) return 3;\n  return -1;') },
      { label: 'fail', expected: 'fail', status: 1, source: existing, orphan: true },
    ];
    for (const fixture of cases) {
      git('checkout', '--detach', baseRef);
      if (fixture.orphan) writeFileSync(path('src/unused.js'), 'export const unused = 1;\n');
      const headRef = commit(fixture.label, fixture.source);
      const run = audit(baseRef);
      assert.equal(run.status, fixture.status, run.stderr);
      const report = JSON.parse(run.stdout);
      assert.equal(report.verdict, fixture.expected);
      assert.equal(report.version, expectedVersion);
      assert.equal(report.protocol_version, 1);
      assert.equal(report.schema_version, 1);
      assert.equal(report.exit_code, run.status);
      assert.equal(report.summary.total_findings,
        report.summary.dead_code_findings + report.summary.complexity_findings
          + report.summary.duplication_clone_groups + report.summary.invalid_suppression_marker_findings
          + report.summary.invalid_threshold_override_findings);
      assert.equal(report.dead_code.findings.length, report.summary.dead_code_findings);
      assert.equal(report.health.findings.length, report.summary.complexity_findings);
      const input = path(fixture.label + '.json');
      const output = path(fixture.label + '-artifact.json');
      writeFileSync(input, run.stdout);
      const classified = runReporter(input, run.status, baseRef, headRef, output);
      assert.equal(classified.status, 0, classified.stderr);
      const retained = JSON.parse(readFileSync(output, 'utf8'));
      assert.equal(retained.verdict, fixture.expected);
      assert.equal(retained.base_ref, baseRef);
      assert.equal(retained.head_sha, headRef);
      if (fixture.expected === 'warn') {
        assert.ok(retained.findings.some(finding => finding.attribution === 'worsened' && finding.name === 'choose'));
        assert.equal(report.summary.total_findings, 3);
        assert.equal(report.attribution.complexity_introduced, 1, JSON.stringify(report.attribution));
        assert.equal(report.attribution.complexity_worsened, 2, JSON.stringify(report.attribution));
      }
      if (fixture.expected === 'fail') {
        assert.ok(retained.findings.some(finding => finding.kind === 'dead_code' && finding.path === 'src/unused.js'));
        assert.equal(report.summary.dead_code_findings, 1);
        assert.equal(report.attribution.dead_code_introduced, 1);
      }
      // Retention errors fail even when the underlying audit is valid.
      assert.equal(runReporter(input, run.status, baseRef, headRef, output).status, 2);
    }
    const invalid = audit('not-a-valid-ref');
    assert.equal(invalid.status, 2);
    const malformed = path('malformed.json');
    const invalidArtifact = path('invalid-artifact.json');
    writeFileSync(malformed, '{broken');
    assert.equal(runReporter(malformed, 0, baseRef, git('rev-parse', 'HEAD'), invalidArtifact).status, 2);
    assert.equal(runReporter(malformed, invalid.status, baseRef, git('rev-parse', 'HEAD'), invalidArtifact).status, 2);
    assert.equal(existsSync(invalidArtifact), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
