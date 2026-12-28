import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import * as ts from 'typescript';

const reactSpaRoot = path.resolve(__dirname, '../..');
const srcRoot = path.join(reactSpaRoot, 'src');
const sourceExtensions = new Set(['.ts', '.tsx']);

/** Files allowed to read `.message`, each with the reason it must do so. */
const allowedMessageReadFiles: Record<string, string> = {
  'src/lib/reportError.ts': 'normalizes the error payload sent to the telemetry sink',
  'src/app/classroom-path-app-state.ts': 'detects unauthenticated onboarding errors',
  'src/views/Login.tsx': 'detects pending email verification during sign-in',
  'src/pwa/PushNotificationControl.tsx': 'detects an unreachable browser push service',
};

type MessageRead = {
  line: number;
  kind: 'property' | 'destructuring';
};

function isMessagePropertyName(name: ts.PropertyName | ts.BindingName | undefined): boolean {
  if (!name) return false;
  if (
    ts.isIdentifier(name) ||
    ts.isStringLiteral(name) ||
    ts.isNumericLiteral(name) ||
    ts.isNoSubstitutionTemplateLiteral(name)
  ) {
    return name.text === 'message';
  }
  return false;
}

function isNamedProperty(name: ts.PropertyName | undefined, expected: string): boolean {
  if (!name) return false;
  if (
    ts.isIdentifier(name) ||
    ts.isStringLiteral(name) ||
    ts.isNumericLiteral(name) ||
    ts.isNoSubstitutionTemplateLiteral(name)
  ) {
    return name.text === expected;
  }
  return false;
}

function isDestructuringAssignmentTarget(node: ts.Node): boolean {
  let current: ts.Node = node;
  while (current.parent) {
    const parent = current.parent;
    if (
      ts.isBinaryExpression(parent) &&
      parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      parent.left === current
    ) {
      return true;
    }
    if (ts.isStatement(parent) || ts.isSourceFile(parent)) return false;
    current = parent;
  }
  return false;
}

function unwrapParentheses(node: ts.Node): ts.Node {
  let current = node;
  while (ts.isParenthesizedExpression(current.parent)) {
    current = current.parent;
  }
  return current;
}

function isErrorCallbackFunction(fn: ts.Node): boolean {
  if (ts.isMethodDeclaration(fn)) {
    return isNamedProperty(fn.name, 'onError');
  }

  const candidate = unwrapParentheses(fn);
  const parent = candidate.parent;

  if (parent && ts.isCallExpression(parent) && parent.expression) {
    const callee = parent.expression;
    return (
      ts.isPropertyAccessExpression(callee) &&
      callee.name.text === 'catch' &&
      parent.arguments.includes(candidate as ts.Expression)
    );
  }

  if (
    parent &&
    ts.isPropertyAssignment(parent) &&
    isNamedProperty(parent.name, 'onError') &&
    parent.initializer === candidate
  ) {
    return true;
  }

  return false;
}

function isDestructuredParameterRead(node: ts.BindingElement): boolean {
  let current: ts.Node | undefined = node.parent;
  while (current) {
    if (ts.isVariableDeclaration(current)) return true;
    if (ts.isParameter(current)) {
      const fn = current.parent;
      return Boolean(fn) && isErrorCallbackFunction(fn);
    }
    if (ts.isSourceFile(current)) return false;
    current = current.parent;
  }
  return false;
}

function isDestructuredMessageProperty(node: ts.Node): boolean {
  if (ts.isBindingElement(node)) {
    const readsMessage = node.propertyName
      ? isMessagePropertyName(node.propertyName)
      : ts.isIdentifier(node.name) && node.name.text === 'message';
    return readsMessage && isDestructuredParameterRead(node);
  }

  if (ts.isShorthandPropertyAssignment(node)) {
    return node.name.text === 'message' && isDestructuringAssignmentTarget(node);
  }

  if (ts.isPropertyAssignment(node)) {
    return isMessagePropertyName(node.name) && isDestructuringAssignmentTarget(node);
  }

  return false;
}

export function findMessageReads(source: string, fileName = 'source.tsx'): MessageRead[] {
  const scriptKind = fileName.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
    scriptKind
  );
  const reads: MessageRead[] = [];

  const record = (node: ts.Node, kind: MessageRead['kind']) => {
    const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
    reads.push({ line: line + 1, kind });
  };

  const visit = (node: ts.Node) => {
    if (ts.isPropertyAccessExpression(node) && node.name.text === 'message') {
      record(node, 'property');
    } else if (
      ts.isElementAccessExpression(node) &&
      node.argumentExpression &&
      (ts.isStringLiteral(node.argumentExpression) ||
        ts.isNoSubstitutionTemplateLiteral(node.argumentExpression)) &&
      node.argumentExpression.text === 'message'
    ) {
      record(node, 'property');
    } else if (isDestructuredMessageProperty(node)) {
      record(node, 'destructuring');
    }

    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return reads;
}

function isTestFile(fileName: string): boolean {
  return /\.(test|spec)\.(ts|tsx)$/.test(fileName);
}

function walkSourceFiles(directory: string): string[] {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__tests__') return [];
      return walkSourceFiles(fullPath);
    }

    return sourceExtensions.has(path.extname(entry.name)) && !isTestFile(entry.name)
      ? [fullPath]
      : [];
  });
}

describe('raw error message reads', () => {
  it('only reads .message or destructures message in the documented allowed files', () => {
    const violations = walkSourceFiles(srcRoot).flatMap((filePath) => {
      const relativePath = path.relative(reactSpaRoot, filePath).split(path.sep).join('/');
      if (Object.prototype.hasOwnProperty.call(allowedMessageReadFiles, relativePath)) {
        return [];
      }

      const source = fs.readFileSync(filePath, 'utf8');
      return findMessageReads(source, filePath).map(
        (read) => `${relativePath}:${read.line} (${read.kind})`
      );
    });

    expect(violations).toEqual([]);
  });

  it('detects direct reads and error destructuring, including other fields and aliases', () => {
    const sources = [
      'const text = err.message;',
      'const text = err?.message;',
      'const text = err["message"];',
      'const { message } = err;',
      'let { message } = err;',
      'var { message } = err;',
      'const { userId, message } = err;',
      'const { message: errorText } = err;',
      'const { data: { message } } = err;',
      '({ message } = err);',
      'try { run(); } catch ({ message }) { console.log(message); }',
      'promise.catch(({ message }) => console.log(message));',
      'promise.catch(function ({ message }) { return message; });',
      'const options = { onError: ({ message }) => console.log(message) };',
      'const options = { onError: function ({ message }) { return message; } };',
      'const options = { onError({ message }) { return message; } };',
    ];

    for (const source of sources) {
      expect(findMessageReads(source), source).not.toEqual([]);
    }

    expect(findMessageReads('const ok = 1;\nconst { message } = err;\n')).toEqual([
      { line: 2, kind: 'destructuring' },
    ]);
  });

  it('does not flag object literals, type annotations, general parameters, strings or comments', () => {
    const sources = [
      'const payload = { message: "x" };',
      'const payload = { message };',
      'function read(value: { message: string }) { return value; }',
      'function run(): { message: string } { return { message: "ok" }; }',
      'function read({ message }: { message: string }) { return message; }',
      "export function OnboardingAlert({ tone, message }: { tone: 'error' | 'success'; message: string }) { return <div className={tone}>{message}</div>; }",
      'const OnboardingAlert = ({ tone, message }: { tone: string; message: string }) => <div>{message}</div>;',
      'const handler = ({ message }: { message: string }) => message;',
      'const element = <div message="x" />;',
      'const text = "err.message";',
      '// err.message\nconst value = 1;',
      '/* const { message } = err; */\nconst value = 1;',
      'const typeText: "{ message: string }" = "x";',
      'promise.then(({ message }) => console.log(message));',
    ];

    for (const source of sources) {
      expect(findMessageReads(source), source).toEqual([]);
    }
  });
});
