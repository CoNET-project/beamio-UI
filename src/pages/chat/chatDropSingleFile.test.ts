// Regression cases for the two-line drop fix in chat.tsx (inferDroppedDirectoryNames, sanitizeDroppedChatFiles).
// The helpers are read from chat.tsx at test time and transpiled here; no product export is added.
import * as fs from 'fs'
import * as path from 'path'
import * as ts from 'typescript'

function loadChatDropHelpers(seeds: string[]): Record<string, (...args: any[]) => any> {
	const src = fs.readFileSync(path.join(__dirname, 'chat.tsx'), 'utf8')
	const sf = ts.createSourceFile('chat.tsx', src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
	const decls = new Map<string, ts.Statement>()
	for (const st of sf.statements) {
		if (ts.isFunctionDeclaration(st) && st.name) {
			decls.set(st.name.text, st)
		} else if (ts.isVariableStatement(st)) {
			for (const d of st.declarationList.declarations) {
				if (ts.isIdentifier(d.name)) decls.set(d.name.text, st)
			}
		}
	}
	const needed = new Set<ts.Statement>()
	const seen = new Set<string>()
	const queue = [...seeds]
	while (queue.length) {
		const name = queue.shift() as string
		const st = decls.get(name)
		if (!st || seen.has(name)) continue
		seen.add(name)
		needed.add(st)
		const visit = (node: ts.Node): void => {
			if (ts.isIdentifier(node) && decls.has(node.text)) queue.push(node.text)
			ts.forEachChild(node, visit)
		}
		visit(st)
	}
	const body = sf.statements
		.filter(st => needed.has(st))
		.map(st => src.slice(st.getStart(sf), st.end))
		.join('\n')
	const wrapped = `function __loadChatDropHelpers() {\n${body}\nreturn { ${seeds.join(', ')} }\n}`
	const js = ts.transpileModule(wrapped, {
		compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
	}).outputText
	const load = new Function(`${js}\nreturn __loadChatDropHelpers`)() as () => Record<string, (...args: any[]) => any>
	return load()
}

const helpers = loadChatDropHelpers([
	'sanitizeDroppedChatFiles',
	'inferDroppedDirectoryNames',
	'folderNameFromDroppedFiles',
])
const sanitize = helpers.sanitizeDroppedChatFiles as (files: File[], directoryNames?: Set<string>) => File[]
const inferNames = helpers.inferDroppedDirectoryNames as (files: File[], extra?: Set<string>) => Set<string>
const folderName = helpers.folderNameFromDroppedFiles as (files: File[]) => string | null

// rel === undefined: no webkitRelativePath property (FileList origin); '' or a path: explicit value.
function file(name: string, body: string, rel?: string): File {
	const f = new File([body], name)
	if (rel !== undefined) Object.defineProperty(f, 'webkitRelativePath', { value: rel, configurable: true })
	return f
}

// Assertions compare file names, so a failure prints the names instead of crashing the matcher on File objects.
const namesOf = (files: File[]): string[] => files.map(f => f.name)

describe('chat drop: single top-level file is kept once', () => {
	test('FileList file without relative path survives sanitize exactly once', () => {
		const photo = file('clip.mp4', 'video-bytes')
		const out = sanitize([photo])
		expect(out.filter(f => f === photo)).toHaveLength(1)
		expect(out).toHaveLength(1)
	})

	test('FileList file with empty relative path is not treated as junk', () => {
		const photo = file('clip.mp4', 'video-bytes', '')
		expect(namesOf(sanitize([photo]))).toEqual(['clip.mp4'])
	})

	test('entry top-level file (relative path = name, no slash) is kept', () => {
		const note = file('note.txt', 'hello', 'note.txt')
		expect(namesOf(sanitize([note]))).toEqual(['note.txt'])
		expect(inferNames([note]).has('note.txt')).toBe(false)
	})
})

describe('chat drop: real directories keep their behaviour', () => {
	test('files under a directory are kept and the directory is inferred', () => {
		const a = file('a.txt', '1', 'dir/a.txt')
		const b = file('b.txt', '2', 'dir/b.txt')
		const stub = file('dir', '', '')
		const outNames = namesOf(sanitize([a, b, stub]))
		expect(outNames).toContain('a.txt')
		expect(outNames).toContain('b.txt')
		expect(outNames).not.toContain('dir')
		expect(inferNames([a, b]).has('dir')).toBe(true)
	})

	test('folder hint path is unchanged', () => {
		const a = file('a.txt', '1', 'dir/a.txt')
		const b = file('b.txt', '2', 'dir/b.txt')
		expect(folderName([a, b])).toBe('dir')
	})
})

describe('chat drop: junk names are still filtered', () => {
	test('.DS_Store and ._ files at top level and inside a directory are removed', () => {
		const ok = file('ok.txt', '1', 'dir/ok.txt')
		const topDs = file('.DS_Store', 'x', '')
		const topAppleDouble = file('._photo.png', 'x', '')
		const innerDs = file('.DS_Store', 'x', 'dir/.DS_Store')
		const innerAppleDouble = file('._b.txt', 'x', 'dir/._b.txt')
		const out = sanitize([ok, topDs, topAppleDouble, innerDs, innerAppleDouble])
		expect(namesOf(out)).toEqual(['ok.txt'])
	})
})

describe('chat drop: 0-byte top-level file keeps its existing handling', () => {
	test('0-byte top-level file is still dropped as a directory stub', () => {
		const empty = file('empty.txt', '', '')
		expect(namesOf(sanitize([empty]))).toEqual([])
	})
})
