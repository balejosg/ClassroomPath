#!/usr/bin/env node
/**
 * Generates the allow-list used by the observability Collector transform
 * processor from the two API sources: REASONS codes, route path segments and
 * tRPC procedure names, plus the OpenPath rate-limit buckets.
 *
 * Reads the TypeScript files as text with the TypeScript compiler API; it never
 * imports project modules (a clean checkout has no compiled @openpath/shared).
 *
 * Usage:
 *   node scripts/generate-observability-filter.mjs
 *   node scripts/generate-observability-filter.mjs --check
 */
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const prettier = await import('prettier');

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(SCRIPT_DIR, '..');
const OUTPUT_PATH = resolve(PROJECT_ROOT, 'docker/observability/log-filter.generated.yaml');

export const REASON_SOURCES = [
  'api/src/lib/reasons.ts',
  'upstream/openpath/api/src/lib/reasons.ts',
];

export const ROUTE_SOURCE_DIRS = ['api/src', 'upstream/openpath/api/src'];

export const TRPC_ROUTER_SOURCES = [
  'api/src/trpc/router.ts',
  'upstream/openpath/api/src/trpc/routers/index.ts',
];

export const RATE_LIMIT_SOURCE_DIRS = ['upstream/openpath/api/src'];

export const SCHEMA_SOURCES = ['api/src/db/schema.ts', 'upstream/openpath/domain-db/src/schema.ts'];

export const GATEWAY_RATE_LIMIT_BUCKETS = ['agent_delivery', 'auth', 'global', 'onboarding'];

export const GATEWAY_RATE_LIMIT_TARGETS = ['machine', 'other', 'panel'];

export const ALLOWED_MESSAGES = [
  'HTTP request completed',
  'Service started',
  'ClassroomPath Gateway listening',
  'Proxying OpenPath API routes',
  'Database connection successful',
  'Database connection failed',
  'Database migrations completed successfully',
  'Failed to run database migrations',
  'Running database migrations',
  'Database pool closed',
  'SSE client connected',
  'SSE client disconnected',
  'tRPC request failed',
  'Unhandled gateway error',
  'Proxied request failed',
  'Rejected unreadable request',
  'Rejected oversized request body',
  'Rejected Stripe webhook',
  'Rejected cookie-authenticated request with invalid CSRF origin',
  'Failed shared secret authentication attempt',
  'DB event bridge connection lost',
  'DB event bridge listening',
  'DB event bridge listening again',
  'Failed to start DB event bridge',
  'Failed to start schedule boundary ticker',
  'Schedule boundary ticker started (leader)',
  'Failed to record machine last_seen for agent delivery',
  'Failed to record machine last_seen for whitelist delivery',
  'Failed to notify classroom machines refresh for app change',
  'Failed to notify classroom machines after a settings change',
  'Privacy retention cleanup finished',
  'Privacy retention table failed',
  'Privacy retention run failed',
  'Privacy retention canary organization failed',
];

const RE2_SPECIAL = /[\\^$.*+?()[\]{}|]/gu;
const REASON_KEY_PATTERN = /^[a-z0-9_:-]+$/u;

export function escapeRegex(value) {
  return String(value).replace(RE2_SPECIAL, '\\$&');
}

function listTypeScriptFiles(root, directory) {
  const absolute = resolve(root, directory);
  const files = [];
  if (!existsSync(absolute)) return files;
  const visit = (dir) => {
    for (const entry of readdirSync(dir)) {
      const path = join(dir, entry);
      const stat = statSync(path);
      if (stat.isDirectory()) visit(path);
      else if (stat.isFile() && path.endsWith('.ts')) files.push(path);
    }
  };
  visit(absolute);
  return files;
}

function unwrapExpression(expression) {
  let current = expression;
  while (
    current &&
    (ts.isAsExpression(current) ||
      ts.isSatisfiesExpression(current) ||
      ts.isParenthesizedExpression(current) ||
      ts.isTypeAssertionExpression(current) ||
      ts.isNonNullExpression(current))
  ) {
    current = current.expression;
  }
  return current;
}

function lineAndSnippet(sourceFile, node) {
  const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
  const text = node.getText(sourceFile).replace(/\s+/gu, ' ').trim();
  return { line: line + 1, snippet: text.length > 120 ? `${text.slice(0, 117)}...` : text };
}

/** @returns {never} */
function failUnsupported(filePath, sourceFile, node, detail) {
  const { line, snippet } = lineAndSnippet(sourceFile, node);
  throw new Error(`Unsupported ${detail} in ${filePath}:${line}: ${snippet}`);
}

export function collectReasonCodes(root = PROJECT_ROOT) {
  const codes = new Set();
  for (const relativePath of REASON_SOURCES) {
    const filePath = resolve(root, relativePath);
    const source = readFileSync(filePath, 'utf8');
    const sourceFile = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true);
    let found = false;
    const fileCodes = [];
    const visit = (node) => {
      const initializer = ts.isVariableDeclaration(node)
        ? unwrapExpression(node.initializer)
        : undefined;
      if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.name.text === 'REASONS' &&
        initializer &&
        ts.isObjectLiteralExpression(initializer)
      ) {
        found = true;
        for (const property of initializer.properties) {
          if (ts.isSpreadAssignment(property)) {
            throw new Error(
              `Unsupported spread in REASONS in ${relativePath}:${lineAndSnippet(sourceFile, property).line}: ${lineAndSnippet(sourceFile, property).snippet}`
            );
          }
          if (!ts.isPropertyAssignment(property)) {
            throw new Error(
              `Unsupported REASONS property in ${relativePath}:${lineAndSnippet(sourceFile, property).line}: ${lineAndSnippet(sourceFile, property).snippet}`
            );
          }
          let key;
          if (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) {
            key = property.name.text;
          } else {
            throw new Error(
              `Unexpected reason key in ${relativePath}:${lineAndSnippet(sourceFile, property.name).line}: ${lineAndSnippet(sourceFile, property.name).snippet}`
            );
          }
          if (!REASON_KEY_PATTERN.test(key)) {
            throw new Error(
              `Unexpected reason key in ${relativePath}:${lineAndSnippet(sourceFile, property.name).line}: ${key}`
            );
          }
          fileCodes.push(key);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
    if (!found) throw new Error(`REASONS object literal not found in ${relativePath}`);
    if (fileCodes.length === 0) {
      throw new Error(`REASONS object literal in ${relativePath} has no reason codes`);
    }
    for (const code of fileCodes) codes.add(code);
  }
  return [...codes].sort();
}

export function extractSegmentsFromLiteral(value) {
  if (!value.startsWith('/') || value.startsWith('//')) return [];
  const pathPart = value.split(/[?#]/u, 1)[0] ?? '';
  return pathPart
    .split('/')
    .filter((segment) => segment.length > 0)
    .filter((segment) => /^[A-Za-z0-9_.:*+-]+$/u.test(segment));
}

export function collectRouteSegments(root = PROJECT_ROOT) {
  const segments = new Set();
  for (const directory of ROUTE_SOURCE_DIRS) {
    for (const filePath of listTypeScriptFiles(root, directory)) {
      const source = readFileSync(filePath, 'utf8');
      const sourceFile = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true);
      const visit = (node) => {
        if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
          for (const segment of extractSegmentsFromLiteral(node.text)) segments.add(segment);
        } else if (ts.isTemplateExpression(node)) {
          for (const segment of extractSegmentsFromLiteral(node.head.text)) segments.add(segment);
        }
        ts.forEachChild(node, visit);
      };
      visit(sourceFile);
    }
  }
  return [...segments].sort();
}

export function collectRateLimitBuckets(root = PROJECT_ROOT) {
  const openpathBuckets = new Set();
  let callsFound = 0;
  for (const directory of RATE_LIMIT_SOURCE_DIRS) {
    for (const filePath of listTypeScriptFiles(root, directory)) {
      const source = readFileSync(filePath, 'utf8');
      if (!source.includes('createRateLimiter')) continue;
      const sourceFile = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true);
      const relativePath = relative(root, filePath);
      const visit = (node) => {
        if (
          ts.isCallExpression(node) &&
          ts.isIdentifier(node.expression) &&
          node.expression.text === 'createRateLimiter'
        ) {
          callsFound += 1;
          const first = node.arguments[0];
          const unwrapped = first ? unwrapExpression(first) : undefined;
          if (
            !unwrapped ||
            (!ts.isStringLiteral(unwrapped) && !ts.isNoSubstitutionTemplateLiteral(unwrapped))
          ) {
            const { line, snippet } = lineAndSnippet(sourceFile, node);
            throw new Error(
              `createRateLimiter first argument must be a string literal in ${relativePath}:${line}: ${snippet}`
            );
          }
          openpathBuckets.add(unwrapped.text);
        }
        ts.forEachChild(node, visit);
      };
      visit(sourceFile);
    }
  }
  if (callsFound === 0) {
    throw new Error('No createRateLimiter() calls found in upstream/openpath/api/src');
  }
  return [...new Set([...GATEWAY_RATE_LIMIT_BUCKETS, ...openpathBuckets])].sort();
}

export function collectTableNames(root = PROJECT_ROOT) {
  const tableNames = new Set();
  for (const relativePath of SCHEMA_SOURCES) {
    const filePath = resolve(root, relativePath);
    if (!existsSync(filePath)) {
      throw new Error(`Database schema source not found: ${relativePath}`);
    }
    const source = readFileSync(filePath, 'utf8');
    const sourceFile = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true);
    const visit = (node) => {
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === 'pgTable'
      ) {
        const first = node.arguments[0];
        const unwrapped = first ? unwrapExpression(first) : undefined;
        if (
          !unwrapped ||
          (!ts.isStringLiteral(unwrapped) && !ts.isNoSubstitutionTemplateLiteral(unwrapped))
        ) {
          const { line, snippet } = lineAndSnippet(sourceFile, node);
          throw new Error(
            `pgTable first argument must be a string literal in ${relativePath}:${line}: ${snippet}`
          );
        }
        if (unwrapped.text.length === 0) {
          const { line, snippet } = lineAndSnippet(sourceFile, node);
          throw new Error(
            `pgTable first argument must not be empty in ${relativePath}:${line}: ${snippet}`
          );
        }
        tableNames.add(unwrapped.text);
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
  }
  if (tableNames.size === 0) {
    throw new Error(`No pgTable() table names found in ${SCHEMA_SOURCES.join(', ')}`);
  }
  return [...tableNames].sort();
}

// --- tRPC router catalogue -------------------------------------------------

function resolveRelativeModule(root, importerPath, specifier) {
  if (!specifier.startsWith('.')) return null;
  const base = resolve(dirname(importerPath), specifier);
  const candidates = [];
  if (specifier.endsWith('.js')) {
    const withoutExtension = base.slice(0, -3);
    candidates.push(
      `${withoutExtension}.ts`,
      `${withoutExtension}.tsx`,
      join(withoutExtension, 'index.ts')
    );
  } else if (specifier.endsWith('.mjs') || specifier.endsWith('.cjs')) {
    const withoutExtension = base.slice(0, -4);
    candidates.push(
      `${withoutExtension}.mts`,
      `${withoutExtension}.ts`,
      join(withoutExtension, 'index.ts')
    );
  } else {
    candidates.push(base, `${base}.ts`, `${base}.tsx`, join(base, 'index.ts'));
  }
  for (const candidate of candidates) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  throw new Error(`Cannot resolve import "${specifier}" from ${relative(root, importerPath)}`);
}

export function collectTrpcProcedureNames(root = PROJECT_ROOT) {
  const modules = new Map();

  function hasExportModifier(node) {
    return Boolean(
      node.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)
    );
  }

  function loadModule(absolutePath) {
    if (modules.has(absolutePath)) return modules.get(absolutePath);
    const source = readFileSync(absolutePath, 'utf8');
    const sourceFile = ts.createSourceFile(absolutePath, source, ts.ScriptTarget.Latest, true);
    /** @type {{ absolutePath: string, relativePath: string, sourceFile: any, declarations: Map<string, any>, imports: Map<string, any>, exports: Map<string, any>, starExports: string[] }} */
    const info = {
      absolutePath,
      relativePath: relative(root, absolutePath),
      sourceFile,
      declarations: new Map(),
      imports: new Map(),
      exports: new Map(),
      starExports: [],
    };
    modules.set(absolutePath, info);

    for (const statement of sourceFile.statements) {
      if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
        const specifier = statement.moduleSpecifier.text;
        const clause = statement.importClause;
        if (!clause || clause.isTypeOnly) continue;
        if (clause.name) {
          info.imports.set(clause.name.text, {
            kind: 'named',
            specifier,
            imported: 'default',
          });
        }
        if (clause.namedBindings) {
          if (ts.isNamespaceImport(clause.namedBindings)) {
            info.imports.set(clause.namedBindings.name.text, {
              kind: 'namespace',
              specifier,
            });
          } else {
            for (const element of clause.namedBindings.elements) {
              if (element.isTypeOnly) continue;
              const imported = element.propertyName?.text ?? element.name.text;
              info.imports.set(element.name.text, {
                kind: 'named',
                specifier,
                imported,
              });
            }
          }
        }
        continue;
      }
      if (ts.isVariableStatement(statement)) {
        const exported = hasExportModifier(statement);
        for (const declaration of statement.declarationList.declarations) {
          if (!ts.isIdentifier(declaration.name)) continue;
          const name = declaration.name.text;
          info.declarations.set(name, {
            kind: 'expr',
            expression: declaration.initializer,
            module: info,
            declaration,
          });
          if (exported) info.exports.set(name, { kind: 'local', localName: name });
        }
        continue;
      }
      if (ts.isExportAssignment(statement) && !statement.isExportEquals) {
        info.exports.set('default', {
          kind: 'expr',
          expression: statement.expression,
          module: info,
        });
        continue;
      }
      if (ts.isExportDeclaration(statement)) {
        let moduleSpecifier = null;
        if (statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier)) {
          moduleSpecifier = statement.moduleSpecifier.text;
        }
        if (statement.exportClause && ts.isNamedExports(statement.exportClause)) {
          for (const element of statement.exportClause.elements) {
            if (element.isTypeOnly) continue;
            const exportedName = element.name.text;
            const localName = element.propertyName?.text ?? element.name.text;
            if (statement.moduleSpecifier) {
              if (!moduleSpecifier || !moduleSpecifier.startsWith('.')) {
                failUnsupported(
                  info.relativePath,
                  sourceFile,
                  statement,
                  'tRPC re-export from a non-relative module'
                );
              }
              info.exports.set(exportedName, {
                kind: 'reexport',
                specifier: moduleSpecifier,
                imported: localName,
              });
            } else {
              info.exports.set(exportedName, { kind: 'local', localName });
            }
          }
        } else if (!statement.exportClause) {
          if (!moduleSpecifier || !moduleSpecifier.startsWith('.')) {
            failUnsupported(
              info.relativePath,
              sourceFile,
              statement,
              'tRPC star re-export from a non-relative module'
            );
          }
          info.starExports.push(moduleSpecifier);
        } else {
          failUnsupported(info.relativePath, sourceFile, statement, 'tRPC namespace re-export');
        }
      }
    }
    return info;
  }

  function getExportBinding(info, name, seen = new Set()) {
    const key = `${info.absolutePath}:${name}`;
    if (seen.has(key)) return null;
    seen.add(key);
    const entry = info.exports.get(name);
    if (entry) {
      if (entry.kind === 'local') {
        const declaration = info.declarations.get(entry.localName);
        if (declaration?.expression) {
          return { module: info, expression: declaration.expression };
        }
        return null;
      }
      if (entry.kind === 'expr') {
        return { module: entry.module, expression: entry.expression };
      }
      if (entry.kind === 'reexport') {
        const targetPath = resolveRelativeModule(root, info.absolutePath, entry.specifier);
        const target = loadModule(targetPath);
        const binding = getExportBinding(target, entry.imported, seen);
        if (!binding) {
          throw new Error(
            `Cannot resolve re-exported tRPC binding "${entry.imported}" from ${info.relativePath}`
          );
        }
        return binding;
      }
    }
    for (const starSpecifier of info.starExports) {
      const starPath = resolveRelativeModule(root, info.absolutePath, starSpecifier);
      const target = loadModule(starPath);
      if (target.exports.has(name)) {
        const binding = getExportBinding(target, name, seen);
        if (binding) return binding;
      }
    }
    return null;
  }

  function resolveDefinition(moduleInfo, rawExpression, stack) {
    let currentModule = moduleInfo;
    let current = unwrapExpression(rawExpression);
    const seenBindings = new Set();
    while (current && ts.isIdentifier(current)) {
      const name = current.text;
      const key = `${currentModule.absolutePath}:${name}`;
      if (seenBindings.has(key)) {
        throw new Error(`Circular tRPC reference to ${name} in ${currentModule.relativePath}`);
      }
      seenBindings.add(key);
      if (currentModule.declarations.has(name)) {
        const declaration = currentModule.declarations.get(name);
        if (!declaration.expression) break;
        current = unwrapExpression(declaration.expression);
        continue;
      }
      if (currentModule.imports.has(name)) {
        const imported = currentModule.imports.get(name);
        if (!imported.specifier.startsWith('.') || imported.kind === 'namespace') break;
        const targetPath = resolveRelativeModule(
          root,
          currentModule.absolutePath,
          imported.specifier
        );
        const target = loadModule(targetPath);
        const binding = getExportBinding(target, imported.imported);
        if (!binding) {
          throw new Error(
            `Cannot resolve imported tRPC value "${name}" in ${currentModule.relativePath}`
          );
        }
        currentModule = binding.module;
        current = unwrapExpression(binding.expression);
        continue;
      }
      break;
      void stack;
    }
    return { module: currentModule, expression: current };
  }

  function calleeName(expression) {
    const callee = unwrapExpression(expression);
    if (ts.isIdentifier(callee)) return callee.text;
    if (ts.isPropertyAccessExpression(callee)) return callee.name.text;
    return null;
  }

  function propertyKey(moduleInfo, nameNode) {
    if (
      ts.isIdentifier(nameNode) ||
      ts.isStringLiteral(nameNode) ||
      ts.isNumericLiteral(nameNode)
    ) {
      return nameNode.text;
    }
    failUnsupported(
      moduleInfo.relativePath,
      moduleInfo.sourceFile,
      nameNode,
      'tRPC computed or unsupported property name'
    );
  }

  function evaluateProcedureMap(moduleInfo, rawExpression, stack) {
    const resolved = resolveDefinition(moduleInfo, rawExpression, stack);
    const expression = resolved.expression;
    const owner = resolved.module;
    if (!expression || !ts.isObjectLiteralExpression(expression)) return null;
    const names = [];
    for (const property of expression.properties) {
      if (ts.isSpreadAssignment(property)) {
        const nested = evaluateProcedureMap(owner, property.expression, stack);
        if (!nested) {
          failUnsupported(
            owner.relativePath,
            owner.sourceFile,
            property,
            'tRPC procedure-map spread'
          );
        }
        names.push(...nested);
      } else if (ts.isPropertyAssignment(property)) {
        const key = propertyKey(owner, property.name);
        const valueResolved = resolveDefinition(owner, property.initializer, stack);
        if (!isProcedureExpression(valueResolved.module, valueResolved.expression, stack)) {
          failUnsupported(
            owner.relativePath,
            owner.sourceFile,
            property,
            `tRPC procedure map entry "${key}"`
          );
        }
        names.push(key);
      } else if (ts.isShorthandPropertyAssignment(property)) {
        const key = property.name.text;
        const valueResolved = resolveDefinition(owner, property.name, stack);
        if (!isProcedureExpression(valueResolved.module, valueResolved.expression, stack)) {
          failUnsupported(
            owner.relativePath,
            owner.sourceFile,
            property,
            `tRPC procedure map entry "${key}"`
          );
        }
        names.push(key);
      } else {
        failUnsupported(
          owner.relativePath,
          owner.sourceFile,
          property,
          'tRPC procedure map property'
        );
      }
    }
    return names;
  }

  function isProcedureExpression(moduleInfo, rawExpression, stack) {
    const resolved = resolveDefinition(moduleInfo, rawExpression, stack);
    const expression = resolved.expression;
    if (!expression || !ts.isCallExpression(expression)) return false;
    const callee = unwrapExpression(expression.expression);
    if (!ts.isPropertyAccessExpression(callee)) return false;
    return ['query', 'mutation', 'subscription'].includes(callee.name.text);
  }

  function routerLikeNames(moduleInfo, rawExpression, stack) {
    const resolved = resolveDefinition(moduleInfo, rawExpression, stack);
    const expression = resolved.expression;
    const owner = resolved.module;
    if (!expression) return null;
    if (!ts.isCallExpression(expression)) return null;
    const name = calleeName(expression.expression);
    if (name === 'router') {
      if (expression.arguments.length !== 1) {
        failUnsupported(
          owner.relativePath,
          owner.sourceFile,
          expression,
          'tRPC router() call without exactly one object argument'
        );
      }
      return evaluateRouterObject(owner, expression.arguments[0], stack);
    }
    if (name === 'mergeRouters') {
      if (expression.arguments.length === 0) {
        failUnsupported(
          owner.relativePath,
          owner.sourceFile,
          expression,
          'tRPC mergeRouters() call without arguments'
        );
      }
      const names = [];
      for (const argument of expression.arguments) {
        const nested = routerLikeNames(owner, argument, stack);
        if (!nested) {
          failUnsupported(
            owner.relativePath,
            owner.sourceFile,
            argument,
            'tRPC mergeRouters() argument'
          );
        }
        names.push(...nested);
      }
      return names;
    }
    return null;
  }

  function evaluateRouterObject(moduleInfo, rawNode, stack) {
    const resolved = resolveDefinition(moduleInfo, rawNode, stack);
    const node = resolved.expression;
    const owner = resolved.module;
    if (!node || !ts.isObjectLiteralExpression(node)) {
      failUnsupported(
        owner.relativePath,
        owner.sourceFile,
        node ?? rawNode,
        'tRPC router() argument (expected an object literal)'
      );
    }
    const names = [];
    for (const property of node.properties) {
      if (ts.isSpreadAssignment(property)) {
        const procedureNames = evaluateProcedureMap(owner, property.expression, stack);
        if (procedureNames) {
          names.push(...procedureNames);
          continue;
        }
        const routerNames = routerLikeNames(owner, property.expression, stack);
        if (routerNames) {
          names.push(...routerNames);
          continue;
        }
        failUnsupported(owner.relativePath, owner.sourceFile, property, 'tRPC router spread');
      } else if (ts.isPropertyAssignment(property)) {
        const key = propertyKey(owner, property.name);
        const nestedRouter = routerLikeNames(owner, property.initializer, stack);
        if (nestedRouter) {
          for (const nested of nestedRouter) names.push(`${key}.${nested}`);
          continue;
        }
        const valueResolved = resolveDefinition(owner, property.initializer, stack);
        if (isProcedureExpression(valueResolved.module, valueResolved.expression, stack)) {
          names.push(key);
          continue;
        }
        failUnsupported(
          owner.relativePath,
          owner.sourceFile,
          property,
          `tRPC router entry "${key}"`
        );
      } else if (ts.isShorthandPropertyAssignment(property)) {
        const key = property.name.text;
        const valueResolved = resolveDefinition(owner, property.name, stack);
        const nestedRouter = routerLikeNames(valueResolved.module, valueResolved.expression, stack);
        if (nestedRouter) {
          for (const nested of nestedRouter) names.push(`${key}.${nested}`);
        } else if (isProcedureExpression(valueResolved.module, valueResolved.expression, stack)) {
          names.push(key);
        } else {
          failUnsupported(
            owner.relativePath,
            owner.sourceFile,
            property,
            `tRPC router entry "${key}"`
          );
        }
      } else {
        failUnsupported(owner.relativePath, owner.sourceFile, property, 'tRPC router property');
      }
    }
    return names;
  }

  function findAppRouter(moduleInfo) {
    const info = loadModule(moduleInfo);
    const binding = getExportBinding(info, 'appRouter');
    if (!binding) {
      throw new Error(`appRouter export not found in ${relative(root, moduleInfo)}`);
    }
    const names = routerLikeNames(binding.module, binding.expression, []);
    if (!names) {
      failUnsupported(
        binding.module.relativePath,
        binding.module.sourceFile,
        binding.expression,
        'appRouter expression'
      );
    }
    return names;
  }

  const allNames = new Set();
  for (const relativePath of TRPC_ROUTER_SOURCES) {
    const absolutePath = resolve(root, relativePath);
    if (!existsSync(absolutePath)) {
      throw new Error(`tRPC router source not found: ${relativePath}`);
    }
    for (const name of findAppRouter(absolutePath)) allNames.add(name);
  }
  if (allNames.size === 0) {
    throw new Error('No tRPC procedures found in the router sources');
  }
  return [...allNames].sort();
}

function yamlStringScalar(value) {
  return JSON.stringify(value);
}

function buildStatements({ reasons, segments, procedures, buckets }) {
  const messagesPattern = `^(?:${ALLOWED_MESSAGES.map(escapeRegex).join('|')})$`;
  const reasonsPattern = `^(?:${reasons.map(escapeRegex).join('|')})(?:,(?:${reasons.map(escapeRegex).join('|')}))*$`;
  const routePattern = `^(?:/|/(?:${segments.map(escapeRegex).join('|')})(?:/(?:${segments.map(escapeRegex).join('|')}))*/?)$`;
  const proceduresAlternatives = ['unknown', ...procedures.map(escapeRegex)].join('|');
  const proceduresPattern = `^(?:${proceduresAlternatives})(?:,(?:${proceduresAlternatives}))*$`;
  const bucketsPattern = `^(?:${buckets.map(escapeRegex).join('|')})$`;
  const targetsPattern = `^(?:${GATEWAY_RATE_LIMIT_TARGETS.map(escapeRegex).join('|')})$`;
  const messagesArg = JSON.stringify(messagesPattern);
  const reasonsArg = JSON.stringify(reasonsPattern);
  const routeArg = JSON.stringify(routePattern);
  const proceduresArg = JSON.stringify(proceduresPattern);
  const bucketsArg = JSON.stringify(bucketsPattern);
  const targetsArg = JSON.stringify(targetsPattern);

  const timestampFormats = [
    [
      String.raw`^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]+Z$`,
      '%Y-%m-%dT%H:%M:%S.%LZ',
    ],
    [
      String.raw`^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]+[+-][0-9]{2}:[0-9]{2}$`,
      '%Y-%m-%dT%H:%M:%S.%L%z',
    ],
    [String.raw`^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$`, '%Y-%m-%dT%H:%M:%SZ'],
    [
      String.raw`^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[+-][0-9]{2}:[0-9]{2}$`,
      '%Y-%m-%dT%H:%M:%S%z',
    ],
  ];

  const statements = [
    'set(cache, ParseJSON(body))',
    'set(body, "unlisted message")',
    'set(attributes, {})',
    'set(severity_text, "")',
    'set(time_unix_nano, observed_time_unix_nano)',
  ];

  for (const [pattern, layout] of timestampFormats) {
    const timed = `UnixNano(Time(cache["timestamp"], "${layout}"))`;
    const condition =
      `IsString(cache["timestamp"]) and ` +
      `IsMatch(cache["timestamp"], ${JSON.stringify(pattern)}) and ` +
      `${timed} >= UnixNano(Now()) - 518400000000000 and ` +
      `${timed} <= UnixNano(Now()) + 300000000000`;
    statements.push(`set(time_unix_nano, ${timed}) where ${condition}`);
  }

  statements.push(
    'set(severity_text, "error") where IsString(cache["level"]) and cache["level"] == "error"',
    'set(severity_number, SEVERITY_NUMBER_ERROR) where IsString(cache["level"]) and cache["level"] == "error"',
    'set(severity_text, "warn") where IsString(cache["level"]) and cache["level"] == "warn"',
    'set(severity_number, SEVERITY_NUMBER_WARN) where IsString(cache["level"]) and cache["level"] == "warn"',
    'set(severity_text, "info") where IsString(cache["level"]) and cache["level"] == "info"',
    'set(severity_number, SEVERITY_NUMBER_INFO) where IsString(cache["level"]) and cache["level"] == "info"',
    'set(severity_text, "debug") where IsString(cache["level"]) and cache["level"] == "debug"',
    'set(severity_number, SEVERITY_NUMBER_DEBUG) where IsString(cache["level"]) and cache["level"] == "debug"',
    `set(attributes["service.version"], cache["service.version"]) where IsString(cache["service.version"]) and IsMatch(cache["service.version"], "^[0-9a-fA-F]{40}$|^unknown$")`,
    `set(attributes["requestId"], cache["requestId"]) where IsString(cache["requestId"]) and IsMatch(cache["requestId"], "^(?:[A-Za-z0-9_-]{21}|[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$")`,
    `set(attributes["http.request.method"], cache["http.request.method"]) where IsString(cache["http.request.method"]) and IsMatch(cache["http.request.method"], "^(?:GET|POST|PUT|PATCH|DELETE|OPTIONS|HEAD)$")`,
    `set(attributes["http.route"], cache["http.route"]) where IsString(cache["http.route"]) and Len(cache["http.route"]) <= 256 and (cache["http.route"] == "static" or cache["http.route"] == "unmatched" or IsMatch(cache["http.route"], ${routeArg}))`,
    `set(attributes["http.route"], "unlisted") where IsString(cache["http.route"]) and cache["http.route"] != "static" and cache["http.route"] != "unmatched" and (Len(cache["http.route"]) > 256 or IsMatch(cache["http.route"], ${routeArg}) == false)`,
    `set(attributes["http.response.status_code"], Int(cache["http.response.status_code"])) where IsDouble(cache["http.response.status_code"]) and cache["http.response.status_code"] >= 100 and cache["http.response.status_code"] <= 599 and cache["http.response.status_code"] == Int(cache["http.response.status_code"])`,
    `set(attributes["durationMs"], cache["durationMs"]) where IsDouble(cache["durationMs"]) and cache["durationMs"] >= 0`,
    `set(attributes["openpath.rate_limit.limit"], cache["openpath.rate_limit.limit"]) where IsDouble(cache["openpath.rate_limit.limit"]) and cache["openpath.rate_limit.limit"] >= 0`,
    `set(attributes["code.line.number"], cache["code.line.number"]) where IsDouble(cache["code.line.number"]) and cache["code.line.number"] >= 0`,
    `set(attributes["aborted"], cache["aborted"]) where IsBool(cache["aborted"])`,
    `set(attributes["slow"], cache["slow"]) where IsBool(cache["slow"])`,
    `set(attributes["trpc.procedures"], cache["trpc.procedures"]) where IsString(cache["trpc.procedures"]) and Len(cache["trpc.procedures"]) <= 512 and IsMatch(cache["trpc.procedures"], ${proceduresArg})`,
    `set(attributes["trpc.procedures"], "unlisted") where IsString(cache["trpc.procedures"]) and (Len(cache["trpc.procedures"]) > 512 or IsMatch(cache["trpc.procedures"], ${proceduresArg}) == false)`,
    `set(attributes["trpc.result_codes"], cache["trpc.result_codes"]) where IsString(cache["trpc.result_codes"]) and Len(cache["trpc.result_codes"]) <= 512 and IsMatch(cache["trpc.result_codes"], "^[A-Z_]+(?:,[A-Z_]+)*$")`,
    `set(attributes["openpath.result.reason"], cache["openpath.result.reason"]) where IsString(cache["openpath.result.reason"]) and Len(cache["openpath.result.reason"]) <= 512 and IsMatch(cache["openpath.result.reason"], ${reasonsArg})`,
    `set(attributes["openpath.result.reason"], "unlisted") where IsString(cache["openpath.result.reason"]) and (Len(cache["openpath.result.reason"]) > 512 or IsMatch(cache["openpath.result.reason"], ${reasonsArg}) == false)`,
    `set(attributes["openpath.machine.id"], cache["openpath.machine.id"]) where IsString(cache["openpath.machine.id"]) and IsMatch(cache["openpath.machine.id"], "^machine_[0-9a-f]{8}$")`,
    `set(attributes["openpath.classroom.id"], cache["openpath.classroom.id"]) where IsString(cache["openpath.classroom.id"]) and IsMatch(cache["openpath.classroom.id"], "^(?:room_[0-9a-f]{8}|[A-Za-z0-9_-]{21})$")`,
    `set(attributes["openpath.group.id"], cache["openpath.group.id"]) where IsString(cache["openpath.group.id"]) and IsMatch(cache["openpath.group.id"], "^(?:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}|[A-Za-z0-9_-]{21}|__unrestricted__)$")`,
    `set(attributes["openpath.request.id"], cache["openpath.request.id"]) where IsString(cache["openpath.request.id"]) and IsMatch(cache["openpath.request.id"], "^(?:req_[A-Za-z0-9_-]{8}|appreq_[0-9a-f]{32})$")`,
    `set(attributes["user.role"], cache["user.role"]) where IsString(cache["user.role"]) and IsMatch(cache["user.role"], "^(?:admin|teacher)$")`,
    `set(attributes["user.id"], cache["user.id"]) where IsString(cache["user.id"]) and IsMatch(cache["user.id"], "^user_(?:[0-9a-f]{8}|[0-9a-f]{24})$") and IsString(cache["user.role"]) and (cache["user.role"] == "admin" or cache["user.role"] == "teacher")`,
    `set(attributes["openpath.sse.close_reason"], cache["openpath.sse.close_reason"]) where IsString(cache["openpath.sse.close_reason"]) and IsMatch(cache["openpath.sse.close_reason"], "^(?:client_closed|server_closed)$")`,
    `set(attributes["openpath.rate_limit.bucket"], cache["openpath.rate_limit.bucket"]) where IsString(cache["openpath.rate_limit.bucket"]) and IsMatch(cache["openpath.rate_limit.bucket"], ${bucketsArg})`,
    `set(attributes["openpath.rate_limit.bucket"], "unlisted") where IsString(cache["openpath.rate_limit.bucket"]) and IsMatch(cache["openpath.rate_limit.bucket"], ${bucketsArg}) == false`,
    `set(attributes["openpath.rate_limit.target"], cache["openpath.rate_limit.target"]) where IsString(cache["openpath.rate_limit.target"]) and IsMatch(cache["openpath.rate_limit.target"], ${targetsArg})`,
    `set(attributes["openpath.rate_limit.target"], "unlisted") where IsString(cache["openpath.rate_limit.target"]) and IsMatch(cache["openpath.rate_limit.target"], ${targetsArg}) == false`,
    `set(attributes["openpath.rate_limit.key_type"], cache["openpath.rate_limit.key_type"]) where IsString(cache["openpath.rate_limit.key_type"]) and IsMatch(cache["openpath.rate_limit.key_type"], "^(?:ip|machine_token)$")`,
    `set(attributes["error.type"], cache["error.type"]) where IsString(cache["error.type"]) and IsMatch(cache["error.type"], "^(?:[A-Za-z_$][A-Za-z0-9_$]{0,59}|[0-9][0-9A-Z]{4})$")`,
    `set(attributes["db.response.status_code"], cache["db.response.status_code"]) where IsString(cache["db.response.status_code"]) and IsMatch(cache["db.response.status_code"], "^[0-9A-Z]{5}$")`,
    `set(attributes["code.file.path"], cache["code.file.path"]) where IsString(cache["code.file.path"]) and Len(cache["code.file.path"]) <= 256 and IsMatch(cache["code.file.path"], "^(?:api|contracts|presenters|dist|src|shared|domain-db|testkit|trpc-contract)/[A-Za-z0-9_./-]*\\\\.(?:ts|tsx|js|jsx|mjs|cjs)$") and IsMatch(cache["code.file.path"], "(?:^|/)\\\\.\\\\.(?:/|$)") == false`,
    `set(attributes["code.function.name"], cache["code.function.name"]) where IsString(cache["code.function.name"]) and Len(cache["code.function.name"]) <= 80 and IsMatch(cache["code.function.name"], "^(?:<anonymous>|[A-Za-z_$][A-Za-z0-9_$]*(?:\\\\.[A-Za-z_$][A-Za-z0-9_$]*|\\\\.<anonymous>)*)$")`,
    `set(attributes["process.runtime.version"], cache["process.runtime.version"]) where IsString(cache["process.runtime.version"]) and IsMatch(cache["process.runtime.version"], "^v[0-9]+\\\\.[0-9]+\\\\.[0-9]+$")`,
    `set(body, cache["message"]) where IsString(cache["message"]) and IsMatch(cache["message"], ${messagesArg})`
  );

  return statements;
}

export function buildFilterConditions() {
  const allowedOrUnlistedPattern = `^(?:${ALLOWED_MESSAGES.map(escapeRegex).join('|')}|unlisted message)$`;
  return [
    'IsString(body) == false',
    `IsMatch(body, ${JSON.stringify(allowedOrUnlistedPattern)}) == false`,
    'IsMatch(severity_text, "^(?:error|warn|info|debug)$") == false',
  ];
}

export function buildSessionStatements({ tables }) {
  const allowedTablesPattern = `^(?:${tables.map(escapeRegex).join('|')})$`;
  const quoted = (value) => JSON.stringify(value);
  return [
    'set(cache, attributes)',
    'set(attributes, {})',
    'set(body, "Database session sample")',
    'set(attributes["postgresql.pid"], Int(cache["postgresql.pid"])) where Int(cache["postgresql.pid"]) != nil',
    `set(attributes["postgresql.state"], cache["postgresql.state"]) where IsString(cache["postgresql.state"]) and IsMatch(cache["postgresql.state"], ${quoted(String.raw`^(?:active|idle|idle in transaction|idle in transaction \(aborted\)|fastpath function call|disabled)$`)})`,
    `set(attributes["postgresql.backend.type"], cache["postgresql.backend.type"]) where IsString(cache["postgresql.backend.type"]) and IsMatch(cache["postgresql.backend.type"], ${quoted(String.raw`^(?:client backend|autovacuum worker|parallel worker|walsender)$`)})`,
    `set(attributes["postgresql.wait_event_type"], cache["postgresql.wait_event_type"]) where IsString(cache["postgresql.wait_event_type"]) and IsMatch(cache["postgresql.wait_event_type"], ${quoted(String.raw`^(?:Activity|BufferPin|Client|Extension|IO|IPC|Lock|LWLock|Timeout)$`)})`,
    `set(attributes["postgresql.wait_event"], cache["postgresql.wait_event"]) where attributes["postgresql.wait_event_type"] != nil and attributes["postgresql.wait_event_type"] != "Extension" and IsString(cache["postgresql.wait_event"]) and IsMatch(cache["postgresql.wait_event"], ${quoted(String.raw`^[A-Za-z]{1,40}$`)})`,
    'set(attributes["postgresql.total_exec_time"], cache["postgresql.total_exec_time"]) where IsDouble(cache["postgresql.total_exec_time"]) and cache["postgresql.total_exec_time"] >= 0.0',
    `set(attributes["postgresql.blocking.pids"], cache["postgresql.blocking.pids"]) where IsString(cache["postgresql.blocking.pids"]) and IsMatch(cache["postgresql.blocking.pids"], ${quoted(String.raw`^\{[0-9]{1,10}(?:,[0-9]{1,10}){0,19}\}$`)})`,
    'set(attributes["postgresql.blocking.wait_duration"], cache["postgresql.blocking.wait_duration"]) where attributes["postgresql.blocking.pids"] != nil and IsInt(cache["postgresql.blocking.wait_duration"])',
    `set(attributes["postgresql.blocking.lock.mode"], cache["postgresql.blocking.lock.mode"]) where IsString(cache["postgresql.blocking.lock.mode"]) and IsMatch(cache["postgresql.blocking.lock.mode"], ${quoted(String.raw`^[A-Za-z]{1,30}Lock$`)})`,
    `set(attributes["postgresql.blocking.lock.type"], cache["postgresql.blocking.lock.type"]) where IsString(cache["postgresql.blocking.lock.type"]) and IsMatch(cache["postgresql.blocking.lock.type"], ${quoted(String.raw`^(?:relation|extend|frozenid|page|tuple|transactionid|virtualxid|spectoken|object|userlock|advisory|applytransaction)$`)})`,
    `set(attributes["postgresql.blocking.transaction.start_time"], cache["postgresql.blocking.transaction.start_time"]) where IsString(cache["postgresql.blocking.transaction.start_time"]) and IsMatch(cache["postgresql.blocking.transaction.start_time"], ${quoted(String.raw`^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$`)})`,
    'set(attributes["postgresql.blocking.lock.relation"], "unlisted") where IsString(cache["postgresql.blocking.lock.relation"]) and cache["postgresql.blocking.lock.relation"] != ""',
    `set(attributes["postgresql.blocking.lock.relation"], cache["postgresql.blocking.lock.relation"]) where IsString(cache["postgresql.blocking.lock.relation"]) and IsMatch(cache["postgresql.blocking.lock.relation"], ${quoted(allowedTablesPattern)})`,
    // The statement table is only kept when it is one of the generated schema tables; SQL text never leaves the Collector.
    `merge_maps(cache, ExtractPatterns(cache["db.query.text"], ${quoted(String.raw`(?i)^\s*(?:update|insert\s+into|delete\s+from)\s+(?:only\s+)?"?(?P<q_table>[a-z_]{1,63})"?`)}), "upsert") where IsString(cache["db.query.text"])`,
    `merge_maps(cache, ExtractPatterns(cache["db.query.text"], ${quoted(String.raw`(?i)^\s*(?P<q_op>select|insert|update|delete|begin|commit|rollback|lock|alter|create|drop|truncate|vacuum|analyze|with|copy|refresh|reindex)\b`)}), "upsert") where IsString(cache["db.query.text"])`,
    'set(attributes["db.collection.name"], "unlisted") where IsString(cache["q_table"])',
    `set(attributes["db.collection.name"], cache["q_table"]) where IsString(cache["q_table"]) and IsMatch(cache["q_table"], ${quoted(allowedTablesPattern)})`,
    'set(attributes["db.operation.name"], ToUpperCase(cache["q_op"])) where IsString(cache["q_op"])',
  ];
}

export function buildSessionFilterConditions() {
  return [
    'attributes["postgresql.state"] == nil or attributes["postgresql.backend.type"] == nil',
    'attributes["postgresql.state"] == "idle" or attributes["postgresql.state"] == "disabled"',
    'attributes["postgresql.state"] == "active" and attributes["postgresql.blocking.pids"] == nil and (attributes["postgresql.total_exec_time"] == nil or attributes["postgresql.total_exec_time"] < 1000.0)',
  ];
}

function assertAllowedMessagesExist(root) {
  let sourceText = '';
  for (const directory of ROUTE_SOURCE_DIRS) {
    for (const filePath of listTypeScriptFiles(root, directory)) {
      sourceText += `${readFileSync(filePath, 'utf8')}\n`;
    }
  }
  const missing = ALLOWED_MESSAGES.filter((message) => !sourceText.includes(message));
  if (missing.length > 0) {
    throw new Error(
      `Allowed message${missing.length === 1 ? '' : 's'} not found in API source: ${missing.join(', ')}`
    );
  }
}

export async function renderGeneratedFilter(root = PROJECT_ROOT) {
  const reasons = collectReasonCodes(root);
  const segments = collectRouteSegments(root);
  const procedures = collectTrpcProcedureNames(root);
  const buckets = collectRateLimitBuckets(root);
  const tables = collectTableNames(root);
  assertAllowedMessagesExist(root);
  const statements = buildStatements({ reasons, segments, procedures, buckets });
  const filterConditions = buildFilterConditions();
  const sessionStatements = buildSessionStatements({ tables });
  const sessionFilterConditions = buildSessionFilterConditions();
  const lines = [
    '# Generated by scripts/generate-observability-filter.mjs. Do not edit.',
    '# Regenerate with: npm run observability:filter',
    'processors:',
    '  transform:',
    '    error_mode: silent',
    '    log_statements:',
    '      - context: log',
    '        statements:',
  ];
  for (const statement of statements) {
    lines.push(`          - ${yamlStringScalar(statement)}`);
  }
  lines.push('  filter:', '    error_mode: silent', '    logs:', '      log_record:');
  for (const condition of filterConditions) {
    lines.push(`        - ${yamlStringScalar(condition)}`);
  }
  lines.push(
    '  transform/sessions:',
    '    error_mode: silent',
    '    log_statements:',
    '      - context: resource',
    '        statements:',
    `          - ${yamlStringScalar('set(attributes, {})')}`,
    '      - context: log',
    '        statements:'
  );
  for (const statement of sessionStatements) {
    lines.push(`          - ${yamlStringScalar(statement)}`);
  }
  lines.push('  filter/sessions:', '    error_mode: silent', '    logs:', '      log_record:');
  for (const condition of sessionFilterConditions) {
    lines.push(`        - ${yamlStringScalar(condition)}`);
  }
  const raw = `${lines.join('\n')}\n`;
  const config = await prettier.resolveConfig(OUTPUT_PATH);
  return prettier.format(raw, { ...config, parser: 'yaml' });
}

export { buildStatements, OUTPUT_PATH };

async function main() {
  const args = new Set(process.argv.slice(2));
  const unknown = [...args].filter((arg) => arg !== '--check');
  if (unknown.length > 0) {
    throw new Error(`Unknown argument(s): ${unknown.join(' ')}`);
  }
  const check = args.has('--check');
  const generated = await renderGeneratedFilter();
  if (check) {
    let current = '';
    try {
      current = readFileSync(OUTPUT_PATH, 'utf8');
    } catch {
      console.error(
        `${relative(PROJECT_ROOT, OUTPUT_PATH)} is missing; run npm run observability:filter`
      );
      process.exit(1);
    }
    if (current !== generated) {
      console.error(
        `${relative(PROJECT_ROOT, OUTPUT_PATH)} is out of date; run npm run observability:filter`
      );
      process.exit(1);
    }
    console.log(`${relative(PROJECT_ROOT, OUTPUT_PATH)} is up to date`);
    return;
  }
  writeFileSync(OUTPUT_PATH, generated, 'utf8');
  console.log(`Wrote ${relative(PROJECT_ROOT, OUTPUT_PATH)}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
