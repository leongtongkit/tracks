import ts from 'typescript'
import { isControlId } from './analytics'

export interface CoverageIssue { line: number; kind: 'untagged' | 'invalid' }

// Scan source text without executing it, including markup inside template literals.
export function scanTrackCoverage(source: string, html = false): CoverageIssue[] {
  const issues: CoverageIssue[] = []
  const line = (pos: number): number => source.slice(0, pos).split('\n').length
  const add = (pos: number, kind: CoverageIssue['kind']): void => { issues.push({ line: line(pos), kind }) }
  const seenTags = new Set<number>()
  const markup = (text: string, offset: number): void => {
    const tags = /<(button|a(?=\s)|select|input|textarea)\b[^>]*>/gi
    for (const match of text.matchAll(tags)) {
      const pos = offset + match.index!
      if (seenTags.has(pos)) continue
      seenTags.add(pos)
      const tag = match[0]
      const attr = /\bdata-track\s*=\s*(["'])(.*?)\1/i.exec(tag)
      const before = source.slice(0, pos)
      if (!attr && !/<!--\s*track:\s*none\s*\([^\n]*?\)\s*-->\s*$/.test(before)) add(pos, 'untagged')
      if (attr && !attr[2].includes('${') && !isControlId(attr[2])) add(pos, 'invalid')
    }
  }
  if (html) { markup(source, 0); return issues }
  const file = ts.createSourceFile('source.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const hasTag = (name: string, text = source): boolean => {
    const escaped = name.replace(/[$]/g, '\\$&')
    return new RegExp('\\b' + escaped + '\\s*\\.\\s*dataset\\s*\\.\\s*track\\s*=|\\b' + escaped + '\\s*\\.\\s*setAttribute\\s*\\(\\s*["\']data-track["\']|\\btagControl\\s*\\(\\s*' + escaped + '\\s*,').test(text)
  }
  const blockText = (node: ts.Node): string => {
    let parent: ts.Node | undefined = node.parent
    while (parent && !ts.isBlock(parent) && !ts.isSourceFile(parent)) parent = parent.parent
    return parent?.getText(file) ?? source
  }
  const literal = (node: ts.Expression | undefined): void => {
    if (node && ts.isStringLiteral(node) && !isControlId(node.text)) add(node.getStart(file), 'invalid')
  }
  const visit = (node: ts.Node): void => {
    if (ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node)) markup(node.getText(file), node.getStart(file))
    if (ts.isCallExpression(node)) {
      const expr = node.expression
      if (ts.isPropertyAccessExpression(expr) && expr.getText(file) === 'document.createElement' && node.arguments[0] && ts.isStringLiteral(node.arguments[0]) && ['button', 'a', 'select', 'input', 'textarea'].includes(node.arguments[0].text)) {
        const declaration = node.parent
        const name = ts.isVariableDeclaration(declaration) && ts.isIdentifier(declaration.name) ? declaration.name.text : ''
        const pos = node.getStart(file)
        const start = source.lastIndexOf('\n', pos - 1) + 1
        const previous = source.lastIndexOf('\n', start - 2) + 1
        const end = source.indexOf('\n', pos)
        const surrounding = source.slice(previous, end < 0 ? source.length : end)
        if (!(name && hasTag(name)) && !/\/\/\s*track:\s*none\s*\([^\n]+\)/.test(surrounding)) add(pos, 'untagged')
      }
      if (ts.isIdentifier(expr) && expr.text === 'tagControl') literal(node.arguments[1])
      if (ts.isPropertyAccessExpression(expr) && expr.name.text === 'setAttribute' && node.arguments[0] && ts.isStringLiteral(node.arguments[0]) && node.arguments[0].text === 'data-track') literal(node.arguments[1])
      if (ts.isPropertyAccessExpression(expr) && expr.name.text === 'setAttribute' && node.arguments[0] && ts.isStringLiteral(node.arguments[0]) && node.arguments[0].text === 'role' && node.arguments[1] && ts.isStringLiteral(node.arguments[1]) && /^(button|tab|menuitem|switch|slider)$/.test(node.arguments[1].text)) {
        const owner = expr.expression.getText(file)
        if (/^[\w$]+$/.test(owner) && !hasTag(owner, blockText(node))) add(node.getStart(file), 'untagged')
      }
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isPropertyAccessExpression(node.left)) {
      const lhs = node.left.getText(file)
      if (/\.dataset\.track$/.test(lhs)) literal(node.right)
      if (/\.role$/.test(lhs) && ts.isStringLiteral(node.right) && /^(button|tab|menuitem|switch|slider)$/.test(node.right.text)) {
        const owner = lhs.slice(0, -5)
        if (/^[\w$]+$/.test(owner) && !hasTag(owner, blockText(node))) add(node.getStart(file), 'untagged')
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return issues
}
