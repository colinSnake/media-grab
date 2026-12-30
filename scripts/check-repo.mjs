import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { isBuiltin } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import postcss from 'postcss'
import ts from 'typescript'

const root = fileURLToPath(new URL('../', import.meta.url))
const read = (file) => readFileSync(path.join(root, file), 'utf8')
const slug = title => title.trim().toLowerCase().replace(/[^\p{L}\p{M}\p{N}_ -]/gu, '').replaceAll(' ', '-')

export function checkDocs(files, scripts, tracked = new Set(files.keys())) {
  const issues = []
  const edges = new Map()
  const headings = new Map()
  const references = new Set()
  for (const [file, source] of files) {
    if (!file.endsWith('.md') || file.startsWith('docs/archive/')) continue
    for (const [, id] of source.matchAll(/^#{1,6}\s+((?:ADR|N?FR)-\d+)\b/gm)) references.add(id)
  }
  for (const [file, source] of files) {
    if (/^(?:apps|packages)\/.*\.tsx?$/.test(file)) {
      for (const id of source.match(/\b(?:ADR|N?FR)-\d+\b/g) ?? []) {
        if (!references.has(id)) issues.push(file + ' 未定义的决策编号 ' + id + '，请直接指向实现或测试')
      }
    }
    if (!file.endsWith('.md')) continue
    headings.set(file, new Set([...source.matchAll(/^#{1,6} +(.+)$/gm)].map(m => slug(m[1]))))
  }
  for (const file of headings.keys()) {
    const source = files.get(file)
    const archive = file.startsWith('docs/archive/')
    if (archive && /(?:\/Users\/[^/\s]+\/|[A-Z]:\\Users\\[^\\\s]+\\|\b[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\b)/i.test(source)) {
      issues.push(file + ' 请移除本机用户路径与真实任务标识')
    }
    if (archive && /REQUIRED SUB-SKILL|For agentic workers|^\s*@(?:AGENTS|CLAUDE)\.md/im.test(source)) {
      issues.push(file + ' 历史记录只能描述结果，移除代理执行指令')
    }
    if (file.startsWith('docs/') && !archive) edges.set(file, new Set())
    for (const [index, line] of source.split('\n').entries()) {
      const at = file + ':' + (index + 1)
      for (const match of line.matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)) {
        if (/^[a-z]+:/i.test(match[1])) continue
        const [name, fragment] = decodeURIComponent(match[1]).split('#')
        const target = name ? path.posix.normalize(path.posix.join(path.posix.dirname(file), name)) : file
        if (!files.has(target) || (fragment && headings.has(target) && !headings.get(target).has(fragment))) {
          issues.push(at + ' 找不到文件或标题，请核对 Git 路径大小写和锚点 ' + match[1])
        }
        if (name && files.has(target) && !tracked.has(target)) issues.push(at + ' 链接指向未加入 Git 的文档 ' + target)
        if (name && target !== file) edges.get(file)?.add(target)
      }
      if (!archive) {
        for (const match of line.matchAll(/\bpnpm\s+(?:run\s+([\w:-]+)|([\w-]+(?::[\w-]+)+|test|build|dev|typecheck))\b/g)) {
          const script = match[1] ?? match[2]
          if (!Object.hasOwn(scripts, script)) issues.push(at + ' 未定义脚本，请查 package.json ' + script)
        }
      }
    }
  }
  const done = new Set(), stack = new Set()
  function visit(file) {
    if (stack.has(file)) {
      issues.push('文档循环引用，请改为单向索引 ' + [...stack, file].join(' → '))
      return
    }
    if (done.has(file) || !edges.has(file)) return
    stack.add(file)
    for (const link of edges.get(file)) visit(link)
    stack.delete(file)
    done.add(file)
  }
  for (const file of edges.keys()) visit(file)
  return issues
}

export function checkSource(file, source) {
  const issues = []
  if (file.endsWith('.css')) {
    postcss.parse(source, { from: file }).walkDecls(/^(color|fill|stroke)$/i, decl => {
      if (!/(?:#[a-f0-9]{3,8}\b|\b(?:rgba?|hsla?|hwb|(?:ok)?l(?:ab|ch)|color)\()/i.test(decl.value)) return
      const selectors = decl.parent.selectors ?? []
      if (selectors.length && selectors.every(s => /\.(?:detected-badge|cover-platform|platform-filter-icon|platform-logo|source-mark|task-platform-icon|task-platform-pill|account-platform-tabs)\b/.test(s))) return
      issues.push(file + ':' + decl.source.start.line + ' 文字和图标请使用语义颜色变量或 currentColor')
    })
    return issues
  }
  const shared = file.startsWith('packages/shared/src/')
  const component = file.startsWith('apps/web/src/components/')
  if (!shared && !component) return issues
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
  const options = { noLib: true, noResolve: true, types: [] }
  const host = ts.createCompilerHost(options)
  host.getSourceFile = name => name === file ? tree : undefined
  const checker = ts.createProgram([file], options, host).getTypeChecker()
  function transport(expr) {
    const member = ts.isPropertyAccessExpression(expr)
    const local = member ? expr.expression : expr
    if (!ts.isIdentifier(local)) return false
    const symbol = checker.getSymbolAtLocation(local)
    const name = member ? expr.name.text : local.text
    if (!symbol?.declarations?.length) return name === 'fetch' && (!member || ['window', 'globalThis'].includes(local.text))
    return symbol.declarations?.some(decl => {
      const spec = ts.findAncestor(decl, ts.isImportDeclaration)
      if (!spec || !ts.isStringLiteral(spec.moduleSpecifier) || !/\/api(?:\.js)?$/.test(spec.moduleSpecifier.text)) return false
      const original = ts.isImportSpecifier(decl) ? (decl.propertyName ?? decl.name).text : name
      return ['request', 'fetchWithCoreAuth'].includes(original)
    })
  }
  function visit(node) {
    const fail = message => issues.push(file + ':' + (tree.getLineAndCharacterOfPosition(node.getStart()).line + 1) + ' ' + message)
    if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node)) {
      if (component && node.text.startsWith('/api/')) fail('请在 apps/web/src/api.ts 提供类型化接口')
      const parent = node.parent
      if (shared && (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent) ||
          (ts.isCallExpression(parent) && (parent.expression.kind === ts.SyntaxKind.ImportKeyword || parent.expression.getText() === 'require')) ||
          (ts.isLiteralTypeNode(parent) && ts.isImportTypeNode(parent.parent)))) {
        const outside = node.text.startsWith('.') && !path.posix.join(path.posix.dirname(file), node.text).startsWith('packages/shared/src/')
        if (outside || isBuiltin(node.text) || /^(?:@mediagrab\/(?:server|web|desktop)|react(?:-dom)?|fastify|@fastify|@tauri-apps)(?:\/|$)/.test(node.text)) {
          fail('shared 不应引入应用和运行时依赖，请将平台逻辑放在应用层')
        }
      }
    }
    if (component && ts.isCallExpression(node) && transport(node.expression)) {
      fail('请调用 api.ts 中的领域接口')
    }
    ts.forEachChild(node, visit)
  }
  visit(tree)
  return issues
}

export function checkCommit(title) {
  return /^[a-zA-Z][a-zA-Z0-9-]*\([a-zA-Z][a-zA-Z0-9._/-]*\): \p{Script=Han}.*$/u.test(title)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === '--commit') {
    const before = process.env.MEDIAGRAB_PUSH_BEFORE
    const range = before && /^[\da-f]{40}$/.test(before) && !/^0+$/.test(before) ? [before + '..HEAD'] : ['-1']
    const titles = process.argv[3] ? [process.argv[3]] : execFileSync('git', ['log', ...range, '--no-merges', '--format=%s'], { encoding: 'utf8' }).trimEnd().split('\n')
    for (const title of titles) if (title && !checkCommit(title)) throw new Error('提交标题格式示例 feat(download): 添加下载进度')
  } else {
    const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
    const staged = process.argv.includes('--staged')
    const tracked = new Set(git('ls-files', '-z').split('\0').filter(Boolean))
    const names = staged ? [...tracked] : [...tracked, ...git('ls-files', '-z', '--others', '--exclude-standard').split('\0')]
      .filter(name => name && existsSync(path.join(root, name)))
    const content = staged ? name => git('show', ':' + name) : read
    const files = new Map(names.map(name => [name, /\.(?:md|tsx?|css)$/.test(name) ? content(name) : '']))
    const scripts = JSON.parse(content('package.json')).scripts
    const issues = checkDocs(files, scripts, tracked)
    for (const [key, command] of Object.entries(scripts)) {
      for (const [, file] of command.matchAll(/\bnode (scripts\/[\w-]+\.mjs)\b/g)) {
        if (!files.has(file)) issues.push(key + ' 缺少入口 ' + file)
      }
    }
    if (process.argv.includes('--sizes')) {
      for (const [name, source] of files) {
        if (!/^(?:apps|packages)\/.*\.(?:tsx?|rs)$/.test(name) || name.includes('.test.')) continue
        const lines = (source || content(name)).trimEnd().split('\n').length
        if (lines > 300) console.log(lines > 500 ? '评估拆分' : '复核职责', name, lines)
      }
    }
    for (const file of names) {
      if (/^(?:packages\/shared\/src|apps\/web\/src)\/.*\.(?:tsx?|css)$/.test(file) && !file.endsWith('.test.ts')) issues.push(...checkSource(file, files.get(file)))
    }
    if (issues.length) {
      console.error(issues.join('\n'))
      process.exitCode = 1
    }
  }
}
