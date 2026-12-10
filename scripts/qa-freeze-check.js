#!/usr/bin/env node
'use strict'
/**
 * 冻结源码 QA 检查（checker-scope v5，2026-12-05）。
 *
 * 输入是冻结的完整提交。用 git archive 导出到空目录，只读导出目录内的源码与清单，
 * 不读 build/、不读任何 ZIP 或网页制品（制品只核来源，不作为本检查依据）。
 *
 * 扫描范围（v6）：
 *   - src/ 与 vendor/conet-chat-sdk/src/：全部非测试代码（*.ts、*.tsx、*.js、*.jsx；剔除 __tests__ 与 *.test.*），与 v4 相同。
 *   - public/、scripts/、vendor/conet-chat-sdk/scripts/：全部被跟踪的文件，不按文件名剔除测试或工具。public/ 随构建发布，scripts/ 含构建链。
 *   - 仓库根与 vendor/conet-chat-sdk 的顶层文件（构建配置：craco、package.json、tsconfig、lock 等）：内容扫描；*.md 文档不做内容扫描，路径门禁照常适用。
 *   - package-lock.json：结构化扫描，去掉 integrity 字段值（随机 base64 摘要），保留键名与其余字符串；解析失败则原文扫描。
 *   - 二进制图片、字体、音视频、压缩包按扩展名跳过，逐个列出 size 与 sha256；若其中含 NUL 字节才跳过，否则按文本扫描。
 *   - 符号链接不被扫描，存在即 FAIL（scanIssues）。
 * 路径门禁（清单 pathGates，全部被跟踪文件）：路径中出现 QA 目录或 QA 命名模块即 FAIL（pathHits），仅豁免检查器与清单两项。
 * 注释处理：.js/.jsx/.ts/.tsx/.mjs/.cjs 用 AST 剔除注释；.html/.htm/.svg 剔除 HTML 注释，内联 <script>（无 src）正文按 JS 剔除注释；
 *   其他文本（.sh、.json、.md、.css 等）不剔除注释，注释命中计门禁（更严）。
 * 注释命中单列为提示 advisory，不计门禁。标识符与字符串字面量计入。
 * 门禁：清单 gates（G01–G13、G15，G14 由清单导出名生成）命中须为 0，按根目录分列 hitsByRoot。
 * 豁免：仅两项，路径精确匹配，见 EXEMPT，原因写入报告。豁免文件不得被任何非文档文件引用（exemptIssues）。
 * 清单：冻结提交内若有清单，须与检查器同目录的清单字节一致（listIssues），防止在提交中放宽清单。
 * 另检：craco 配置中 REACT_APP_PGP_IDENTITY_CREATE_ENABLED 显式为 "false"；构建脚本不含 QA 名称或 QA 开关（scriptIssues）。
 * 负控：对已知带 QA 代码的提交 e66735a8（标签 qa-instrumented-0.53.80）运行，须命中（NEGCTL_EXPECTED_HITS 由发布脚本引用）。
 *
 * 用法：node scripts/qa-freeze-check.js --commit <sha> --workdir <空目录> [--list <清单.json>] [--out <json>]
 * 未给 --list 时使用导出目录内的 scripts/qa-identifier-list.json，且须与检查器同目录清单一致；
 * 给出 --list（例如对无清单的历史提交做负控）时使用该清单，list.source 记为 arg。
 * 退出码：0 通过；1 未通过；2 参数或输入错误。
 * 已知限制：仅做文本层门禁，不做类型检查或运行时证明；不检查去 QA 替换配置的覆盖度；
 *   扩展名属于二进制且含 NUL 字节的文件不计入文本扫描（列在 binarySkipped 中）。
 */
const fs = require('fs')
const path = require('path')
const cp = require('child_process')
const crypto = require('crypto')

const DEFAULT_REPO = path.resolve(__dirname, '..')
const TOOL_SHA = sha256(__filename)
const TOOL_LIST = path.join(__dirname, 'qa-identifier-list.json')

function sha256Buf(b) { return crypto.createHash('sha256').update(b).digest('hex') }
function sha256(p) { return sha256Buf(fs.readFileSync(p)) }
function die(code, msg) { process.stderr.write('qa-freeze-check: ' + msg + '\n'); process.exit(code) }

function parseArgs(argv) {
	const o = { commit: '', workdir: '', out: '', repo: DEFAULT_REPO, list: '' }
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i]
		const v = () => argv[++i] || ''
		if (a === '--commit') o.commit = v()
		else if (a === '--workdir') o.workdir = v()
		else if (a === '--out') o.out = v()
		else if (a === '--repo') o.repo = v()
		else if (a === '--list') o.list = v()
		else die(2, 'unknown argument: ' + a)
	}
	if (!o.commit) die(2, '--commit <sha> is required')
	if (!o.workdir) die(2, '--workdir <empty dir> is required')
	return o
}

function git(repo, args) {
	const r = cp.spawnSync('git', ['-C', repo, ...args], { maxBuffer: 1 << 30 })
	if (r.status !== 0) die(2, 'git ' + args.join(' ') + ' failed: ' + String(r.stderr || ''))
	return r.stdout
}

function exportCommit(repo, sha, dir) {
	if (fs.existsSync(dir) && fs.readdirSync(dir).length) die(2, 'workdir must be empty: ' + dir)
	fs.mkdirSync(dir, { recursive: true })
	const full = git(repo, ['rev-parse', '--verify', sha + '^{commit}']).toString().trim()
	const tree = git(repo, ['rev-parse', full + '^{tree}']).toString().trim()
	const tar = git(repo, ['archive', '--format=tar', full])
	const r = cp.spawnSync('tar', ['-x', '-C', dir], { input: tar })
	if (r.status !== 0) die(2, 'tar extract failed: ' + String(r.stderr))
	return { commit: full, tree }
}

// 扫描根（v6）：
//   CODE_ROOTS：src 与 vendor/conet-chat-sdk/src，沿用 v4 规则（代码扩展名，剔除测试与 __tests__）。
//   FULL_ROOTS：public、scripts、tools、vendor/conet-chat-sdk/scripts，按全部被跟踪文件扫描。
//   TOP_DIRS：仓库根与 vendor/conet-chat-sdk 的顶层文件（不递归），即构建配置（craco、package.json、tsconfig、lock 等）；
//             *.md 文档不做内容扫描，但路径门禁照常适用。
const CODE_ROOTS = ['src', 'vendor/conet-chat-sdk/src']
const FULL_ROOTS = ['public', 'scripts', 'tools', 'vendor/conet-chat-sdk/scripts']
const TOP_DIRS = ['', 'vendor/conet-chat-sdk']
const CODE = /\.(ts|tsx|js|jsx)$/
const TEST = /\.(static\.)?test\.(ts|tsx|js|jsx)$/
const JS_EXT = /\.(ts|tsx|js|jsx|mjs|cjs)$/
const MARKUP_EXT = /\.(html?|svg|xhtml)$/i
const LOCK = /(^|\/)package-lock\.json$/
const BINARY_EXT = /\.(png|jpe?g|gif|webp|ico|woff2?|ttf|otf|eot|mp3|mp4|m4a|wav|ogg|webm|pdf|zip|gz)$/i
const DOC_EXT = /\.md$/i
const TOP_ROOT = '(root)'
const VENDOR_TOP = 'vendor/conet-chat-sdk (top)'
const ALL_ROOTS = [TOP_ROOT, VENDOR_TOP, ...CODE_ROOTS, ...FULL_ROOTS]

// 豁免：路径精确匹配，仅此两项。豁免文件不得被非文档文件引用（见 exemptIssuesOf）。
const EXEMPT = {
	'scripts/qa-freeze-check.js': '检查器本身：以字面量写出门禁规则（如 BOOT_TRACE、REACT_APP_PGP_IDENTITY_CREATE_ENABLED、qa-variant），若扫描则对自己命中；不随构建发布',
	'scripts/qa-identifier-list.json': '门禁清单数据：按定义列出全部 QA 标识，为 JSON 数据而非可执行代码；不随构建发布',
}

function walkAll(root) {
	const files = []
	const symlinks = []
	const walk = (rel) => {
		for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
			const r = rel ? rel + '/' + e.name : e.name
			if (e.isSymbolicLink()) symlinks.push(r)
			else if (e.isDirectory()) walk(r)
			else if (e.isFile()) files.push(r)
		}
	}
	walk('')
	return { files: files.sort(), symlinks: symlinks.sort() }
}

function rootOf(rel) {
	if (rel.startsWith('vendor/conet-chat-sdk/src/')) return 'vendor/conet-chat-sdk/src'
	if (rel.startsWith('vendor/conet-chat-sdk/scripts/')) return 'vendor/conet-chat-sdk/scripts'
	if (rel.startsWith('vendor/conet-chat-sdk/') && !rel.slice('vendor/conet-chat-sdk/'.length).includes('/')) return VENDOR_TOP
	if (!rel.includes('/')) return TOP_ROOT
	return rel.split('/')[0]
}

function isTopLevelFile(rel) {
	return TOP_DIRS.some((d) => (d === '' ? !rel.includes('/') : rel.startsWith(d + '/') && !rel.slice(d.length + 1).includes('/')))
}

// 选出参与扫描的文件；按扩展名跳过且含 NUL 的二进制单列
function selectScanFiles(root, all) {
	const scan = []
	const skippedBinary = []
	for (const rel of all) {
		if (Object.prototype.hasOwnProperty.call(EXEMPT, rel)) continue
		if (CODE_ROOTS.some((r) => rel.startsWith(r + '/'))) {
			if (/(^|\/)__tests__\//.test(rel)) continue
			if (CODE.test(rel) && !TEST.test(path.basename(rel))) scan.push(rel)
			continue
		}
		if (isTopLevelFile(rel)) {
			if (DOC_EXT.test(rel)) continue
			scan.push(rel)
			continue
		}
		if (!FULL_ROOTS.some((r) => rel.startsWith(r + '/'))) continue
		if (BINARY_EXT.test(rel)) {
			const buf = fs.readFileSync(path.join(root, rel))
			if (buf.includes(0)) { skippedBinary.push({ file: rel, size: buf.length, sha256: sha256Buf(buf) }); continue }
		}
		scan.push(rel)
	}
	return { scan, skippedBinary }
}

function kindOf(TS, rel) {
	if (rel.endsWith('.tsx')) return TS.ScriptKind.TSX
	if (rel.endsWith('.ts')) return TS.ScriptKind.TS
	if (rel.endsWith('.jsx')) return TS.ScriptKind.JSX
	return TS.ScriptKind.JS
}

// 去掉注释（AST 得到的注释范围），保留字符串字面量与标识符
function splitCommentsAndCode(TS, rel, text) {
	const sf = TS.createSourceFile(rel, text, TS.ScriptTarget.Latest, true, kindOf(TS, rel))
	const ranges = []
	const seen = new Set()
	const add = (rs) => { for (const r of rs || []) if (!seen.has(r.pos)) { seen.add(r.pos); ranges.push([r.pos, r.end]) } }
	const visit = (n) => { add(TS.getLeadingCommentRanges(text, n.pos)); add(TS.getTrailingCommentRanges(text, n.end)); TS.forEachChild(n, visit) }
	visit(sf)
	const chars = text.split('')
	for (const [s, e] of ranges) for (let i = s; i < e; i++) if (chars[i] !== '\n') chars[i] = ' '
	const code = chars.join('')
	const comments = ranges.map(([s, e]) => text.slice(s, e)).join('\n')
	return { code, comments }
}

// HTML／SVG：内联 <script>（无 src）正文按 JS 剔除注释；HTML 注释整体剔除；其余标记文本（属性、文字）计入门禁。
// 不对整份标记文本做 JS 注释剔除，避免 href 中的 // 等把后文误判为注释。
function splitMarkup(TS, rel, text) {
	const comments = []
	let code = ''
	let last = 0
	const re = /(<script\b[^>]*>)([\s\S]*?)(<\/script\s*>)/gi
	let m
	while ((m = re.exec(text)) !== null) {
		code += text.slice(last, m.index)
		if (/\ssrc\s*=/i.test(m[1])) code += m[0]
		else {
			const s = splitCommentsAndCode(TS, rel + '#inline-script', m[2])
			code += m[1] + s.code + m[3]
			if (s.comments) comments.push(s.comments)
		}
		last = m.index + m[0].length
	}
	code += text.slice(last)
	code = code.replace(/<!--[\s\S]*?-->/g, (c) => { comments.push(c); return ' ' })
	return { code, comments: comments.join('\n') }
}

// package-lock.json：结构化扫描。去掉 integrity 字段值（随机 base64 摘要，误报源，且不可执行），
// 保留包名（键）、版本与 resolved 等字符串；JSON 解析失败则退回原文扫描（更严）。
function lockView(text) {
	let obj
	try { obj = JSON.parse(text) } catch (e) { return text }
	const out = []
	const walk = (v) => {
		if (typeof v === 'string') out.push(v)
		else if (Array.isArray(v)) v.forEach(walk)
		else if (v && typeof v === 'object') {
			for (const k of Object.keys(v)) { out.push(k); if (k !== 'integrity') walk(v[k]) }
		}
	}
	walk(obj)
	return out.join('\n')
}

function stripForScan(TS, rel, text) {
	if (LOCK.test(rel)) return { code: lockView(text), comments: '' }
	if (JS_EXT.test(rel)) return splitCommentsAndCode(TS, rel, text)
	if (MARKUP_EXT.test(rel)) return splitMarkup(TS, rel, text)
	return { code: text, comments: '' }
}

// 路径门禁（清单 pathGates）：被跟踪文件的路径出现 QA 目录或 QA 命名模块即 FAIL；仅豁免检查器与清单两项
function pathHitsOf(all, pathGates) {
	const byRule = {}
	for (const g of pathGates) byRule[g.id] = 0
	const hits = []
	for (const rel of all) {
		if (Object.prototype.hasOwnProperty.call(EXEMPT, rel)) continue
		for (const g of pathGates) {
			if (g.re.test(rel)) { byRule[g.id]++; hits.push({ file: rel, rule: g.id }) }
		}
	}
	return { total: hits.length, byRule, hits }
}

function buildGates(list) {
	const gates = list.gates.map((g) => ({ id: g.id, pattern: g.pattern }))
	const names = list.exportNames.slice().sort((a, b) => b.length - a.length || (a < b ? -1 : 1))
	const alt = names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')
	gates.push({ id: 'G14_QA_EXPORT_NAMES', pattern: '(?<![A-Za-z0-9_])(?:' + alt + ')(?![A-Za-z0-9_])' })
	return gates
}

function scanText(text, gates) {
	const hits = {}
	let total = 0
	const samples = []
	for (const g of gates) {
		const re = new RegExp(g.pattern, 'g')
		let m
		let c = 0
		while ((m = re.exec(text)) !== null) {
			c++
			if (samples.length < 200) samples.push(g.id + ': ' + m[0])
			if (m[0] === '') re.lastIndex++
		}
		hits[g.id] = c
		total += c
	}
	return { hits, total, samples }
}

// 豁免文件不得被非文档文件引用：构建链、产品代码和其他脚本都不得依赖检查器或清单
function exemptIssuesOf(root, all) {
	const issues = []
	for (const ex of Object.keys(EXEMPT)) {
		const stem = path.basename(ex).replace(/\.[^.]+$/, '')
		for (const rel of all) {
			if (Object.prototype.hasOwnProperty.call(EXEMPT, rel) || DOC_EXT.test(rel)) continue
			const buf = fs.readFileSync(path.join(root, rel))
			if (BINARY_EXT.test(rel) && buf.includes(0)) continue
			if (buf.toString('utf8').includes(stem)) issues.push(rel + ' 引用了豁免文件 ' + ex)
		}
	}
	return issues
}

function main() {
	const o = parseArgs(process.argv.slice(2))
	const ex = exportCommit(o.repo, o.commit, o.workdir)
	const root = o.workdir
	const TS = require(require.resolve('typescript', { paths: [o.repo] }))

	const exportList = path.join(root, 'scripts/qa-identifier-list.json')
	const listSource = o.list ? 'arg' : 'export'
	const listPath = o.list || exportList
	if (!fs.existsSync(listPath)) die(1, 'no identifier list: ' + listPath)
	const list = JSON.parse(fs.readFileSync(listPath, 'utf8'))
	const listIssues = []
	if (fs.existsSync(exportList) && sha256(exportList) !== sha256(TOOL_LIST)) listIssues.push('冻结提交内清单与检查器同目录清单字节不一致（须同版本，不得在提交中放宽清单）')
	if (!Array.isArray(list.pathGates) || list.pathGates.length === 0) listIssues.push('清单缺少 pathGates（路径门禁不得被删除）')
	const pathGates = (Array.isArray(list.pathGates) ? list.pathGates : []).map((g) => ({ id: g.id, re: new RegExp(g.pattern, g.flags || '') }))

	const { files: allFiles, symlinks } = walkAll(root)
	const { scan, skippedBinary } = selectScanFiles(root, allFiles)
	const pathHits = pathHitsOf(allFiles, pathGates)
	const gates = buildGates(list)
	const advisory = (list.advisory || []).map((a) => ({ id: a.id, pattern: a.pattern }))

	const perFile = {}
	const hitsByGate = {}
	for (const g of gates) hitsByGate[g.id] = 0
	const hitsByRoot = {}
	const filesByRoot = {}
	for (const r of ALL_ROOTS) { hitsByRoot[r] = 0; filesByRoot[r] = 0 }
	const advisoryByGate = {}
	for (const a of advisory) advisoryByGate[a.id] = 0
	let total = 0
	let commentHits = 0
	let filesWithHits = 0
	for (const rel of scan) {
		const rr = rootOf(rel)
		filesByRoot[rr] = (filesByRoot[rr] || 0) + 1
		const text = fs.readFileSync(path.join(root, rel), 'utf8')
		const { code, comments } = stripForScan(TS, rel, text)
		const r = scanText(code, gates)
		for (const id in r.hits) hitsByGate[id] += r.hits[id]
		if (r.total > 0) {
			perFile[rel] = { total: r.total, hits: Object.fromEntries(Object.entries(r.hits).filter(([, v]) => v)), samples: r.samples.slice(0, 8) }
			total += r.total
			filesWithHits++
			hitsByRoot[rr] = (hitsByRoot[rr] || 0) + r.total
		}
		for (const a of advisory) { const ar = scanText(code, [a]); advisoryByGate[a.id] += ar.total }
		commentHits += scanText(comments, gates).total
	}

	// PGP 键须显式为 "false"（craco 配置）
	const cracoPath = path.join(root, 'craco.config.js')
	const craco = fs.existsSync(cracoPath) ? fs.readFileSync(cracoPath, 'utf8') : ''
	const pgpOk = /'process\.env\.REACT_APP_PGP_IDENTITY_CREATE_ENABLED'\s*:\s*'"false"'/.test(craco)

	// 构建脚本：不含 QA 名称或 QA 开关
	const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
	const scriptIssues = []
	for (const [name, cmd] of Object.entries(pkg.scripts || {})) {
		if (/qa/i.test(name)) scriptIssues.push(name + ': 脚本名含 qa')
		if (/REACT_APP_QA_|BOOT_TRACE=true|PGP_IDENTITY_CREATE_ENABLED=true|NEW_ACCOUNT_REGISTRATION=true|BEAMIO_BUILD_VARIANT/.test(String(cmd))) scriptIssues.push(name + ': 含 QA 开关')
		if (/qa-variant|inject-qa|qa-freeze/.test(String(cmd))) scriptIssues.push(name + ': 引用 QA 脚本')
	}

	const exemptEntries = Object.entries(EXEMPT).map(([file, reason]) => {
		const abs = path.join(root, file)
		const present = fs.existsSync(abs)
		return { file, reason, present, sha256: present ? sha256(abs) : null }
	})
	const exemptIssues = exemptIssuesOf(root, allFiles)
	const scanIssues = symlinks.map((s) => s + ' 为符号链接，未被扫描')

	const pass = total === 0 && pathHits.total === 0 && pgpOk && scriptIssues.length === 0 && exemptIssues.length === 0 && listIssues.length === 0 && scanIssues.length === 0
	const report = {
		tool: { name: 'scripts/qa-freeze-check.js (checker-scope v6)', sha256: TOOL_SHA },
		list: { source: listSource, path: listPath, version: list.listVersion, sha256: sha256(listPath), toolSha256: sha256(TOOL_LIST), gateCount: gates.length, pathGateCount: pathGates.length, exportNames: list.exportNames.length },
		commit: ex.commit, tree: ex.tree,
		verdict: pass ? 'PASS' : 'FAIL',
		filesScanned: scan.length, filesByRoot, filesWithHits, totalHits: total, hitsByGate, hitsByRoot,
		pathHits: { total: pathHits.total, byRule: pathHits.byRule, files: pathHits.hits },
		commentHitsAdvisory: commentHits, advisoryByGate,
		pgp: { key: 'REACT_APP_PGP_IDENTITY_CREATE_ENABLED', explicitFalse: pgpOk },
		scripts: { issues: scriptIssues },
		exempt: { entries: exemptEntries, issues: exemptIssues },
		list_issues: listIssues,
		scanIssues,
		binarySkipped: skippedBinary,
		topFiles: Object.entries(perFile).sort((a, b) => b[1].total - a[1].total).slice(0, 60).map(([f, v]) => ({ file: f, ...v })),
	}
	if (o.out) fs.writeFileSync(o.out, JSON.stringify(report, null, 1) + '\n')
	process.stdout.write('verdict=' + report.verdict + ' commit=' + ex.commit + ' totalHits=' + total + ' pathHits=' + pathHits.total + ' files=' + scan.length + ' filesWithHits=' + filesWithHits + ' pgpExplicitFalse=' + pgpOk + ' scriptIssues=' + scriptIssues.length + ' exemptIssues=' + exemptIssues.length + ' listIssues=' + listIssues.length + ' scanIssues=' + scanIssues.length + ' binarySkipped=' + skippedBinary.length + '\n')
	process.stdout.write('hitsByRoot=' + JSON.stringify(hitsByRoot) + ' filesByRoot=' + JSON.stringify(filesByRoot) + ' pathHitsByRule=' + JSON.stringify(pathHits.byRule) + '\n')
	process.stdout.write('hitsByGate=' + JSON.stringify(hitsByGate) + '\n')
	process.exit(pass ? 0 : 1)
}

main()
