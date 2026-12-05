#!/usr/bin/env node
'use strict'
/**
 * 冻结源码 QA 检查（B1 路线，2026-12-05）。
 *
 * 输入是冻结的完整提交。用 git archive 导出到空目录，只读导出目录内的源码与清单，
 * 不读 build/、不读任何 ZIP 或网页制品（制品只核来源，不作为本检查依据）。
 *
 * 扫描范围：导出目录中 src/ 与 vendor/conet-chat-sdk/src/ 下全部非测试代码（*.ts、*.tsx、*.js、*.jsx）。
 * 注释不计门禁（单列为提示 advisory）；标识符与字符串字面量计入。
 * 门禁：清单 gates（G01–G14，G14 由清单导出名生成）命中须为 0。
 * 另检：craco 配置中 REACT_APP_PGP_IDENTITY_CREATE_ENABLED 显式为 "false"；构建脚本不含 QA 名称或 QA 开关。
 * 负控：对已知带 QA 代码的提交（标签 qa-instrumented-0.53.80）运行，须命中。
 *
 * 用法：node scripts/qa-freeze-check.js --commit <sha> --workdir <空目录> [--list <清单.json>] [--out <json>]
 * 未给 --list 时使用导出目录内的 scripts/qa-identifier-list.json。
 * 退出码：0 通过；1 未通过；2 参数或输入错误。
 * 已知限制：仅做文本层门禁，不做类型检查或运行时证明；由 AST 注释剔除与正则共同判定，不复现压缩器行为。
 */
const fs = require('fs')
const path = require('path')
const cp = require('child_process')
const crypto = require('crypto')

const DEFAULT_REPO = path.resolve(__dirname, '..')
const TOOL_SHA = sha256(__filename)

function sha256(p) { return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex') }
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

const SCAN_ROOTS = ['src', 'vendor/conet-chat-sdk/src']
const CODE = /\.(ts|tsx|js|jsx)$/
const TEST = /\.(static\.)?test\.(ts|tsx|js|jsx)$/

function listScanFiles(root) {
	const out = []
	const walk = (rel) => {
		const abs = path.join(root, rel)
		if (!fs.existsSync(abs)) return
		for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
			const r = rel + '/' + e.name
			if (e.isDirectory()) { if (e.name !== '__tests__') walk(r) }
			else if (CODE.test(e.name) && !TEST.test(e.name)) out.push(r)
		}
	}
	for (const r of SCAN_ROOTS) walk(r)
	return out.sort()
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

function main() {
	const o = parseArgs(process.argv.slice(2))
	const ex = exportCommit(o.repo, o.commit, o.workdir)
	const root = o.workdir
	const TS = require(require.resolve('typescript', { paths: [o.repo] }))

	const listPath = o.list || path.join(root, 'scripts/qa-identifier-list.json')
	if (!fs.existsSync(listPath)) die(1, 'no identifier list: ' + listPath)
	const list = JSON.parse(fs.readFileSync(listPath, 'utf8'))
	const gates = buildGates(list)
	const advisory = (list.advisory || []).map((a) => ({ id: a.id, pattern: a.pattern }))

	const files = listScanFiles(root)
	const perFile = {}
	const hitsByGate = {}
	for (const g of gates) hitsByGate[g.id] = 0
	const advisoryByGate = {}
	for (const a of advisory) advisoryByGate[a.id] = 0
	let total = 0
	let commentHits = 0
	let filesWithHits = 0
	for (const rel of files) {
		const text = fs.readFileSync(path.join(root, rel), 'utf8')
		const { code, comments } = splitCommentsAndCode(TS, rel, text)
		const r = scanText(code, gates)
		for (const id in r.hits) hitsByGate[id] += r.hits[id]
		if (r.total > 0) { perFile[rel] = { total: r.total, hits: Object.fromEntries(Object.entries(r.hits).filter(([, v]) => v)), samples: r.samples.slice(0, 8) }; total += r.total; filesWithHits++ }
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

	const pass = total === 0 && pgpOk && scriptIssues.length === 0
	const report = {
		tool: { name: 'scripts/qa-freeze-check.js (B1)', sha256: TOOL_SHA },
		list: { path: listPath, version: list.listVersion, sha256: sha256(listPath), gateCount: gates.length, exportNames: list.exportNames.length },
		commit: ex.commit, tree: ex.tree,
		verdict: pass ? 'PASS' : 'FAIL',
		filesScanned: files.length, filesWithHits, totalHits: total, hitsByGate,
		commentHitsAdvisory: commentHits, advisoryByGate,
		pgp: { key: 'REACT_APP_PGP_IDENTITY_CREATE_ENABLED', explicitFalse: pgpOk },
		scripts: { issues: scriptIssues },
		topFiles: Object.entries(perFile).sort((a, b) => b[1].total - a[1].total).slice(0, 60).map(([f, v]) => ({ file: f, ...v })),
	}
	if (o.out) fs.writeFileSync(o.out, JSON.stringify(report, null, 1) + '\n')
	process.stdout.write('verdict=' + report.verdict + ' commit=' + ex.commit + ' totalHits=' + total + ' files=' + files.length + ' filesWithHits=' + filesWithHits + ' pgpExplicitFalse=' + pgpOk + ' scriptIssues=' + scriptIssues.length + '\n')
	process.stdout.write('hitsByGate=' + JSON.stringify(hitsByGate) + '\n')
	process.exit(pass ? 0 : 1)
}

main()
