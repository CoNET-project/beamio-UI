import { keccak_256 } from '@noble/hashes/sha3'
import { requestNativeAck } from '../services/nativeChatRouteRegister'
import { zipSync } from 'fflate'
import { runChatMediaTask } from './mediaFragment'
import { PDF_BLOB_TYPE, imageBlobType, isRasterImageType, videoBlobType } from './attachmentBlobType'
import { fetchAndDecryptFragment } from '../services/chatMediaWorkerBridge'
import { ethers } from 'ethers'

export const FILE_MESSAGE_TYPE = 'file_message_v1' as const
export const FILE_CHUNK_BYTES = 512 * 1024
export const FILE_MAX_DATA_URL_CHARS = 240 * 1024 * 1024
const IPFS_API = 'https://ipfs.conet.network/api'
const FILE_DIRECT_UPLOAD_MAX_DATA_URL_CHARS = 48 * 1024 * 1024

export type ChatFileEntry = {
	name: string
	sizeBytes: number
}

export type ChatFileMessageManifest = {
	type: typeof FILE_MESSAGE_TYPE
	fragmentHash: string
	key: string
	iv: string
	name: string
	count: number
	sizeBytes: number
	files: ChatFileEntry[]
	/** Media attachments keep their preview inside the encrypted fragment. */
	mediaKind?: 'video' | 'image' | 'pdf'
	previewName?: string
	mime?: string
	/** Intrinsic media dimensions captured before upload for layout reservation. */
	width?: number
	height?: number
	/** Multiple files and folder selections are delivered as one ZIP bundle. */
	isArchive?: boolean
	archiveName?: string
}

const bytesToBase64 = (bytes: Uint8Array): string => {
	let binary = ''
	for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
	return btoa(binary)
}

export async function encryptChatFiles(files: File[], displayName?: string, preview?: Blob, dimensions?: { width: number; height: number }): Promise<{
	dataUrl: string
	manifest: Omit<ChatFileMessageManifest, 'fragmentHash'>
}> {
	if (!files.length) throw new Error('Choose at least one file.')
	const entries: Record<string, Uint8Array> = {}
	const metadata: ChatFileEntry[] = []
	let totalBytes = 0
	for (const file of files) {
		const name = (file.webkitRelativePath || file.name || 'file').replace(/^\/+/, '')
		if (!name || name.includes('..')) throw new Error('A file name is not safe to send.')
		let bytes: Uint8Array
		try {
			bytes = new Uint8Array(await file.arrayBuffer())
		} catch (error) {
			const notFound = (error instanceof DOMException && error.name === 'NotFoundError')
				|| (error instanceof Error && /could not be found at the time an operation was processed/i.test(error.message))
			if (notFound) continue
			throw error
		}
		entries[name] = bytes
		metadata.push({ name, sizeBytes: bytes.byteLength })
		totalBytes += bytes.byteLength
	}
	// The page maps this to the folder or file text (pages/chat/chatFileReadError.ts); the name must match NO_READABLE_CONTENT_NAME.
	if (!metadata.length) throw Object.assign(new Error('No readable file content'), { name: 'ChatFileNoReadableContent' })
	const previewName = preview ? `.${metadata[0]?.name || 'video'}.preview.jpg` : undefined
	const hasFolderPath = files.some(file => Boolean(file.webkitRelativePath && file.webkitRelativePath.includes('/')))
	const isArchive = files.length > 1 || hasFolderPath
	if (preview && previewName) {
		try {
			entries[previewName] = new Uint8Array(await preview.arrayBuffer())
		} catch (error) {
			const notFound = (error instanceof DOMException && error.name === 'NotFoundError')
				|| (error instanceof Error && /could not be found at the time an operation was processed/i.test(error.message))
			if (!notFound) throw error
		}
	}
	const zipped = zipSync(entries, { level: 6 })
	const keyBytes = crypto.getRandomValues(new Uint8Array(32))
	const ivBytes = crypto.getRandomValues(new Uint8Array(12))
	const key = await crypto.subtle.importKey('raw', keyBytes, 'AES-GCM', false, ['encrypt'])
	const encrypted = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: ivBytes }, key, zipped))
	const dataUrl = `data:application/octet-stream;base64,${bytesToBase64(encrypted)}`
	if (dataUrl.length > FILE_MAX_DATA_URL_CHARS) {
		throw new Error('These files are too large to upload safely. Please choose fewer or smaller files.')
	}
	return {
		dataUrl,
		manifest: {
			type: FILE_MESSAGE_TYPE,
			key: bytesToBase64(keyBytes),
			iv: bytesToBase64(ivBytes),
			name: displayName || metadata[0]?.name || 'Files',
			count: metadata.length,
			sizeBytes: totalBytes,
			files: metadata,
			...(files.length === 1 && !isArchive && files[0]?.type.startsWith('image/')
				? { mediaKind: 'image' as const, mime: files[0].type, ...dimensions }
				: files.length === 1 && !isArchive && (
					files[0]?.type === 'application/pdf'
					|| files[0]?.name.toLowerCase().endsWith('.pdf')
				)
					? { mediaKind: 'pdf' as const, mime: files[0].type || 'application/pdf' }
					: files.length === 1 && !isArchive && files[0]?.type.startsWith('video/')
						? { mediaKind: 'video' as const, mime: files[0].type, ...dimensions }
						: {}),
			...(previewName ? { previewName } : {}),
			...(isArchive
				? {
						isArchive: true,
						archiveName: `${displayName || (hasFolderPath ? 'Folder' : 'Files')}.zip`,
					}
				: {}),
		},
	}
}

export async function uploadEncryptedChatFileDataUrl(
	privateKey: string,
	dataUrl: string,
	onProgress?: (fraction: number) => void,
	signal?: AbortSignal,
): Promise<string> {
	const wallet = new ethers.Wallet(privateKey)
	const fragmentHash = ethers.keccak256(ethers.toUtf8Bytes(dataUrl))
	const signMessage = await wallet.signMessage(wallet.address)
	const payloadBytes = new TextEncoder().encode(dataUrl)
	const totalSize = payloadBytes.length
	const statusParams = new URLSearchParams({ hash: fragmentHash, wallet: wallet.address, signMessage })
	const statusResponse = await fetch(`${IPFS_API}/storageFragmentChunkStatus?${statusParams}`, { signal })
	const status = await statusResponse.json().catch(() => null) as { ok?: boolean; complete?: boolean; received?: number; totalSize?: number | null; error?: string } | null
	const directUpload = async (): Promise<string> => {
		if (dataUrl.length > FILE_DIRECT_UPLOAD_MAX_DATA_URL_CHARS) {
			throw new Error(status?.error || `File upload status failed (${statusResponse.status})`)
		}
		const directResponse = await fetch(`${IPFS_API}/storageFragment`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ wallet: wallet.address, signMessage, image: dataUrl }),
			signal,
		})
		const directBody = await directResponse.json().catch(() => null) as { error?: string } | null
		if (!directResponse.ok || directBody?.error) {
			throw new Error(directBody?.error || `File direct upload failed (${directResponse.status})`)
		}
		onProgress?.(1)
		return fragmentHash
	}
	if (!statusResponse.ok || !status?.ok) {
		if (statusResponse.status >= 500) return directUpload()
		throw new Error(status?.error || `File upload status failed (${statusResponse.status})`)
	}
	if (status.complete) { onProgress?.(1); return fragmentHash }
	if (status.totalSize != null && status.totalSize !== totalSize) throw new Error('File upload resume conflict. Please choose the files again.')
	let offset = Math.min(Math.max(0, status.received ?? 0), totalSize)
	while (offset < totalSize) {
		if (signal?.aborted) throw new DOMException('Upload cancelled', 'AbortError')
		const chunk = payloadBytes.subarray(offset, Math.min(offset + FILE_CHUNK_BYTES, totalSize))
		const form = new FormData()
		form.append('wallet', wallet.address)
		form.append('signMessage', signMessage)
		form.append('hash', fragmentHash)
		form.append('totalSize', String(totalSize))
		form.append('offset', String(offset))
		form.append('chunk', new Blob([chunk]), 'file-fragment.chunk')
		const response = await fetch(`${IPFS_API}/storageFragmentChunk`, { method: 'POST', body: form, signal })
		const result = await response.json().catch(() => null) as { ok?: boolean; received?: number; error?: string } | null
		if (!response.ok || !result?.ok) {
			if (response.status >= 500 && dataUrl.length <= FILE_DIRECT_UPLOAD_MAX_DATA_URL_CHARS) {
				return directUpload()
			}
			throw new Error(result?.error || `File upload failed (${response.status})`)
		}
		offset = Math.min(Number(result.received ?? offset + chunk.length), totalSize)
		onProgress?.(totalSize ? offset / totalSize : 1)
	}
	return fragmentHash
}

/** A picture whose declared type is not a listed picture type is shown as an ordinary file. */
export function chatFileManifestForDisplay(manifest: ChatFileMessageManifest): ChatFileMessageManifest {
	if (manifest.mediaKind !== 'image' || !manifest.mime || isRasterImageType(manifest.mime)) return manifest
	return { ...manifest, mediaKind: undefined, mime: undefined }
}

export async function decryptChatFileManifest(manifest: ChatFileMessageManifest, signal?: AbortSignal): Promise<Map<string, Blob>> {
	// Queued with voice downloads; decode, decrypt and unzip run in the chat
	// media worker (a video archive is tens of MB).
	const fragment = await runChatMediaTask(() => fetchAndDecryptFragment(
		`${IPFS_API}/getFragment?hash=${encodeURIComponent(manifest.fragmentHash)}`,
		{ signal },
		manifest.key,
		manifest.iv,
		true,
		'File attachment is unavailable.',
	), signal)
	if (fragment.kind !== 'files') throw new Error('File attachment is unavailable.')
	const files = fragment.files
	const result = new Map<string, Blob>()
	for (const entry of manifest.files) {
		const bytes = files[entry.name]
		if (bytes) {
			const mime = manifest.mediaKind === 'video'
				? videoBlobType(manifest.mime)
				: manifest.mediaKind === 'pdf'
					? PDF_BLOB_TYPE
					: 'application/octet-stream'
			result.set(entry.name, new Blob([bytes], { type: mime }))
		}
	}
	if (manifest.previewName) {
		const previewBytes = files[manifest.previewName]
		if (previewBytes) {
			const previewMime = manifest.mediaKind === 'image' ? imageBlobType(manifest.mime) : 'image/jpeg'
			result.set(manifest.previewName, new Blob([previewBytes], { type: previewMime }))
		}
	}
	return result
}

export async function createChatFileArchive(
	files: Map<string, Blob>,
	manifest: ChatFileMessageManifest,
): Promise<Blob> {
	const entries: Record<string, Uint8Array> = {}
	for (const entry of manifest.files) {
		const blob = files.get(entry.name)
		if (blob) entries[entry.name] = new Uint8Array(await blob.arrayBuffer())
	}
	return new Blob([zipSync(entries, { level: 6 })], { type: 'application/zip' })
}

export async function uploadShellImage(owner:string, peer:string, dataUrl:string, current:()=>boolean, signal:AbortSignal, progress:(p:number)=>void):Promise<string>{
 const PREFIX='data:application/octet-stream;base64,'
 const CHUNK=32768
 const MAX_TOTAL=FILE_MAX_DATA_URL_CHARS
 const STEP_MS=30000
 const FINISH_MS=120000
 const ADDR=/^0x[0-9a-f]{40}$/
 type Ack={kind?:unknown; payload?:{type?:unknown; ok?:unknown; result?:{received?:unknown; fragmentHash?:unknown}}}
 type Result={received?:unknown; fragmentHash?:unknown}
 const ownerKey=owner.toLowerCase()
 const peerKey=peer.toLowerCase()
 if(typeof dataUrl!=='string'||!dataUrl.startsWith(PREFIX)||!/^[\x20-\x7e]+$/.test(dataUrl)||!ADDR.test(ownerKey)||!ADDR.test(peerKey)) throw new Error('invalid_input')
 const total=dataUrl.length
 if(total<=PREFIX.length||total>MAX_TOTAL) throw new Error('invalid_input')
 const hasher = keccak_256.create()
 for(let i=0;i<total;i+=CHUNK) hasher.update(dataUrl.slice(i,i+CHUNK))
 const digest=ethers.hexlify(hasher.digest())
 const uploadId=crypto.randomUUID().replace(/-/g,'').toLowerCase()
 const guard=()=>{ if(signal.aborted||!current()) throw new Error('cancelled') }
 const flat=(op:string)=>({type:'chatImageUpload',op,uploadId,owner:ownerKey,peer:peerKey,total,digest})
 const send=async(body:Record<string,unknown>,timeoutMs:number):Promise<Result>=>{
  const ack=await requestNativeAck(body,timeoutMs) as Ack
  guard()
  const payload=ack?.payload
  if(ack?.kind!=='payload'||!payload||payload.type!=='ack'||payload.ok!==true||!payload.result) throw new Error('upload_failed')
  return payload.result
 }
 let started=false
 let finished=false
 let sent=0
 let cancelled=false
 const cancel=()=>{
  if(!started||finished||cancelled) return
  cancelled=true
  void requestNativeAck(flat('cancel'),STEP_MS).catch(()=>undefined)
 }
 signal.addEventListener('abort',cancel,{once:true})
 try{
  guard()
  started=true
  let r=await send(flat('begin'),STEP_MS)
  if(r.received!==0) throw new Error('upload_failed')
  progress(0)
  while(sent<total){
   guard()
   const end=Math.min(total,sent+CHUNK)
   r=await send({...flat('chunk'),offset:sent,data:btoa(dataUrl.slice(sent,end))},STEP_MS)
   if(r.received!==end) throw new Error('upload_failed')
   sent=end
   progress(0.95*sent/total)
  }
  guard()
  r=await send(flat('finish'),FINISH_MS)
  if(r.received!==total||r.fragmentHash!==digest) throw new Error('upload_failed')
  finished=true
  progress(1)
  return digest
 }catch(e){
  cancel()
  throw e
 }finally{
  signal.removeEventListener('abort',cancel)
 }
}

/** The kinds chat.fileUpload.v1 accepts. Decided from the plaintext MIME type before encryption. */
export type ShellFileKind = 'pdf' | 'video' | 'voice'

/** application/pdf is a pdf and video/* is a video; any other type is not this command and keeps the page path. A voice message is never decided here: its kind is given by the voice send (chat.voiceUpload.v1). */
export function shellFileKindOf(file: { type: string }): ShellFileKind | null {
	if (file.type === 'application/pdf') return 'pdf'
	if (file.type.startsWith('video/')) return 'video'
	return null
}

/**
 * chat.fileUpload.v1: one chat PDF or video, sent to the shell as chatFileUpload with its kind. The shell signs
 * inside the SDK with its own account key, so no private key is read on the page. The wire follows uploadShellImage
 * (begin, chunk, finish, cancel; owner and peer; total and digest). Only a finish whose fragmentHash equals the
 * digest resolves; failure, cancellation and a changed session reject and never resolve to a hash.
 */
/**
 * The shell's voice channel holds one task at a time. Voice uploads therefore queue here, in the order they were started:
 * the next one begins only after the previous one has finished, failed or been cancelled. A queued upload that is cancelled,
 * or whose session, account or lock has changed when its turn comes, sends no begin. pdf and video are not queued.
 */
let voiceUploadQueue:Promise<void>=Promise.resolve()

export function uploadShellFile(owner:string, peer:string, kind:ShellFileKind, dataUrl:string, current:()=>boolean, signal:AbortSignal, progress:(p:number)=>void):Promise<string>{
 if(kind!=='voice') return uploadShellFileNow(owner, peer, kind, dataUrl, current, signal, progress)
 const ahead=voiceUploadQueue
 let leave:()=>void=()=>undefined
 voiceUploadQueue=new Promise<void>(resolve=>{ leave=resolve })
 return new Promise<string>((resolve,reject)=>{
  const onAbort=()=>reject(new Error('cancelled'))
  if(signal.aborted) onAbort()
  else signal.addEventListener('abort',onAbort,{once:true})
  void ahead.then(async()=>{
   signal.removeEventListener('abort',onAbort)
   try{
    if(signal.aborted||!current()) throw new Error('cancelled')
    resolve(await uploadShellFileNow(owner, peer, kind, dataUrl, current, signal, progress))
   }catch(error){
    reject(error)
   }finally{
    leave()
   }
  })
 })
}

async function uploadShellFileNow(owner:string, peer:string, kind:ShellFileKind, dataUrl:string, current:()=>boolean, signal:AbortSignal, progress:(p:number)=>void):Promise<string>{
 const PREFIX='data:application/octet-stream;base64,'
 const CHUNK=32768
 const MAX_TOTAL=FILE_MAX_DATA_URL_CHARS
 const STEP_MS=30000
 const FINISH_MS=120000
 const ADDR=/^0x[0-9a-f]{40}$/
 type Ack={kind?:unknown; payload?:{type?:unknown; ok?:unknown; result?:{received?:unknown; fragmentHash?:unknown}}}
 type Result={received?:unknown; fragmentHash?:unknown}
 const ownerKey=owner.toLowerCase()
 const peerKey=peer.toLowerCase()
 if(kind!=='pdf'&&kind!=='video'&&kind!=='voice') throw new Error('invalid_input')
 if(typeof dataUrl!=='string'||!dataUrl.startsWith(PREFIX)||!/^[\x20-\x7e]+$/.test(dataUrl)||!ADDR.test(ownerKey)||!ADDR.test(peerKey)) throw new Error('invalid_input')
 const total=dataUrl.length
 if(total<=PREFIX.length||total>MAX_TOTAL) throw new Error('invalid_input')
 const hasher = keccak_256.create()
 for(let i=0;i<total;i+=CHUNK) hasher.update(dataUrl.slice(i,i+CHUNK))
 const digest=ethers.hexlify(hasher.digest())
 const uploadId=crypto.randomUUID().replace(/-/g,'').toLowerCase()
 const guard=()=>{ if(signal.aborted||!current()) throw new Error('cancelled') }
 const flat=(op:string)=>({type:'chatFileUpload',op,uploadId,owner:ownerKey,peer:peerKey,kind,total,digest})
 const send=async(body:Record<string,unknown>,timeoutMs:number):Promise<Result>=>{
  const ack=await requestNativeAck(body,timeoutMs) as Ack
  guard()
  const payload=ack?.payload
  if(ack?.kind!=='payload'||!payload||payload.type!=='ack'||payload.ok!==true||!payload.result) throw new Error('upload_failed')
  return payload.result
 }
 let started=false
 let finished=false
 let sent=0
 let cancelled=false
 const cancel=()=>{
  if(!started||finished||cancelled) return
  cancelled=true
  void requestNativeAck(flat('cancel'),STEP_MS).catch(()=>undefined)
 }
 signal.addEventListener('abort',cancel,{once:true})
 try{
  guard()
  started=true
  let r=await send(flat('begin'),STEP_MS)
  if(r.received!==0) throw new Error('upload_failed')
  progress(0)
  while(sent<total){
   guard()
   const end=Math.min(total,sent+CHUNK)
   r=await send({...flat('chunk'),offset:sent,data:btoa(dataUrl.slice(sent,end))},STEP_MS)
   if(r.received!==end) throw new Error('upload_failed')
   sent=end
   progress(0.95*sent/total)
  }
  guard()
  r=await send(flat('finish'),FINISH_MS)
  if(r.received!==total||r.fragmentHash!==digest) throw new Error('upload_failed')
  finished=true
  progress(1)
  return digest
 }catch(e){
  cancel()
  throw e
 }finally{
  signal.removeEventListener('abort',cancel)
 }
}
