import { capsSenderFor, type CapsOwner } from './voiceCapsSender'

// r5 situation table: who sends voice_media_caps_v1 in one call (the same rows are in RECEIPT-web-r5.md).
const rows: Array<{ name: string; proto: number | undefined; nativeWebView: boolean; owner: CapsOwner; want: 'worker' | 'page' | 'none' }> = [
  { name: 'V4 browser call, Worker opted in', proto: 4, nativeWebView: false, owner: 'worker', want: 'worker' },
  { name: 'V4 browser call, opt-in still pending', proto: 4, nativeWebView: false, owner: 'pending', want: 'worker' },
  { name: 'V4 browser call, Worker refused opt-in (old path)', proto: 4, nativeWebView: false, owner: 'page', want: 'page' },
  { name: 'V3 (proto 3) call', proto: 3, nativeWebView: false, owner: 'pending', want: 'page' },
  { name: 'V3 call, owner worker is ignored', proto: 3, nativeWebView: false, owner: 'worker', want: 'page' },
  { name: 'no proto yet', proto: undefined, nativeWebView: false, owner: 'pending', want: 'page' },
  { name: 'native shell webview, V4', proto: 4, nativeWebView: true, owner: 'worker', want: 'none' },
  { name: 'native shell webview, V3', proto: 3, nativeWebView: true, owner: 'pending', want: 'none' },
]

describe('r5 caps sender table', () => {
  test.each(rows)('$name -> $want', ({ proto, nativeWebView, owner, want }) => {
    expect(capsSenderFor({ proto, nativeWebView, owner })).toBe(want)
  })
})
