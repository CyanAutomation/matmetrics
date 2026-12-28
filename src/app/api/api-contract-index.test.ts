import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';

const routeSourceUrl = new URL('./[...path]/route.ts', import.meta.url);
const docsUrl = new URL('../../../docs/api-contract-index.md', import.meta.url);
const methods = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);

function propertyName(name: ts.PropertyName | undefined): string | undefined {
  if (!name) return undefined;
  if (ts.isIdentifier(name) || ts.isStringLiteral(name)) return name.text;
  return undefined;
}

function findVariable(
  source: ts.SourceFile,
  variableName: string
): ts.VariableDeclaration | undefined {
  let match: ts.VariableDeclaration | undefined;
  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === variableName
    ) {
      match = node;
      return;
    }
    if (!match) ts.forEachChild(node, visit);
  };
  visit(source);
  return match;
}

function routeOperations(path: string, handlers: ts.ObjectLiteralExpression): string[] {
  const operations: string[] = [];
  for (const handler of handlers.properties) {
    if (!ts.isPropertyAssignment(handler)) continue;
    const method = propertyName(handler.name);
    if (method && methods.has(method)) operations.push(`${method} ${path}`);
  }
  return operations;
}

function routePathTemplate(pattern: string): string {
  const path = pattern
    .replace(/^\^/, '')
    .replace(/\$$/, '')
    .replaceAll('\\/', '/');
  const patternWithoutParameters = path.replaceAll('([^/]+)', '');
  const unsupportedRegexTokens = ['(', ')', '[', ']', '{', '}', '?', '+', '*', '|', '\\', '.'];
  assert.ok(
    !unsupportedRegexTokens.some((token) => patternWithoutParameters.includes(token)),
    `Unsupported regex syntax in API route pattern: ${pattern}`
  );

  let parameterIndex = 0;
  return path.replaceAll('([^/]+)', () => {
    parameterIndex += 1;
    return parameterIndex === 1 ? '{id}' : `{id${parameterIndex}}`;
  });
}

function staticRouteOperations(source: ts.SourceFile): string[] {
  const staticRoutes = findVariable(source, 'routes')?.initializer;
  assert.ok(staticRoutes && ts.isObjectLiteralExpression(staticRoutes));
  return staticRoutes.properties.flatMap((route) => {
    assert.ok(ts.isPropertyAssignment(route));
    assert.ok(ts.isStringLiteral(route.name));
    assert.ok(ts.isObjectLiteralExpression(route.initializer));
    return routeOperations(route.name.text, route.initializer);
  });
}

function dynamicRouteOperations(source: ts.SourceFile): string[] {
  const dynamicRoutes = findVariable(source, 'dynamicRoutes')?.initializer;
  assert.ok(dynamicRoutes && ts.isArrayLiteralExpression(dynamicRoutes));
  return dynamicRoutes.elements.flatMap((route) => {
    assert.ok(ts.isObjectLiteralExpression(route));
    const patternProperty = route.properties.find(
      (property): property is ts.PropertyAssignment =>
        ts.isPropertyAssignment(property) && propertyName(property.name) === 'pattern'
    );
    const handlersProperty = route.properties.find(
      (property): property is ts.PropertyAssignment =>
        ts.isPropertyAssignment(property) && propertyName(property.name) === 'handlers'
    );
    assert.ok(patternProperty && ts.isRegularExpressionLiteral(patternProperty.initializer));
    assert.ok(handlersProperty && ts.isObjectLiteralExpression(handlersProperty.initializer));

    const literal = patternProperty.initializer.getText(source);
    const delimiter = literal.lastIndexOf('/');
    const pattern = literal.slice(1, delimiter);
    const path = routePathTemplate(pattern);
    return routeOperations(path, handlersProperty.initializer);
  });
}

function registeredOperations(source: ts.SourceFile): string[] {
  return [...staticRouteOperations(source), ...dynamicRouteOperations(source)].sort();
}

function sourceWithDynamicPattern(pattern: string): ts.SourceFile {
  const sourceText = `const routes = {}; const dynamicRoutes = [{ pattern: ${pattern}, handlers: { GET: () => undefined } }];`;
  return ts.createSourceFile(
    'synthetic-route.ts',
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS
  );
}

test('dynamic route parameters stay distinct and unsupported regex syntax fails clearly', () => {
  const multipleParameters = sourceWithDynamicPattern(
    String.raw`/^\/api\/users\/([^/]+)\/projects\/([^/]+)$/i`
  );
  assert.deepEqual(registeredOperations(multipleParameters), [
    'GET /api/users/{id}/projects/{id2}',
  ]);

  const nonCapturingGroup = sourceWithDynamicPattern(
    String.raw`/^\/api\/(?:users|groups)\/([^/]+)$/i`
  );
  assert.throws(
    () => registeredOperations(nonCapturingGroup),
    /Unsupported regex syntax in API route pattern/
  );
});

test('API contract index covers every registered app route and method', async () => {
  const [routeSourceText, docs] = await Promise.all([
    readFile(routeSourceUrl, 'utf8'),
    readFile(docsUrl, 'utf8'),
  ]);
  assert.ok(docs, 'docs/api-contract-index.md must exist');
  const appSection = docs.split('## MatMetrics same-origin app API')[1]?.split('\n## ')[0];
  assert.ok(appSection, 'The index must have a MatMetrics same-origin app API section');

  const source = ts.createSourceFile(
    routeSourceUrl.pathname,
    routeSourceText,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS
  );
  const documented = new Set<string>();
  for (const line of appSection.split('\n')) {
    const row = line.match(/^\|\s*`(GET|POST|PUT|PATCH|DELETE)`\s*\|\s*`([^`]+)`\s*\|/);
    if (row) documented.add(`${row[1]} ${row[2]}`);
  }

  assert.deepEqual(
    [...documented].sort(),
    registeredOperations(source),
    'Document the exact methods and paths registered by the shared app API dispatcher'
  );
});

test('API contract index names the special routed surfaces outside the static registry', async () => {
  const docs = await readFile(docsUrl, 'utf8');
  for (const surface of [
    '`/api/auth/*`',
    '__internal/keiko-token',
    '`/api/internal/passkey-rehearsal`',
    '`/api/go/*`',
  ]) {
    assert.ok(docs.includes(surface), `The index must describe ${surface}`);
  }
});

test('documents the Keiko exchange intent without claiming exclusive server-side access', async () => {
  const docs = await readFile(docsUrl, 'utf8');
  const section = docs.split('## Keiko exchange access boundary')[1]?.split('\n## ')[0];
  assert.ok(section, 'The index must explain the Keiko exchange access boundary');
  assert.match(section, /intended for the server-side\s+gateway/);
  assert.match(section, /does not prove that every possible caller\s+is server-side/);

  for (const statement of [
    '`{token, expiresAt, scopes}`',
    'Origin',
    'Sec-Fetch-Site',
    'does not authenticate a specific server workload',
    'local gateway harness',
  ]) {
    assert.ok(section.includes(statement), `The boundary section must state: ${statement}`);
  }
  assert.match(
    section,
    /\[MatPort PR #45\]\(https:\/\/github\.com\/CyanAutomation\/matport\/pull\/45\)/
  );
  assert.match(docs, /service-to-service\s+authentication and response-boundary review/);
  assert.match(docs, /before any production pilot/i);
});
