// Home.tsx

import { shellChatBlockedText } from '@/services/shellChatCapability'
import { bunitBalanceView, type BUnitBalanceView } from '@/services/bunitBalanceRead'
import { profileSyncPending } from '@/services/pendingServerSync'
import { useEffect, useRef, useState, useMemo, useCallback, type SyntheticEvent, type TouchEvent } from "react"
import { useScrollCapsuleOpacity } from "@/hooks/useScrollCapsuleOpacity"
import { useReliableTapHandler, RELIABLE_TAP_BUTTON_CLASS } from '@/utils/reliableTap'
import { createPortal } from 'react-dom';
import { IpfsImg } from '@/components/IpfsImg';
import { useDaemonContext } from "@/providers/DaemonProvider"
import {formatAmountReadable, formatWithThousands, onWalletEvent, emitWalletEvent, getUserInfoLookup, getOracle, parseOracleToCurrencyData} from '@/services/beamio'
import { refreshAppDaemonNow } from '@/services/appDaemonWorkerBridge'
import { formatDigitalAssetDisplay } from '@/utils/formatDigitalAssetDisplay'
import base_icon from '@/components/assets/base-logo.png'
import { beamioWalletAccent } from '@/utils/beamioWalletAccent'
import { CoNET_Data, setCoNET_Data } from '../../utils/globals'
import { deviceCachedBeamioTagFor, homeAccountName, homeDisplayLabel, keepExistingAccountName } from '../../utils/accountNameGuard'
import { closeReservedExternalWindow, fetchJsonSync, isCashTreesNativeWebView, openCoinbaseCheckoutUrl, reserveExternalBrowserWindow, type InAppBrowserClosedDetail } from '@/utils/cashTreesNativeNfc'
import type { LucideIcon } from "lucide-react"
import { useLocation, useNavigate } from "react-router-dom"
import { createOrGetWallet, storeSystemData, postBeamio} from "@/services/beamio"
import BeamioAlphaHowItWorks from './BeamioAlphaHowItWorks'
import BeamioNavBack from '@/components/Setting/BeamioNavBack'
import BeamioLearnHowItWorksCard from './BeamioLearnHowItWorksCard'
import BeamioAlphaDropConfirm from './BeamioAlphaDropConfirm'
import BeamioTestBalanceDetailsCard from './BeamioTestBalanceDetailsCard'
import {motion, AnimatePresence } from "framer-motion"
import { Settings, Check, ArrowDownCircle, PlusCircle , X, Zap, Shield, ShieldCheck, Clock, Sparkles, Wallet, Circle, RefreshCw, BadgeCheck, Send, QrCode, Store, Radio, CreditCard, Loader2, Copy, Star, Key, Home as HomeHardwareIcon, Ban, ChevronRight, ChevronLeft, ArrowDownToLine, ArrowRightLeft, AlertTriangle, Gift, Crown, Lock, Delete, ArrowUp }
	from "lucide-react"
import OnrampOfframpGuide from './OnrampOfframpGuide'
import BeamioSearch from './BeamioSearch'
import CoinbaseRamps from '@/components/Setting/CoinbaseRamps'
import BeamioAddUSDCFlow from '@/components/addUSDC/BeamioAddUSDCFlow'
import EoaUsdcStripePanel from '@/components/addUSDC/EoaUsdcStripePanel'
import { resolveStripeDepositEoa } from '@/utils/eoaUsdcStripe'
import usdcIcon from '@/components/assets/usdc.png'
import baseIcon from '@/components/assets/base-logo.png'
import conetTokenIcon from './assets/conet-token.svg'
import spendToEarnNetworkArt from './assets/spend-to-earn-network.jpg'
import senPhoCafeStoreCardBg from '@/components/assets/senPhoCafeStoreCardBg.png'
import luminaRoastersStoreCardBg from '@/components/assets/luminaRoastersStoreCardBg.png'
import PayScreen from '@/pages/Pay/send'
import ActiveCouponsScreen from '@/pages/Home/ActiveCouponsScreen'
import RedeemVoucherScreen from '@/pages/Home/RedeemVoucherScreen'
import { buildRedeemVoucherHistoryPath } from '@/pages/Home/redeemVoucherPath'
import { resolveSigningPrivateKeyArmor } from '@/utils/resolveSigningPrivateKeyArmor'
import { useIdentityEntryDisabled } from '@/hooks/useIdentityEntryDisabled'
import ShellChatUnavailableNotice from '@/components/ShellChatUnavailableNotice'

import { ethers } from 'ethers'
import { QRCodeCanvas } from 'qrcode.react'
import { conetDepinProvider } from '@/utils/constants'
import {
	getMyAssets,
	getMyAssetsAggregated,
	getBUnitBalanceOnConet,
	isCardExcludedFromDisplay,
} from '@/services/BeamioCard'
import ActiveHistoryPannelNew from '@/pages/History/components/activeHistoryPannelNew'
import { MyBrandsFullScreenDrawer } from '@/pages/Brands/MyBrandsFullScreenDrawer'
import {
	buildMyBrandLatestEventMsByCard,
	formatMyBrandBalanceLine,
	sortMyBrandCardsForList,
} from '@/pages/Brands/MyBrandsListSection'
import { RECENT_ACTIVITY_PREVIEW_COUNT } from '@/pages/History/recentActivityIndexerMerge'
import { rewardPointsTotal } from '@/utils/myBrandsFeedState'
import BeamioContactProfilePreview from './BeamioContactProfilePreview'
import {BeamioBetaAccess} from './components/BeamioBetaAccess'
import {TransactionsItemDetail} from '@/pages/History/TransactionsItemDetail'
import BeamioPayMe from '@/pages/Pay/BeamioPayMe'
import FuelView from './FuelView'
import MerchantAssetGiftSheet, { type MerchantGiftCardOption } from './MerchantAssetGiftSheet'
import ReceiveFundsPanel from '@/components/ReceiveFundsPanel'
import { encodeOpenContainerRelayQrPayload, readContainerNonceFromAAStorage, signAAtoEOA_USDC_with_BeamioContainerMainRelayedOpenOnConet, type OpenContainerRelayPayload } from '@/services/AAaccount'
import { ensureConetAaForProfileAndPersist } from '@/utils/ensureConetAa'
import { tu } from '@/locale/beamioLocale'
import ShellSyncNotice from '@/components/Home/ShellSyncNotice'
import { HomeLanguageSelector } from './HomeLanguageSelector'
import { runColdStartHomeHandoffOnce, useHomeHandoffView } from '@/services/homeBridgeHandoff'
import { runFirstHomeSyncOnce, startFirstHomeLoop } from '@/services/coldStartSync'
import { startupRetryDelayMs } from '@/services/startupRetryPolicy'
import HomeBridgeHandoffNotice from './HomeBridgeHandoffNotice'
import {
	CoinbaseCMark,
	ReceiveWalletClusterMark,
	ReceiveWalletRowIcon,
	VisaMastercardMark,
} from './FundDepositMethodIcons'
import { useMerchantCardDatabase } from '@/providers/MerchantCardDatabaseProvider'
import { pickMerchantCardListIconUrl, pickMerchantCardListTitle } from '@/utils/merchantCardDatabase'
import {
	discoverMixCssColorWithBlack,
	discoverMixCssColorWithWhite,
	discoverParseCssRgb,
	parseDiscoverMerchantBrandColor,
} from '@/utils/discoverMerchantPromotions'
import { pickNonFactoryMerchantAssetUrl } from '@/utils/isFactoryDefaultMerchantAssetUrl'
import {
	type ReceiveWalletAppRow,
	buildReceiveEoaQrUri,
	isReceiveFromWalletNativeShell,
	nativeReceiveWalletPickerRows,
	openReceiveWalletApp,
	parseReceiveUsdcAmount6,
	subscribeReceiveWalletApps,
} from '@/utils/receiveFromWalletApps'
import {
	type ReceiveUsdc3009Auth,
	submitReceiveUsdc3009,
	subscribeReceiveUsdcAuth,
	subscribeReceiveUsdcTx,
} from '@/utils/receiveUsdc3009'
import {
	COINBASE_ONRAMP_DEFAULT_AMOUNT,
	COINBASE_ONRAMP_DEFAULT_PAY_METHOD,
	loadCoinbaseOnrampLastAmount,
	loadCoinbaseOnrampLastPayMethod,
	normalizeCoinbaseOnrampAmount,
	saveCoinbaseOnrampLastAmount,
	saveCoinbaseOnrampLastPayMethod,
	type CoinbaseOnrampPayMethod,
	type CoinbaseOnrampStatus,
} from '@/utils/coinbaseOnrampLastAmountLocalCache'
import {
	COINBASE_WEBVIEW_CLOSE_GRACE_MS,
	clearCoinbaseOnrampWaitingSession,
	loadCoinbaseOnrampWaitingSession,
	markCoinbaseOnrampWebViewClosed,
	resolveCoinbaseOnrampWaitingBootstrap,
	saveCoinbaseOnrampWaitingSession,
	type CoinbaseOnrampWaitingSession,
} from '@/utils/coinbaseOnrampWaitingSession'
import {
	readBaseUsdcBalance6,
	waitForBaseUsdcArrival,
} from '@/utils/baseUsdcArrivalWatch'
import {
	BeamioCircularBackButton,
} from '@/components/BeamioCircularBackButton'

const getImg = (avatarSeed: string|undefined) => `https://api.dicebear.com/8.x/fun-emoji/svg?seed=${encodeURIComponent(avatarSeed||'@Beamio').toString()}`
const fmtAddr = (a = '') => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : '—')

/** Mobile home CTAs: single-tap reliability (pairs with App.tsx touch-gesture guard). */
const HOME_TOUCH_BUTTON_CLASS = RELIABLE_TAP_BUTTON_CLASS

type CoinbaseAmountPadKey = '0' | '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9' | '.' | 'back'

const COINBASE_AMOUNT_PAD_KEYS: CoinbaseAmountPadKey[] = [
	'1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0', 'back',
]

function applyCoinbaseAmountPadKey(current: string, key: CoinbaseAmountPadKey): string {
	if (key === 'back') return current.slice(0, -1)
	if (key === '.') {
		if (!current) return '0.'
		if (current.includes('.')) return current
		return `${current}.`
	}
	const next = !current || current === '0' ? key : `${current}${key}`
	const [intPart, frac] = next.split('.')
	if (intPart.length > 9) return current
	if (frac !== undefined && frac.length > 2) return current
	return next
}

function applyCoinbaseOnrampCheckoutUrl(
	onrampUrl: string,
	amountHuman: string,
	payMethod: CoinbaseOnrampPayMethod,
): string {
	try {
		const u = new URL(onrampUrl)
		u.searchParams.set('defaultAsset', 'USDC')
		u.searchParams.set('defaultNetwork', 'base')
		u.searchParams.set('fiatCurrency', 'USD')
		if (payMethod === 'card') {
			u.searchParams.set('defaultExperience', 'buy')
			u.searchParams.set('defaultPaymentMethod', 'CARD')
			u.searchParams.set('presetFiatAmount', amountHuman)
			u.searchParams.delete('presetCryptoAmount')
		} else {
			u.searchParams.set('defaultExperience', 'send')
			u.searchParams.set('defaultPaymentMethod', 'CRYPTO_ACCOUNT')
			u.searchParams.set('presetCryptoAmount', amountHuman)
			u.searchParams.delete('presetFiatAmount')
		}
		return u.toString()
	} catch {
		const join = onrampUrl.includes('?') ? '&' : '?'
		const extras =
			payMethod === 'card'
				? `presetFiatAmount=${encodeURIComponent(amountHuman)}&defaultPaymentMethod=CARD&defaultExperience=buy`
				: `presetCryptoAmount=${encodeURIComponent(amountHuman)}&defaultPaymentMethod=CRYPTO_ACCOUNT&defaultExperience=send`
		return `${onrampUrl}${join}${extras}&defaultAsset=USDC&defaultNetwork=base&fiatCurrency=USD`
	}
}

const formatMoney = (n: number) =>
		n.toLocaleString("en-US", { minimumFractionDigits: 3, maximumFractionDigits: 3 })

/** CAD 展示用 whole.frac，与 DaemonProvider computeHomeTotalPowerCad 一致 */
function cadPartsFromNumber(n: number): { whole: string; frac: string } {
	const [whole, frac = '00'] = Math.max(0, n).toFixed(2).split('.')
	return { whole, frac }
}

/** Open Relay QR：与 signAAtoEOA `deadlineSeconds` 一致，用于进度条比例 */
const PAY_RELAY_QR_TTL_SECONDS = 300

function formatPayRelayCountdown(secondsLeft: number): string {
	if (secondsLeft <= 0) return '0:00'
	const m = Math.floor(secondsLeft / 60)
	const s = secondsLeft % 60
	return `${m}:${s.toString().padStart(2, '0')}`
}



/**
 * 与 MainActivity.parseSunParamsFromNdefUrl 一致：从 NDEF URL 的 query 取 e/c/m。
 * 用于原生已传 `ndefUri` 但 `detail.sun` 缺失/序列化异常时的回退解析。
 */
function parseSunEcmFromNdefUrl(urlStr: string | undefined): { e: string; c: string; m: string } | null {
	if (!urlStr || typeof urlStr !== 'string') return null
	const trimmed = urlStr.trim()
	if (!trimmed) return null
	try {
		const u = new URL(trimmed)
		const e = u.searchParams.get('e')?.trim() ?? ''
		const c = u.searchParams.get('c')?.trim() ?? ''
		const m = u.searchParams.get('m')?.trim() ?? ''
		if (e.length !== 64 || c.length !== 6 || m.length !== 16) return null
		if (!/^[0-9a-fA-F]+$/.test(e) || !/^[0-9a-fA-F]+$/.test(c) || !/^[0-9a-fA-F]+$/.test(m)) return null
		const el = e.toLowerCase()
		const cl = c.toLowerCase()
		const ml = m.toLowerCase()
		if (el.split('').every((ch) => ch === '0') && cl.split('').every((ch) => ch === '0') && ml.split('').every((ch) => ch === '0')) {
			return null
		}
		return { e, c, m }
	} catch {
		return null
	}
}

/** POS 仅写入模板（e/c/m 全 0）时尚无可用 SUN，与链上/服务端一致应拒绝 link。 */
function isTemplateOnlySunNdefUrl(urlStr: string | undefined): boolean {
	if (!urlStr || typeof urlStr !== 'string') return false
	try {
		const u = new URL(urlStr.trim())
		const e = u.searchParams.get('e')?.trim() ?? ''
		const c = u.searchParams.get('c')?.trim() ?? ''
		const m = u.searchParams.get('m')?.trim() ?? ''
		if (e.length !== 64 || c.length !== 6 || m.length !== 16) return false
		if (!/^[0-9a-fA-F]+$/.test(e) || !/^[0-9a-fA-F]+$/.test(c) || !/^[0-9a-fA-F]+$/.test(m)) return false
		return (
			e.toLowerCase().split('').every((ch) => ch === '0') &&
			c.toLowerCase().split('').every((ch) => ch === '0') &&
			m.toLowerCase().split('').every((ch) => ch === '0')
		)
	} catch {
		return false
	}
}

type HomeStoreCardRow = {
	id: string
	name: string
	type: string
	color: string
	borderColor: string
	iconColor: string
	bgColor: string
	icon: LucideIcon
	balanceCad: number
	/** Full-bleed card artwork (bundled asset URL); text sits in a frosted panel. */
	backgroundImage?: string
}

/** Bundled Sen Pho artwork URL — also used when card state omits `backgroundImage`. */
const SEN_PHO_STORE_CARD_ART_URL: string = senPhoCafeStoreCardBg

/** Bundled Lumina Roasters artwork URL — also used when card state omits `backgroundImage`. */
const LUMINA_STORE_CARD_ART_URL: string = luminaRoastersStoreCardBg

const INITIAL_HOME_STORE_CARDS: HomeStoreCardRow[] = [
	{ id: 'senpho', name: 'Sen Pho + Cafe', type: 'Black Card', color: 'from-[#1562f0] to-[#0e4cbb]', borderColor: 'border-[#0e4cbb]/50', iconColor: 'text-blue-100', bgColor: 'bg-[#1562f0]/25', icon: Star, balanceCad: 50.0, backgroundImage: SEN_PHO_STORE_CARD_ART_URL },
	{ id: 'lumina', name: 'Lumina Roasters', type: 'Green Card', color: 'from-amber-900 to-stone-900', borderColor: 'border-amber-950/50', iconColor: 'text-amber-200', bgColor: 'bg-amber-950/30', icon: CreditCard, balanceCad: 10.0, backgroundImage: LUMINA_STORE_CARD_ART_URL },
]

type StoreCardArtTone = 'light' | 'dark' | 'opaque'

const storeCardArtToneCache = new Map<string, StoreCardArtTone>()

/** Transparent artwork: light ink needs a dark brand field, dark ink a light one. */
async function readStoreCardArtTone(src: string): Promise<StoreCardArtTone> {
	const cached = storeCardArtToneCache.get(src)
	if (cached) return cached
	let result: StoreCardArtTone = 'opaque'
	try {
		const res = await fetch(src)
		if (!res.ok) return result
		const blob = await res.blob()
		if (blob.type === 'image/jpeg' || blob.type === 'image/jpg') {
			storeCardArtToneCache.set(src, result)
			return result
		}
		const bitmap = await createImageBitmap(blob)
		const size = 24
		const canvas = document.createElement('canvas')
		canvas.width = size
		canvas.height = size
		const ctx = canvas.getContext('2d', { willReadFrequently: true })
		if (!ctx) {
			bitmap.close()
			return result
		}
		ctx.clearRect(0, 0, size, size)
		ctx.drawImage(bitmap, 0, 0, size, size)
		bitmap.close()
		const data = ctx.getImageData(0, 0, size, size).data
		let transparent = 0
		let ink = 0
		let lumSum = 0
		const total = size * size
		for (let i = 0; i < data.length; i += 4) {
			const alpha = data[i + 3]
			if (alpha < 240) transparent += 1
			if (alpha < 24) continue
			const lum = (0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]) / 255
			const weight = alpha / 255
			lumSum += lum * weight
			ink += weight
		}
		if (transparent / total >= 0.08) {
			const average = ink > 0.02 ? lumSum / ink : 1
			result = average >= 0.62 ? 'light' : 'dark'
		}
	} catch {
		result = 'opaque'
	}
	storeCardArtToneCache.set(src, result)
	return result
}

function useStoreCardArtTone(src: string | null | undefined): StoreCardArtTone | null {
	const [tone, setTone] = useState<StoreCardArtTone | null>(() => (src ? storeCardArtToneCache.get(src) ?? null : null))
	useEffect(() => {
		if (!src) {
			setTone(null)
			return
		}
		const cached = storeCardArtToneCache.get(src)
		if (cached) {
			setTone(cached)
			return
		}
		let cancelled = false
		void readStoreCardArtTone(src).then((next) => {
			if (!cancelled) setTone(next)
		})
		return () => {
			cancelled = true
		}
	}, [src])
	return tone
}

function storeCardBrandBackdrop(brand: string, tone: StoreCardArtTone | null): string | null {
	if (tone !== 'light' && tone !== 'dark') return null
	if (tone === 'light') return discoverMixCssColorWithBlack(brand, 0.58) ?? '#1e293b'
	return discoverMixCssColorWithWhite(brand, 0.82) ?? '#e8eef8'
}

/** Bottom scrim: dark brand tint (not pure black) so logo stays branded while text stays readable. */
function storeCardBrandScrimGradient(brand: string): string {
	const darkBrand = discoverMixCssColorWithBlack(brand, 0.52) ?? brand
	const rgb = discoverParseCssRgb(darkBrand) ?? discoverParseCssRgb(brand)
	if (!rgb) return 'linear-gradient(180deg, transparent 30%, rgba(0,0,0,.64))'
	return `linear-gradient(180deg, transparent 30%, rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0.78))`
}

function HomeStoreBrandCard({
	photo,
	brandColor,
	title,
	balanceLine,
	ptLine,
	onOpen,
}: {
	photo: string | null
	brandColor: string
	title: string
	balanceLine: string
	ptLine: string
	onOpen: () => void
}) {
	const tone = useStoreCardArtTone(photo)
	const backdrop = storeCardBrandBackdrop(brandColor, tone)
	const scrim = storeCardBrandScrimGradient(brandColor)
	return (
		<button
			type="button"
			onClick={onOpen}
			className="relative flex h-[164px] w-[116px] shrink-0 flex-col justify-end overflow-hidden rounded-[14px] p-3 text-left text-white"
		>
			{backdrop ? <div className="absolute inset-0" style={{ backgroundColor: backdrop }} aria-hidden /> : null}
			{photo ? (
				<IpfsImg
					src={photo}
					alt=""
					className={
						backdrop
							? 'absolute inset-0 h-full w-full object-contain p-3'
							: 'absolute inset-0 h-full w-full object-cover'
					}
				/>
			) : (
				<div className="absolute inset-0 bg-gradient-to-br from-[#07552d] to-[#86a638]" aria-hidden />
			)}
			<div className="absolute inset-0" style={{ background: scrim }} aria-hidden />
			<div className="relative z-[1] [text-shadow:0_1px_2px_rgba(0,0,0,0.9),0_0_8px_rgba(0,0,0,0.65)]">
				<p className="mb-3 line-clamp-2 text-[13px] font-extrabold leading-tight">{title}</p>
				<p className="mt-[5px] flex items-center gap-1 text-[11px]">
					<Wallet className="h-3 w-3 shrink-0" strokeWidth={2.2} aria-hidden />
					<span className="truncate">{balanceLine}</span>
				</p>
				<p className="mt-[5px] flex items-center gap-1 text-[11px] text-[#ffd34d]">
					<Crown className="h-3 w-3 shrink-0" strokeWidth={2.2} aria-hidden />
					<span className="truncate">{ptLine}</span>
				</p>
			</div>
		</button>
	)
}

function HomeHeroQrRings() {
	return (
		<div
			className="pointer-events-none absolute left-1/2 top-1/2 z-0 h-[392px] w-[392px] -translate-x-1/2 -translate-y-1/2 scale-50 rounded-full"
			style={{
				background:
					'repeating-radial-gradient(circle at center, rgba(255,255,255,0) 0px, rgba(255,255,255,0) 27px, rgba(255,255,255,0.38) 28px, rgba(255,255,255,0.60) 29px, rgba(80,165,255,0.10) 31px, rgba(80,165,255,0) 56px)',
				filter: 'drop-shadow(0 0 22px rgba(72, 161, 255, 0.18))',
			}}
			aria-hidden
		/>
	)
}

/** Copy fields are i18n keys under `ui.`; read with `tu()` at render time. */
type HomeOfferPanel = {
	id: string
	art: string
	titleKey: string
	accentKey: string
	bodyKey: string
	/** Keys for the two tags drawn in the art; overlaid to replace the baked-in words. */
	featureKeys: [string, string]
	ctaKey: string
}

/** Add another object to show another swipeable home offer. */
const HOME_OFFER_PANELS: HomeOfferPanel[] = [
	{
		id: 'spend-to-earn',
		art: spendToEarnNetworkArt,
		titleKey: 'home_offer_spend_earn_title',
		accentKey: 'home_offer_spend_earn_accent',
		bodyKey: 'home_offer_spend_earn_body',
		featureKeys: ['home_offer_spend_earn_feature_merchants', 'home_offer_spend_earn_feature_cross_store'],
		ctaKey: 'home_offer_explore_offers',
	},
]

function retryHomeOfferArtWithAlternateBase(event: SyntheticEvent<HTMLImageElement>): void {
	const image = event.currentTarget
	if (image.dataset.alternateBaseTried === 'true') {
		image.style.display = 'none'
		return
	}

	const source = image.currentSrc || image.src
	const url = new URL(source, window.location.origin)
	const alternatePath = url.pathname.startsWith('/app/')
		? url.pathname.slice('/app'.length)
		: `/app${url.pathname.startsWith('/') ? '' : '/'}${url.pathname}`

	image.dataset.alternateBaseTried = 'true'
	image.src = `${alternatePath}${url.search}${url.hash}`
}

const HOME_DUMMY_QR_VALUE = 'https://beamio.ca/'
const HOME_DUMMY_QR_SIZE = 220
/** Center modules cleared for the lock. Stays under the level-H recovery budget. */
const HOME_DUMMY_QR_CLEARANCE = 72
const HOME_DUMMY_QR_CLEARANCE_PIXEL =
	'data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw=='

function HomeDecorativeQrMark({
	activateProps,
}: {
	activateProps?: {
		onClick: () => void
		onTouchEnd: (event: TouchEvent<HTMLButtonElement>) => void
	}
}) {
	const interactive = Boolean(activateProps)
	return (
		<div
			className="relative mx-auto aspect-square w-full rounded-lg border-4 border-white bg-white"
			aria-hidden={!interactive}
		>
			<QRCodeCanvas
				value={HOME_DUMMY_QR_VALUE}
				size={HOME_DUMMY_QR_SIZE}
				level="H"
				includeMargin={false}
				bgColor="#ffffff"
				fgColor="#1a2744"
				className="pointer-events-none !block !h-full !w-full !max-h-full !max-w-full"
				style={{ width: '100%', height: '100%' }}
				imageSettings={{
					src: HOME_DUMMY_QR_CLEARANCE_PIXEL,
					width: HOME_DUMMY_QR_CLEARANCE,
					height: HOME_DUMMY_QR_CLEARANCE,
					excavate: true,
				}}
			/>
			{/* Center circle only: ink-red lock @ 50% + ring = tappable QR affordance */}
			{interactive ? (
				<button
					type="button"
					data-touch-priority="1"
					{...activateProps}
					className={`absolute left-1/2 top-1/2 z-[1] grid aspect-square w-[42%] max-w-14 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border-2 border-[#8B1A2B]/50 bg-white text-[#8B1A2B]/50 shadow-[0_0_0_4px_#fff] ${HOME_TOUCH_BUTTON_CLASS}`}
					aria-label="Generate your secure QR code"
				>
					<Lock className="h-[42%] w-[42%] min-h-4 min-w-4" strokeWidth={2.4} aria-hidden />
				</button>
			) : (
				<span
					className="pointer-events-none absolute left-1/2 top-1/2 z-[1] grid aspect-square w-[42%] max-w-14 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border-2 border-[#8B1A2B]/50 bg-white text-[#8B1A2B]/50 shadow-[0_0_0_4px_#fff]"
					aria-hidden
				>
					<Lock className="h-[42%] w-[42%] min-h-4 min-w-4" strokeWidth={2.4} />
				</span>
			)}
		</div>
	)
}

/** CashTrees 大卡 points（程序卡）；Base USDC 读 Worker 6s daemon，勿在页面 balanceOf */
const APP_LOGO_SRC = `${process.env.PUBLIC_URL ?? ''}/logo192.png`

async function loadCashTreesPointsSnapshot(profile: Parameters<typeof getMyAssets>[0]): Promise<{
	points0: string
	pointsCurrency: string
}> {
	const res = await getMyAssetsAggregated(profile)
	return {
		points0: res?.points ?? '0',
		pointsCurrency: res?.cardCurrency ?? 'CAD',
	}
}

type AddCashSheetMode = 'methods' | 'store_qr' | 'stripe' | 'coinbase' | 'topup_store'

type HomeProps = {
}

const Home = (_props: HomeProps) => {
	// Option A: in a shell without the chat capability the coupon list is not shown.
	const identityEntryDisabled = useIdentityEntryDisabled()
	const { setDarkModle, profiles,
		power, setProfiles, setBeamio, setPaymentLink, setSecureCode,  secureCode, ignoreUrl, setMyAddress, myAddress, beamio, setCurrencyData,
		setPayTag, setSendToMemo, listenningProcess, setListenningProcess, usdcbalance, setPaymentLinkCode,
		currencyData, setRedeemCode, setPayMePayment, setAllNodes, setGossip, gossip, setCharts, charts, setShowFooter, scanData, setScanData,
		myBrandCards, myBrandCardDetails,
		recentActivityNoAaItems,
		aaAccountUsdcBalance, refreshRecentActivityNoAa, conetWalletBalances,
		conetAaWalletBalances,
	} = useDaemonContext()
	const { resolveName, resolveImage, registerCardAddresses } = useMerchantCardDatabase()
	const navigate = useNavigate()
	const location = useLocation()
	const homeHandoff = useHomeHandoffView()

	// home-bridge-deferred-sdk: first actual /home entry hands mnemonic to shell (once per JS process).
	// Browser → no-op. Revisit with no pending → skip. Failure keeps pending for retry.
	// C20 (decision 12): after Path A has decided, the first /home entry of this process also syncs the page mnemonic (runFirstHomeSyncOnce).
	// An unknown page read is asked again on the start-up schedule while this page stays on /home.
	useEffect(() => {
		if (location.pathname !== '/') return
		// C21 (review point 2): the loop is cancelled by this cleanup; a run that answers after the cancel schedules nothing and runs nothing
		return startFirstHomeLoop({
			awaitPathA: () => runColdStartHomeHandoffOnce(),
			// a browser has no shell to sync to: nothing is asked again there
			run: () => (isCashTreesNativeWebView() ? runFirstHomeSyncOnce() : Promise.resolve('skip' as const)),
			delayFor: (attempt) => startupRetryDelayMs(attempt),
			schedule: (fn, ms) => window.setTimeout(fn, ms),
			clear: (handle) => window.clearTimeout(handle as number),
		})
	}, [location.pathname, homeHandoff.generation])

	useEffect(() => {
		const addrs = myBrandCards.map((c) => c.cardAddress).filter(Boolean)
		if (addrs.length) registerCardAddresses(addrs)
	}, [myBrandCards, registerCardAddresses])

	  const [settingsOpen, setSettingsOpen] = useState<''|'BeamioBetaAccess'|'支付'>('')
	
	const [avatarName, setAvatarName] = useState('')
	const [processing, setProcessing] = useState(false)
	const [showGetFaucet, setShowGetFaucet] = useState<'Faucet'|'finished'|'sameIP'>('Faucet')
	const [show200OK, setShow200OK] = useState(false)
	const [showLinkPay, setShowLinkPay] = useState(false)
	const [code, setCode] = useState('')
	const [amt, setAmt] = useState('')
	const [recipient, setRecipient] = useState('')
	const [claimLoading, setClaimLoading] = useState(false)
	const [currency, setCurrency] = useState<ICurrency>('USD')
	const [language, setLanguage] = useState<ILanguage>('en')
	const [userPreviewItem, setUserPreviewItem] = useState<searchResult|null>()
	const [openSearch, setOpenSearch]= useState(false)
	const [reflash, setReflash] = useState(false)
	const [itemTx, setItemtx] = useState<TransferHistork>()
	const [ccsaAssets, setCcsaAssets] = useState<Awaited<ReturnType<typeof getMyAssetsAggregated>> | null>(null)
	const [bUnitBalance, setBUnitBalance] = useState<BUnitBalanceView>(null)
	const [offerPanelIndex, setOfferPanelIndex] = useState(0)



	const [activeItems, setActiveItems] = useState<TransferHistork[]>([])

	const [showAlphaHowItWorks, setShowAlphaHowItWorks] = useState<'BeamioAlphaHowItWorks'|'BeamioLearnHowItWorksCard'|'支付'|'TransactionsItemDetail'|
		''|'BeamioAlphaDropConfirm'|'BeamioTestBalance'|'OnrampOfframpGuide'|'搜索'|'BeamioContactProfilePreview'|'CoinbaseRamps'|'PayMe'>('')
	const [showPayMeSheet, setShowPayMeSheet] = useState(false)
	const [showMerchantGiftSheet, setShowMerchantGiftSheet] = useState(false)
	/** Sync LS hydrate so Coinbase return remount shows waiting overlay on first paint (no /HOME flash). */
	const [coinbaseWaitingBoot] = useState<CoinbaseOnrampWaitingSession | null>(() =>
		resolveCoinbaseOnrampWaitingBootstrap(profiles?.[0]?.keyID || myAddress || null),
	)
	/** Home Pay/Receive 底栏（对齐 renderAction Pay|Receive 交互） */
	const [showPayReceiveSheet, setShowPayReceiveSheet] = useState(() => Boolean(coinbaseWaitingBoot))
	const [payReceiveView, setPayReceiveView] = useState<'fund' | 'tabs' | 'qr' | 'wallets' | 'wallet-amount' | 'coinbase'>(
		'fund',
	)
	const [payReceiveQrMode, setPayReceiveQrMode] = useState<'pay' | 'receive'>('receive')
	const [receiveWalletCopied, setReceiveWalletCopied] = useState(false)
	const [installedReceiveWallets, setInstalledReceiveWallets] = useState<ReceiveWalletAppRow[]>([])
	const [receiveWalletsLooking, setReceiveWalletsLooking] = useState(false)
	const [openingReceiveWalletId, setOpeningReceiveWalletId] = useState<string | null>(null)
	const [receiveWalletOpenError, setReceiveWalletOpenError] = useState('')
	const [selectedReceiveWallet, setSelectedReceiveWallet] = useState<ReceiveWalletAppRow | null>(null)
	const [receiveEoaQrFlow, setReceiveEoaQrFlow] = useState(false)
	const [receiveWalletAmount, setReceiveWalletAmount] = useState(COINBASE_ONRAMP_DEFAULT_AMOUNT)
	const [receiveWalletTransferStatus, setReceiveWalletTransferStatus] = useState<
		'idle' | 'signing' | 'waiting' | 'success' | 'error' | 'canceled'
	>('idle')
	const [receiveWalletStatusError, setReceiveWalletStatusError] = useState('')
	const [receiveWalletNewBalance, setReceiveWalletNewBalance] = useState('')
	const receiveWalletAbortRef = useRef<AbortController | null>(null)
	const [coinbaseOnrampAmount, setCoinbaseOnrampAmount] = useState(
		() => coinbaseWaitingBoot?.amountHuman ?? COINBASE_ONRAMP_DEFAULT_AMOUNT,
	)
	const [coinbaseOnrampLastAmount, setCoinbaseOnrampLastAmount] = useState(
		() => coinbaseWaitingBoot?.amountHuman ?? COINBASE_ONRAMP_DEFAULT_AMOUNT,
	)
	const [coinbaseOnrampPayMethod, setCoinbaseOnrampPayMethod] = useState<CoinbaseOnrampPayMethod>(
		() => coinbaseWaitingBoot?.payMethod ?? COINBASE_ONRAMP_DEFAULT_PAY_METHOD,
	)
	const [coinbaseOnrampPayMethodPickerOpen, setCoinbaseOnrampPayMethodPickerOpen] = useState(false)
	const [coinbaseOnrampError, setCoinbaseOnrampError] = useState('')
	const [coinbaseOnrampOpening, setCoinbaseOnrampOpening] = useState(false)
	const [coinbaseOnrampCheckoutUrl, setCoinbaseOnrampCheckoutUrl] = useState(
		() => coinbaseWaitingBoot?.checkoutUrl || '',
	)
	const [coinbaseOnrampStatus, setCoinbaseOnrampStatus] = useState<CoinbaseOnrampStatus>(() =>
		coinbaseWaitingBoot ? 'waiting' : 'idle',
	)
	const [coinbaseOnrampStatusError, setCoinbaseOnrampStatusError] = useState('')
	const [coinbaseOnrampNewBalance, setCoinbaseOnrampNewBalance] = useState('')
	const coinbaseOnrampAbortRef = useRef<AbortController | null>(null)
	/** Post–WebView-Back grace timer: fail waiting UI if no USDC within {@link COINBASE_WEBVIEW_CLOSE_GRACE_MS}. */
	const coinbaseWebViewCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
	/** True when waiting was aborted because the post-close grace elapsed (not user Cancel). */
	const coinbaseWebViewCloseFailRef = useRef(false)
	const coinbaseOnrampStatusRef = useRef(coinbaseOnrampStatus)
	useEffect(() => {
		coinbaseOnrampStatusRef.current = coinbaseOnrampStatus
	}, [coinbaseOnrampStatus])
	/** Pay 模式：与 MyWalletDashboardNew AA relay QR 同源（OpenContainer relay 签名 JSON） */
	const [payRelayQRPayload, setPayRelayQRPayload] = useState<OpenContainerRelayPayload | null>(null)
	const [payRelayQRLoading, setPayRelayQRLoading] = useState(false)
	const [payRelaySecondsLeft, setPayRelaySecondsLeft] = useState(0)
	/** Scan to Pay：按可视高度收缩 QR，面板高度随内容收紧，避免内部滚动条 / 整块上下拖动感 */
	const [paySheetQrSize, setPaySheetQrSize] = useState(256)
	const [showAddCashSheet, setShowAddCashSheet] = useState(false)
	const [addCashOpenedAsStripe, setAddCashOpenedAsStripe] = useState(false)
	const [showFuelView, setShowFuelView] = useState(false)
	/** Coinbase：methods 内进入后展示 BeamioAddUSDCFlow */
	const [showAddUsdcInSheet, setShowAddUsdcInSheet] = useState(false)
	const coinbaseHandoffRef = useRef<Window | null>(null)
	const closePayReceiveSheetRef = useRef<() => void>(() => {})
	const [addCashMode, setAddCashMode] = useState<AddCashSheetMode>('methods')
	const [addCashAmountCad, setAddCashAmountCad] = useState('')
	const [topUpStore, setTopUpStore] = useState<HomeStoreCardRow>(() => INITIAL_HOME_STORE_CARDS[0]!)
	const [isSelectingTopUpStore, setIsSelectingTopUpStore] = useState(false)
	const [addCashWalletCopied, setAddCashWalletCopied] = useState(false)
	/** Top Up：链上 BeamioOracle 报价，1 USDC 可换多少 CAD（与 TenKeyInput cad/usdc 换算一致：CAD×USDC） */
	const [topUpOracleCadPerUsdc, setTopUpOracleCadPerUsdc] = useState<number | null>(null)
	const [topUpOracleLoading, setTopUpOracleLoading] = useState(false)
	const [topUpOracleError, setTopUpOracleError] = useState(false)
	const [topUpRateRefreshStatus, setTopUpRateRefreshStatus] = useState<'idle' | 'loading' | 'success' | 'error'>('idle')
	const [showMyBrandsDrawer, setShowMyBrandsDrawer] = useState(false)
	const [aaAddrCopied, setAaAddrCopied] = useState(false)
	/** 首页 CashTrees 大卡：程序卡 points；Base USDC 用 Worker 6s daemon */
	const [cashTreesWalletSnapshot, setCashTreesWalletSnapshot] = useState<{
		points0: string
		pointsCurrency: string
	} | null>(null)
	/** CashTrees 卡点击：EOA / AA USDC + 基础设施卡 token #0（points） */
	const [showCashTreesBalanceDetails, setShowCashTreesBalanceDetails] = useState(false)
	const [cashTreesBalanceLoading, setCashTreesBalanceLoading] = useState(false)
	const [cashTreesBalanceError, setCashTreesBalanceError] = useState<string | null>(null)
	const [cashTreesSheetEoaUsdc, setCashTreesSheetEoaUsdc] = useState<string | null>(null)
	const [cashTreesSheetAaUsdc, setCashTreesSheetAaUsdc] = useState<string | null>(null)
	const [cashTreesSheetPoints0, setCashTreesSheetPoints0] = useState<string | null>(null)
	const [activateGiftVoucherScreen, setActivateGiftVoucherScreen] = useState<'' | 'activeCoupons' | 'redeemVoucher'>('')
	const [homeStoreCards, setHomeStoreCards] = useState<HomeStoreCardRow[]>(INITIAL_HOME_STORE_CARDS)
	const [selectedHomeStoreCard, setSelectedHomeStoreCard] = useState<HomeStoreCardRow | null>(null)
	const {
		onScroll: onCapsuleScroll,
		setRef: setScrollRef,
		setLayerRef: setCapsuleLayerRef,
		resyncLayerPointerEvents,
	} = useScrollCapsuleOpacity(!openSearch)

	/** 链上 / 本地已存在与 EOA 不同的 Smart Account 地址时视为已激活 AA */
	const hasAAWallet = useMemo(() => {
		const aa = profiles?.[0]?.aaAccount
		if (!aa || typeof aa !== 'string' || aa.length < 4) return false
		const eoa = (profiles?.[0]?.keyID || '').toLowerCase()
		return aa.toLowerCase() !== eoa
	}, [profiles?.[0]?.aaAccount, profiles?.[0]?.keyID])

	const myBrandLatestEventMsByCard = useMemo(
		() => buildMyBrandLatestEventMsByCard(recentActivityNoAaItems),
		[recentActivityNoAaItems],
	)

	const myBrandCardsPreview = useMemo(
		() =>
			sortMyBrandCardsForList(
				myBrandCards.filter((c) => !isCardExcludedFromDisplay(c.cardAddress)),
				myBrandCardDetails,
				myBrandLatestEventMsByCard,
			).slice(0, 5),
		[myBrandCards, myBrandCardDetails, myBrandLatestEventMsByCard],
	)

	useEffect(() => {
		const addrs = myBrandCards.map((c) => c.cardAddress).filter(Boolean)
		if (addrs.length) registerCardAddresses(addrs)
	}, [myBrandCards, registerCardAddresses])

	const receiveWalletEoa = useMemo(() => {
		const raw = profiles?.[0]?.keyID?.trim() ?? ''
		if (!raw || !ethers.isAddress(raw)) return ''
		try {
			return ethers.getAddress(raw)
		} catch {
			return ''
		}
	}, [profiles?.[0]?.keyID])

	useEffect(() => {
		if (!receiveWalletEoa) return
		const last = loadCoinbaseOnrampLastAmount(receiveWalletEoa)
		setCoinbaseOnrampLastAmount(last)
		setCoinbaseOnrampAmount((prev) => {
			if (prev && prev !== COINBASE_ONRAMP_DEFAULT_AMOUNT) return prev
			return last
		})
	}, [receiveWalletEoa])

	const receiveWalletEoaAccent = beamioWalletAccent('eoa')
	const receiveQrUri = useMemo(() => {
		const parsed = parseReceiveUsdcAmount6(receiveWalletAmount.replace(/\.$/, ''))
		return buildReceiveEoaQrUri(receiveWalletEoa, parsed.ok ? parsed.amount6 : undefined)
	}, [receiveWalletAmount, receiveWalletEoa])

	useEffect(() => {
		if (!showPayReceiveSheet || payReceiveView !== 'wallets') return
		setReceiveWalletsLooking(true)
		const inShell = isReceiveFromWalletNativeShell()
		const unsub = subscribeReceiveWalletApps((rows) => {
			setInstalledReceiveWallets(rows)
			if (rows.length > 0 || inShell) setReceiveWalletsLooking(false)
		})
		const settleTimer = window.setTimeout(() => setReceiveWalletsLooking(false), inShell ? 2600 : 1800)
		return () => {
			unsub()
			window.clearTimeout(settleTimer)
			setReceiveWalletsLooking(false)
		}
	}, [showPayReceiveSheet, payReceiveView])

	const receiveWalletVisibleRows = useMemo(() => {
		if (isReceiveFromWalletNativeShell()) {
			return nativeReceiveWalletPickerRows(installedReceiveWallets)
		}
		return installedReceiveWallets
	}, [installedReceiveWallets])

	useEffect(() => {
		if (!activateGiftVoucherScreen) return
		setShowFooter(false)
		return () => setShowFooter(true)
	}, [activateGiftVoucherScreen, setShowFooter])

	const avatarUrl = `https://api.dicebear.com/8.x/fun-emoji/svg?seed=${encodeURIComponent(
		avatarName
	)}`


	const getAccountData = (bo: beamio) => {
		if (!bo) return
		setCurrency(bo.currency)
		setLanguage(bo.language)
	}

	const storee = async () => {
		const temp = CoNET_Data
		if (!temp || !profiles ) {
			return
		}

		// No local copy and no readable record: nothing is written (a failed read is not "no record").
		const localBeamio = temp?.beamio
		const read = localBeamio ? undefined : await getUserInfoLookup(profiles[0].keyID)
		if (!localBeamio && read?.status !== 'ok') return
		const bo: beamio = localBeamio ?? (read as { status: 'ok'; info: beamio }).info
		bo.isUSDCFaucet = true
		setBeamio ({...bo})
		temp.beamio = bo
		setCoNET_Data(temp)
		storeSystemData()

	}

	const reflashProcess = async () => {
		if (reflash) return
		const profile: profile = profiles?.[0]
		if (!profile) return
		setReflash(true)

		await refreshAppDaemonNow('wallet')
		getMyAssetsAggregated(profile)
			.then(setCcsaAssets)
			.catch(() => setCcsaAssets(null))
		loadCashTreesPointsSnapshot(profile)
			.then(setCashTreesWalletSnapshot)
			.catch(() =>
				setCashTreesWalletSnapshot({
					points0: '0',
					pointsCurrency: 'CAD',
				})
			)
		getBUnitBalanceOnConet(profile.keyID)
			.then((read) => setBUnitBalance(bunitBalanceView(read)))
			.catch(() => setBUnitBalance('unavailable'))
		setReflash(false)
	}

	const handleSaveAvatar = async (curr: ICurrency) => {
		if (!CoNET_Data||!beamio ) return
		
		const tmpData = CoNET_Data
		
		const profile: profile = tmpData.profiles[0]
		const bo = beamio
		bo.currency = curr
		const serverSync = await postBeamio(bo, profile.privateKeyArmor)
		if (profileSyncPending(profile.keyID, serverSync)) console.warn('[profile] server sync pending: queued for a re-send')

		tmpData.beamio = bo
		setCoNET_Data(tmpData)
		
		await storeSystemData()
		setBeamio({...bo})

	}

	const init = async () => {
		const temp = CoNET_Data
		if (!temp || !profiles?.length) {
			return
		}
		const profile: profile = profiles[0]
		if (!profile) return
		// AA 地址检测与落盘由 DaemonProvider 全局喂料 runNoAaWalletFeedTick 负责（与 EOA-only Recent Activity 同轨）
		reflashProcess()
		// No local copy and no readable record: nothing is written (a failed read is not "no record").
		const localBeamio = temp?.beamio
		const read = localBeamio ? undefined : await getUserInfoLookup(profile.keyID)
		if (!localBeamio && read?.status !== 'ok') return
		const bo: beamio = localBeamio ?? (read as { status: 'ok'; info: beamio }).info

		if (!bo) return

		bo.initialLoading = true
		
		
		if (bo.isUSDCFaucet) {
			setShowGetFaucet('finished')
		} else {
			setShowGetFaucet('Faucet')
		}
		
		const serverSync = await postBeamio(bo, profile.privateKeyArmor)
		if (profileSyncPending(profile.keyID, serverSync)) console.warn('[profile] server sync pending: queued for a re-send')
		// A failed server call must not blank an existing account name (keepExistingAccountName).
		bo.accountName = keepExistingAccountName(temp.beamio?.accountName, bo.accountName) ?? bo.accountName
		setDarkModle(bo.darkTheme)
		setBeamio ({...bo})
		temp.beamio = bo
		getAccountData(bo)
		setCoNET_Data(temp)
		storeSystemData()
		
		
		setMyAddress (profile.keyID)
		
		
		if (ignoreUrl) {
			return
		}
		//checkUrl(window.location.href)
  	}

  	const firStartRef = useRef<boolean>(false)




  	useEffect(() => {
		setShowFooter(true)
		if (firStartRef.current) {
			return
		}
		
		firStartRef.current = true
		init()

				// 只在挂载时注册一次
		// const off = onWalletEvent("scan:url", (url: string) => {
		// 	if (/^0x/i.test(url)) {
		// 		setPaymentLink({code: '', note: '', address: url, amount: ''})
				
		// 		setSendToMemo(url)
		// 		navigate('/Pay')
		// 		return 
		// 	}
		// 	checkUrl(url)
		// })
				// 卸载时把监听取消，避免旧实例继续吃事件
		// return => {
		// 	if (typeof off === 'function') off()
		// }

  	}, [])

	/** profiles 可用时刷新 B-Unit 余额（init 可能早于 profiles 加载完成） */
	useEffect(() => {
		if (profiles?.length && profiles[0]?.keyID) {
			reflashProcess()
		}
	}, [profiles?.length, profiles?.[0]?.keyID, profiles?.[0]?.aaAccount])



	/** 常见币种相对 USD 的 fallback 汇率（1 USD = X 该币种），用于 currencyData 未加载时 */
	const FALLBACK_RATES: Record<string, number> = { USD: 1, CAD: 1.35, JPY: 150, EUR: 0.92, CNY: 7.2, HKD: 7.8, TWD: 31, SGD: 1.35 }

	/**
	 * @returns 1 USDC ≈ X {currency}
	 */
	function fxRateUSDCToCurrency(currency: ICurrency): number {
		const usdcToUSD = (currencyData.USDC ?? 1) || 1
		if (currency === 'USD') return usdcToUSD
		const raw = (currencyData as Record<string, number>)[currency] ?? FALLBACK_RATES[currency] ?? 1
		const rate = usdcToUSD * (raw || (FALLBACK_RATES[currency] ?? 1))
		return rate > 0 ? rate : (FALLBACK_RATES[currency] ?? 1)
	}

	// /home 的 "Beamio Balance" 与 /myWallet 对齐：Base-USDC + CoNET-USDC（均为 EOA 主钱包）
	const homeWalletUsdcTotal = useMemo(() => {
		const baseUsdc = Math.max(0, Number(usdcbalance) || 0)
		const conetUsdc = Math.max(0, Number(conetWalletBalances?.usdc) || 0)
		return baseUsdc + conetUsdc
	}, [usdcbalance, conetWalletBalances?.usdc])

	function formatFiat() {
		// 1 USDC ≈ X {currency}
		const rate = fxRateUSDCToCurrency(currency)

		// 目标币种金额
		const v = currency === 'USDC' ? homeWalletUsdcTotal : homeWalletUsdcTotal * rate

		switch (currency) {
			case 'EUR': {
				// 欧元
				return `€ ${formatWithThousands(v, 2)}`
			}

			case 'TWD': {
				// 新台币（更通用写法）
				return `NT$ ${formatWithThousands(v, 2)}`
			}

			case 'SGD': {
				return `SG$ ${formatWithThousands(v, 2)}`
			}

			case 'HKD': {
				return `HK$ ${formatWithThousands(v, 2)}`
			}

			case 'JPY':
				// 日元无小数
				return `JP¥ ${formatWithThousands(v, 0)}`

			case 'CNY':
				// 人民币
				return `RMB¥ ${formatWithThousands(v, 2)}`

			case 'CAD':
				return `CA$ ${formatWithThousands(v, 2)}`

			case 'USDC':
				// USDC 是 token，不是法币
				return `${formatWithThousands(homeWalletUsdcTotal)} USDC`

			case 'USD':
			default:
				return `US$ ${formatWithThousands(v, 2)}`
		}
	}

	const claimFaucet = async () => {
		setShowAlphaHowItWorks('BeamioAlphaDropConfirm')
	}

	const handleCashOut = () => {
		setShowAlphaHowItWorks('CoinbaseRamps')
	}

	const addCashDepositAddress = useMemo(() => {
		const eoa = profiles?.[0]?.keyID?.trim() ?? ''
		const aa = profiles?.[0]?.aaAccount?.trim() ?? ''
		if (hasAAWallet && aa && ethers.isAddress(aa)) return aa
		if (eoa && ethers.isAddress(eoa)) return eoa
		return ''
	}, [hasAAWallet, profiles?.[0]?.aaAccount, profiles?.[0]?.keyID])

	const addCashVaultUsdc = useMemo(() => {
		const a = Math.max(0, Number(usdcbalance) || 0)
		const b = Math.max(0, Number(aaAccountUsdcBalance) || 0)
		return a + b
	}, [usdcbalance, aaAccountUsdcBalance])

	/** 1 USDC → CAD；链上刷新成功后以 Oracle 为准，否则与全局 currencyData（同源 feeder）一致 */
	const addCashTopUpCadPerUsdc = useMemo(() => {
		const d = currencyData as Record<string, number> | undefined
		const ctx = (Number(d?.CAD) || 1.35) * (Number(d?.USDC) || 1)
		if (topUpOracleCadPerUsdc != null && topUpOracleCadPerUsdc > 0) return topUpOracleCadPerUsdc
		return ctx
	}, [currencyData, topUpOracleCadPerUsdc])

	const refreshTopUpOracleRate = useCallback(
		async (fromUserRefresh: boolean) => {
			if (fromUserRefresh) setTopUpRateRefreshStatus('loading')
			setTopUpOracleLoading(true)
			setTopUpOracleError(false)
			try {
				const raw = await getOracle()
				const parsed = parseOracleToCurrencyData(raw)
				const v = Number(parsed.CAD) * Number(parsed.USDC)
				if (!Number.isFinite(v) || v <= 0) throw new Error('invalid oracle rate')
				setTopUpOracleCadPerUsdc(v)
				if (fromUserRefresh) {
					setTopUpRateRefreshStatus('success')
					window.setTimeout(() => setTopUpRateRefreshStatus('idle'), 3000)
				}
			} catch {
				setTopUpOracleError(true)
				const d = currencyData as Record<string, number> | undefined
				setTopUpOracleCadPerUsdc((Number(d?.CAD) || 1.35) * (Number(d?.USDC) || 1))
				if (fromUserRefresh) {
					setTopUpRateRefreshStatus('error')
					window.setTimeout(() => setTopUpRateRefreshStatus('idle'), 3000)
				}
			} finally {
				setTopUpOracleLoading(false)
			}
		},
		[currencyData]
	)

	/** CashTrees 大卡合计依赖链上 Oracle；登录后预拉取与 Top Up 一致 */
	useEffect(() => {
		if (!profiles?.[0]?.keyID) return
		void refreshTopUpOracleRate(false)
	}, [profiles?.[0]?.keyID, refreshTopUpOracleRate])

	useEffect(() => {
		if (!showAddCashSheet || addCashMode !== 'topup_store') return
		void refreshTopUpOracleRate(false)
	}, [showAddCashSheet, addCashMode, refreshTopUpOracleRate])

	const closeAddCashSheet = useCallback(() => {
		closeReservedExternalWindow(coinbaseHandoffRef.current)
		coinbaseHandoffRef.current = null
		setShowAddCashSheet(false)
		setShowAddUsdcInSheet(false)
		setAddCashOpenedAsStripe(false)
		setAddCashMode('methods')
		setIsSelectingTopUpStore(false)
		setAddCashAmountCad('')
		setTopUpOracleCadPerUsdc(null)
		setTopUpOracleLoading(false)
		setTopUpOracleError(false)
		setTopUpRateRefreshStatus('idle')
		setShowFooter(true)
	}, [setShowFooter])

	const copyAddCashDepositAddress = useCallback(async () => {
		const a = addCashDepositAddress
		if (!a) return
		try {
			await navigator.clipboard.writeText(a)
			setAddCashWalletCopied(true)
			window.setTimeout(() => setAddCashWalletCopied(false), 2000)
		} catch {
			/* ignore */
		}
	}, [addCashDepositAddress])

	const copyReceiveWalletAddress = useCallback(async () => {
		if (!receiveWalletEoa) return
		try {
			await navigator.clipboard.writeText(receiveWalletEoa)
			setReceiveWalletCopied(true)
			window.setTimeout(() => setReceiveWalletCopied(false), 2000)
		} catch {
			/* ignore */
		}
	}, [receiveWalletEoa])

	const handleConfirmHomeTopUp = useCallback(() => {
		const cadToAdd = parseFloat(addCashAmountCad)
		if (!cadToAdd || cadToAdd <= 0) return
		const cadPerUsdc = addCashTopUpCadPerUsdc
		if (!Number.isFinite(cadPerUsdc) || cadPerUsdc <= 0) return
		const usdcRequired = cadToAdd / cadPerUsdc
		if (usdcRequired > addCashVaultUsdc) return
		setHomeStoreCards((prev) =>
			prev.map((c) => (c.id === topUpStore.id ? { ...c, balanceCad: c.balanceCad + cadToAdd } : c))
		)
		closeAddCashSheet()
	}, [addCashAmountCad, addCashTopUpCadPerUsdc, addCashVaultUsdc, closeAddCashSheet, topUpStore.id])

	const clearCoinbaseWebViewCloseTimer = useCallback(() => {
		if (coinbaseWebViewCloseTimerRef.current != null) {
			clearTimeout(coinbaseWebViewCloseTimerRef.current)
			coinbaseWebViewCloseTimerRef.current = null
		}
	}, [])

	const abortCoinbaseOnrampWatch = useCallback(() => {
		clearCoinbaseWebViewCloseTimer()
		coinbaseOnrampAbortRef.current?.abort()
		coinbaseOnrampAbortRef.current = null
	}, [clearCoinbaseWebViewCloseTimer])

	const abortReceiveWalletWatch = useCallback(() => {
		receiveWalletAbortRef.current?.abort()
		receiveWalletAbortRef.current = null
	}, [])

	const failCoinbaseWaitingAfterWebViewClose = useCallback((copyKey: 'coinbase_onramp_timeout' | 'coinbase_could_not_open' = 'coinbase_onramp_timeout') => {
		clearCoinbaseWebViewCloseTimer()
		coinbaseWebViewCloseFailRef.current = true
		const eoa = receiveWalletEoa || myAddress
		if (eoa) clearCoinbaseOnrampWaitingSession(eoa)
		coinbaseOnrampAbortRef.current?.abort()
		coinbaseOnrampAbortRef.current = null
		setCoinbaseOnrampOpening(false)
		setCoinbaseOnrampStatus('error')
		setCoinbaseOnrampStatusError(tu(copyKey))
	}, [clearCoinbaseWebViewCloseTimer, myAddress, receiveWalletEoa])

	/**
	 * In-shell WebView Back → `inAppBrowserClosed` (reason ≠ external).
	 * Grace period for USDC; then leave Waiting for Coinbase / spinner.
	 * Trampoline `reason: 'external'` keeps the long arrival watch (user left to Coinbase app).
	 */
	const scheduleCoinbaseFailAfterWebViewClose = useCallback(
		(
			detail?: InAppBrowserClosedDetail,
			opts?: { delayMs?: number; markClosed?: boolean },
		) => {
			if (detail?.reason === 'external') return
			if (detail?.reason === 'refused') {
				// the shell refused the URL: end the wait now with the existing failure copy (no grace period).
				const status = coinbaseOnrampStatusRef.current
				if (status === 'waiting' || status === 'opening') failCoinbaseWaitingAfterWebViewClose('coinbase_could_not_open')
				return
			}
			clearCoinbaseWebViewCloseTimer()
			const markClosed = opts?.markClosed !== false
			const eoa = receiveWalletEoa || myAddress
			if (markClosed && eoa) markCoinbaseOnrampWebViewClosed(eoa)
			const ms = Math.max(0, opts?.delayMs ?? COINBASE_WEBVIEW_CLOSE_GRACE_MS)
			coinbaseWebViewCloseTimerRef.current = setTimeout(() => {
				coinbaseWebViewCloseTimerRef.current = null
				const status = coinbaseOnrampStatusRef.current
				if (status !== 'waiting' && status !== 'opening') return
				failCoinbaseWaitingAfterWebViewClose()
			}, ms)
		},
		[clearCoinbaseWebViewCloseTimer, failCoinbaseWaitingAfterWebViewClose, myAddress, receiveWalletEoa],
	)

	const resetPayReceiveAuxState = useCallback(() => {
		coinbaseWebViewCloseFailRef.current = false
		abortCoinbaseOnrampWatch()
		abortReceiveWalletWatch()
		const eoa = receiveWalletEoa || myAddress
		if (eoa) clearCoinbaseOnrampWaitingSession(eoa)
		setReceiveWalletCopied(false)
		setPayRelayQRPayload(null)
		setPayRelayQRLoading(false)
		setOpeningReceiveWalletId(null)
		setReceiveWalletOpenError('')
		setReceiveWalletsLooking(false)
		setSelectedReceiveWallet(null)
		setReceiveEoaQrFlow(false)
		setReceiveWalletAmount(COINBASE_ONRAMP_DEFAULT_AMOUNT)
		setReceiveWalletTransferStatus('idle')
		setReceiveWalletStatusError('')
		setReceiveWalletNewBalance('')
		setCoinbaseOnrampAmount('')
		setCoinbaseOnrampError('')
		setCoinbaseOnrampOpening(false)
		setCoinbaseOnrampCheckoutUrl('')
		setCoinbaseOnrampStatus('idle')
		setCoinbaseOnrampStatusError('')
		setCoinbaseOnrampNewBalance('')
		setCoinbaseOnrampPayMethodPickerOpen(false)
	}, [abortCoinbaseOnrampWatch, abortReceiveWalletWatch, myAddress, receiveWalletEoa])

	const handleAddFunds = () => {
		setPayReceiveView('fund')
		setPayReceiveQrMode('receive')
		resetPayReceiveAuxState()
		setShowPayReceiveSheet(true)
		setShowFooter(false)
	}

	useEffect(() => {
		const state = location.state as { openFundWalletSheet?: boolean } | null
		if (!state?.openFundWalletSheet) return
		handleAddFunds()
		navigate('/', { replace: true, state: { fundSheetFromWallet: true } })
	}, [location.state, navigate, resetPayReceiveAuxState, setShowFooter])

	useEffect(() => () => {
		if (coinbaseWebViewCloseTimerRef.current != null) {
			clearTimeout(coinbaseWebViewCloseTimerRef.current)
			coinbaseWebViewCloseTimerRef.current = null
		}
		coinbaseOnrampAbortRef.current?.abort()
		coinbaseOnrampAbortRef.current = null
		receiveWalletAbortRef.current?.abort()
		receiveWalletAbortRef.current = null
	}, [])

	const dismissPayReceiveThenOpenAddCash = useCallback((mode: 'stripe' | 'coinbase') => {
		setShowPayReceiveSheet(false)
		setPayReceiveView('fund')
		setPayReceiveQrMode('receive')
		resetPayReceiveAuxState()
		setAddCashOpenedAsStripe(true)
		setAddCashMode(mode)
		if (mode === 'coinbase') setShowAddUsdcInSheet(true)
		setShowAddCashSheet(true)
		setShowFooter(false)
	}, [resetPayReceiveAuxState, setShowFooter])

	const backToFundView = useCallback(() => {
		if (openingReceiveWalletId || coinbaseOnrampOpening) return
		if (coinbaseOnrampStatus === 'opening' || coinbaseOnrampStatus === 'waiting') return
		if (receiveWalletTransferStatus === 'signing' || receiveWalletTransferStatus === 'waiting') return
		abortReceiveWalletWatch()
		setPayReceiveView('fund')
		setPayReceiveQrMode('receive')
		setReceiveWalletOpenError('')
		setOpeningReceiveWalletId(null)
		setSelectedReceiveWallet(null)
		setReceiveEoaQrFlow(false)
		setReceiveWalletAmount(COINBASE_ONRAMP_DEFAULT_AMOUNT)
		setReceiveWalletTransferStatus('idle')
		setReceiveWalletStatusError('')
		setReceiveWalletNewBalance('')
		setCoinbaseOnrampError('')
		setCoinbaseOnrampCheckoutUrl('')
		setCoinbaseOnrampStatus('idle')
		setCoinbaseOnrampStatusError('')
		setCoinbaseOnrampNewBalance('')
		setCoinbaseOnrampPayMethodPickerOpen(false)
	}, [
		abortReceiveWalletWatch,
		coinbaseOnrampOpening,
		coinbaseOnrampStatus,
		openingReceiveWalletId,
		receiveWalletTransferStatus,
	])

	const closeCoinbaseOnrampCheckout = useCallback(() => {
		const eoa = receiveWalletEoa || myAddress
		abortCoinbaseOnrampWatch()
		if (eoa) clearCoinbaseOnrampWaitingSession(eoa)
		setCoinbaseOnrampOpening(false)
		setCoinbaseOnrampCheckoutUrl('')
		setCoinbaseOnrampStatus('idle')
		setCoinbaseOnrampStatusError('')
		setCoinbaseOnrampNewBalance('')
		setCoinbaseOnrampError('')
		setCoinbaseOnrampPayMethodPickerOpen(false)
		setShowPayReceiveSheet(false)
		setPayReceiveView('fund')
		setPayReceiveQrMode('receive')
		setShowFooter(true)
		navigate('/wallet', { replace: true })
	}, [abortCoinbaseOnrampWatch, myAddress, navigate, receiveWalletEoa, setShowFooter])

	const openReceiveFromWallet = useCallback(() => {
		setReceiveWalletOpenError('')
		setReceiveEoaQrFlow(false)
		setPayReceiveView('wallets')
	}, [])

	const openReceiveEoaQr = useCallback(() => {
		setReceiveWalletOpenError('')
		setSelectedReceiveWallet(null)
		setReceiveEoaQrFlow(true)
		setReceiveWalletAmount(COINBASE_ONRAMP_DEFAULT_AMOUNT)
		setPayReceiveView('wallet-amount')
	}, [])

	const openCoinbaseAmountView = useCallback(() => {
		abortCoinbaseOnrampWatch()
		const eoa = receiveWalletEoa || myAddress
		if (eoa) clearCoinbaseOnrampWaitingSession(eoa)
		const last = loadCoinbaseOnrampLastAmount(receiveWalletEoa)
		setCoinbaseOnrampLastAmount(last)
		setCoinbaseOnrampAmount(last)
		setCoinbaseOnrampPayMethod(loadCoinbaseOnrampLastPayMethod(receiveWalletEoa))
		setCoinbaseOnrampPayMethodPickerOpen(false)
		setCoinbaseOnrampError('')
		setCoinbaseOnrampCheckoutUrl('')
		setCoinbaseOnrampStatus('idle')
		setCoinbaseOnrampStatusError('')
		setCoinbaseOnrampNewBalance('')
		setPayReceiveView('coinbase')
	}, [abortCoinbaseOnrampWatch, myAddress, receiveWalletEoa])

	const selectCoinbaseOnrampPayMethod = useCallback((method: CoinbaseOnrampPayMethod) => {
		if (coinbaseOnrampOpening) return
		setCoinbaseOnrampPayMethod(method)
		saveCoinbaseOnrampLastPayMethod(receiveWalletEoa, method)
		setCoinbaseOnrampPayMethodPickerOpen(false)
		if (coinbaseOnrampError) setCoinbaseOnrampError('')
	}, [coinbaseOnrampError, coinbaseOnrampOpening, receiveWalletEoa])

	const applyCoinbaseAmountPad = useCallback((key: CoinbaseAmountPadKey) => {
		if (coinbaseOnrampOpening) return
		setCoinbaseOnrampAmount((prev) => {
			const next = applyCoinbaseAmountPadKey(prev, key)
			const normalized = normalizeCoinbaseOnrampAmount(next)
			if (normalized) {
				saveCoinbaseOnrampLastAmount(receiveWalletEoa, normalized)
				setCoinbaseOnrampLastAmount(normalized)
			}
			return next
		})
		if (coinbaseOnrampError) setCoinbaseOnrampError('')
	}, [coinbaseOnrampError, coinbaseOnrampOpening, receiveWalletEoa])

	const runCoinbaseUsdcArrivalWatch = useCallback(
		async (opts: {
			address: string
			baselineRaw: bigint
			amountHuman: string
			payMethod: CoinbaseOnrampPayMethod
			checkoutUrl: string
			abort: AbortController
			startedAt?: number
		}) => {
			const { address, baselineRaw, amountHuman, payMethod, checkoutUrl, abort } = opts
			const existing = loadCoinbaseOnrampWaitingSession(address)
			saveCoinbaseOnrampWaitingSession({
				eoa: address,
				amountHuman,
				payMethod,
				baselineRaw: baselineRaw.toString(),
				checkoutUrl,
				startedAt: opts.startedAt ?? existing?.startedAt ?? Date.now(),
				status: 'waiting',
				...(existing?.webviewClosedAt !== undefined
					? { webviewClosedAt: existing.webviewClosedAt }
					: {}),
			})
			setCoinbaseOnrampStatus('waiting')
			setCoinbaseOnrampOpening(false)
			try {
				const outcome = await waitForBaseUsdcArrival({
					eoa: address,
					baselineRaw,
					signal: abort.signal,
				})
				if (abort.signal.aborted || outcome.status === 'cancelled') {
					if (coinbaseWebViewCloseFailRef.current) {
						// Post–WebView-close grace already set error + cleared waiting UI.
						return
					}
					setCoinbaseOnrampStatus((prev) => (prev === 'canceled' ? prev : 'canceled'))
					return
				}
				if (outcome.status === 'timeout') {
					clearCoinbaseWebViewCloseTimer()
					setCoinbaseOnrampStatus('error')
					setCoinbaseOnrampStatusError(tu('coinbase_onramp_timeout'))
					return
				}
				if (outcome.status === 'error') {
					clearCoinbaseWebViewCloseTimer()
					setCoinbaseOnrampStatus('error')
					setCoinbaseOnrampStatusError(outcome.message || tu('coinbase_could_not_open'))
					return
				}
				clearCoinbaseWebViewCloseTimer()
				coinbaseWebViewCloseFailRef.current = false
				clearCoinbaseOnrampWaitingSession(address)
				const display = Number.parseFloat(outcome.balanceDisplay)
				setCoinbaseOnrampNewBalance(
					Number.isFinite(display) ? display.toFixed(2) : outcome.balanceDisplay,
				)
				setCoinbaseOnrampStatus('success')
				void refreshAppDaemonNow('wallet')
			} catch (err) {
				if (abort.signal.aborted) {
					if (coinbaseWebViewCloseFailRef.current) return
					setCoinbaseOnrampStatus((prev) => (prev === 'canceled' ? prev : 'canceled'))
					return
				}
				const message =
					err instanceof Error && err.name === 'AbortError'
						? ''
						: err instanceof Error && err.message
							? err.message
							: tu('coinbase_could_not_open')
				if (!message) {
					setCoinbaseOnrampStatus('canceled')
					return
				}
				clearCoinbaseWebViewCloseTimer()
				setCoinbaseOnrampStatus('error')
				setCoinbaseOnrampStatusError(message)
				setCoinbaseOnrampError(tu('coinbase_could_not_open'))
			} finally {
				if (coinbaseOnrampAbortRef.current === abort) {
					coinbaseOnrampAbortRef.current = null
				}
				setCoinbaseOnrampOpening(false)
			}
		},
		[clearCoinbaseWebViewCloseTimer],
	)

	const openCoinbaseOnrampFromFund = useCallback(async () => {
		if (coinbaseOnrampOpening || coinbaseOnrampStatus === 'opening' || coinbaseOnrampStatus === 'waiting') {
			return
		}
		const parsed = parseReceiveUsdcAmount6(coinbaseOnrampAmount.replace(/\.$/, ''))
		if (!parsed.ok) {
			setCoinbaseOnrampError(parsed.error)
			return
		}
		const address = receiveWalletEoa || myAddress
		if (!address) {
			setCoinbaseOnrampError(tu('wallet_address_unavailable'))
			return
		}
		const amountHuman = ethers.formatUnits(parsed.amount6, 6).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '')
		saveCoinbaseOnrampLastAmount(receiveWalletEoa, amountHuman)
		setCoinbaseOnrampLastAmount(amountHuman)
		saveCoinbaseOnrampLastPayMethod(receiveWalletEoa, coinbaseOnrampPayMethod)
		closeReservedExternalWindow(coinbaseHandoffRef.current)
		coinbaseHandoffRef.current = null
		abortCoinbaseOnrampWatch()
		coinbaseWebViewCloseFailRef.current = false
		const abort = new AbortController()
		coinbaseOnrampAbortRef.current = abort
		setCoinbaseOnrampOpening(true)
		setCoinbaseOnrampError('')
		setCoinbaseOnrampStatusError('')
		setCoinbaseOnrampNewBalance('')
		setCoinbaseOnrampPayMethodPickerOpen(false)
		setCoinbaseOnrampStatus('opening')
		try {
			const baselineRaw =
				(await readBaseUsdcBalance6(address)) ??
				(() => {
					try {
						return ethers.parseUnits(String(Math.max(0, Number(usdcbalance) || 0)), 6)
					} catch {
						return 0n
					}
				})()
			if (abort.signal.aborted) return

			// Deposit → Coinbase: always Coinbase Onramp HTTPS (URL / in-app WebView).
			// Never go.cb-w.com / Coinbase Wallet APP — that path is Receive-from-wallet only.
			const payMethod = coinbaseOnrampPayMethod
			const params = new URLSearchParams({
				address,
				paymentAmount: amountHuman,
			}).toString()
			const tokenUrl = `https://beamio.ca/api/coinbase-token?${params}`
			let onrampUrl: string | undefined
			if (!isCashTreesNativeWebView()) {
				onrampUrl = fetchJsonSync<{ onrampUrl?: string }>(tokenUrl)?.onrampUrl
			}
			if (!onrampUrl) {
				const res = await fetch(tokenUrl, {
					method: 'GET',
					headers: { 'Content-Type': 'application/json' },
					signal: abort.signal,
				})
				if (!res.ok) {
					setCoinbaseOnrampStatus('error')
					setCoinbaseOnrampStatusError(tu('coinbase_could_not_open'))
					setCoinbaseOnrampError(tu('coinbase_could_not_open'))
					return
				}
				onrampUrl = ((await res.json()) as { onrampUrl?: string }).onrampUrl
			}
			if (abort.signal.aborted) return
			if (!onrampUrl) {
				setCoinbaseOnrampStatus('error')
				setCoinbaseOnrampStatusError(tu('coinbase_could_not_open'))
				setCoinbaseOnrampError(tu('coinbase_could_not_open'))
				return
			}
			const checkoutUrl = applyCoinbaseOnrampCheckoutUrl(onrampUrl, amountHuman, payMethod)
			saveCoinbaseOnrampWaitingSession({
				eoa: address,
				amountHuman,
				payMethod,
				baselineRaw: baselineRaw.toString(),
				checkoutUrl,
				startedAt: Date.now(),
				status: 'waiting',
			})
			setCoinbaseOnrampCheckoutUrl(checkoutUrl)
			openCoinbaseCheckoutUrl(checkoutUrl, {
				onClosed: (detail) => {
					if (abort.signal.aborted) return
					setCoinbaseOnrampStatus((prev) => (prev === 'opening' ? 'waiting' : prev))
					scheduleCoinbaseFailAfterWebViewClose(detail)
					void refreshAppDaemonNow('wallet')
				},
			})
			if (abort.signal.aborted) return
			await runCoinbaseUsdcArrivalWatch({
				address,
				baselineRaw,
				amountHuman,
				payMethod,
				checkoutUrl,
				abort,
			})
		} catch (err) {
			if (abort.signal.aborted) {
				if (coinbaseWebViewCloseFailRef.current) return
				setCoinbaseOnrampStatus((prev) => (prev === 'canceled' ? prev : 'canceled'))
				return
			}
			const message =
				err instanceof Error && err.name === 'AbortError'
					? ''
					: err instanceof Error && err.message
						? err.message
						: tu('coinbase_could_not_open')
			if (!message) {
				setCoinbaseOnrampStatus('canceled')
				return
			}
			setCoinbaseOnrampStatus('error')
			setCoinbaseOnrampStatusError(message)
			setCoinbaseOnrampError(tu('coinbase_could_not_open'))
		} finally {
			if (coinbaseOnrampAbortRef.current === abort) {
				coinbaseOnrampAbortRef.current = null
			}
			setCoinbaseOnrampOpening(false)
		}
	}, [
		abortCoinbaseOnrampWatch,
		coinbaseOnrampAmount,
		coinbaseOnrampOpening,
		coinbaseOnrampPayMethod,
		coinbaseOnrampStatus,
		myAddress,
		receiveWalletEoa,
		runCoinbaseUsdcArrivalWatch,
		scheduleCoinbaseFailAfterWebViewClose,
		usdcbalance,
	])

	/** Re-fetch a fresh Coinbase onramp URL from the API, then open in-app + re-arm balance watch. */
	const continueCoinbaseOnrampCheckout = useCallback(async () => {
		if (coinbaseOnrampOpening) return
		const amountSource =
			normalizeCoinbaseOnrampAmount(coinbaseOnrampAmount) ||
			normalizeCoinbaseOnrampAmount(coinbaseOnrampLastAmount) ||
			coinbaseOnrampLastAmount ||
			COINBASE_ONRAMP_DEFAULT_AMOUNT
		const parsed = parseReceiveUsdcAmount6(String(amountSource).replace(/\.$/, ''))
		if (!parsed.ok) {
			setCoinbaseOnrampStatus('error')
			setCoinbaseOnrampStatusError(parsed.error)
			return
		}
		const address = receiveWalletEoa || myAddress
		if (!address) {
			setCoinbaseOnrampStatus('error')
			setCoinbaseOnrampStatusError(tu('wallet_address_unavailable'))
			return
		}
		const amountHuman = ethers
			.formatUnits(parsed.amount6, 6)
			.replace(/(\.\d*?)0+$/, '$1')
			.replace(/\.$/, '')
		const payMethod = coinbaseOnrampPayMethod
		saveCoinbaseOnrampLastAmount(receiveWalletEoa, amountHuman)
		setCoinbaseOnrampLastAmount(amountHuman)
		saveCoinbaseOnrampLastPayMethod(receiveWalletEoa, payMethod)
		abortCoinbaseOnrampWatch()
		coinbaseWebViewCloseFailRef.current = false
		const abort = new AbortController()
		coinbaseOnrampAbortRef.current = abort
		setCoinbaseOnrampOpening(true)
		setCoinbaseOnrampStatusError('')
		setCoinbaseOnrampError('')
		setCoinbaseOnrampStatus('opening')
		try {
			const baselineRaw =
				(await readBaseUsdcBalance6(address)) ??
				(() => {
					try {
						return ethers.parseUnits(String(Math.max(0, Number(usdcbalance) || 0)), 6)
					} catch {
						return 0n
					}
				})()
			if (abort.signal.aborted) return

			const params = new URLSearchParams({
				address,
				paymentAmount: amountHuman,
			}).toString()
			const tokenUrl = `https://beamio.ca/api/coinbase-token?${params}`
			let onrampUrl: string | undefined
			if (!isCashTreesNativeWebView()) {
				onrampUrl = fetchJsonSync<{ onrampUrl?: string }>(tokenUrl)?.onrampUrl
			}
			if (!onrampUrl) {
				const res = await fetch(tokenUrl, {
					method: 'GET',
					headers: { 'Content-Type': 'application/json' },
					signal: abort.signal,
				})
				if (!res.ok) {
					setCoinbaseOnrampStatus('error')
					setCoinbaseOnrampStatusError(tu('coinbase_could_not_open'))
					return
				}
				onrampUrl = ((await res.json()) as { onrampUrl?: string }).onrampUrl
			}
			if (abort.signal.aborted) return
			if (!onrampUrl) {
				setCoinbaseOnrampStatus('error')
				setCoinbaseOnrampStatusError(tu('coinbase_could_not_open'))
				return
			}
			const checkoutUrl = applyCoinbaseOnrampCheckoutUrl(onrampUrl, amountHuman, payMethod)
			saveCoinbaseOnrampWaitingSession({
				eoa: address,
				amountHuman,
				payMethod,
				baselineRaw: baselineRaw.toString(),
				checkoutUrl,
				startedAt: Date.now(),
				status: 'waiting',
			})
			setCoinbaseOnrampCheckoutUrl(checkoutUrl)
			openCoinbaseCheckoutUrl(checkoutUrl, {
				onClosed: (detail) => {
					if (abort.signal.aborted) return
					setCoinbaseOnrampStatus((prev) => (prev === 'opening' ? 'waiting' : prev))
					scheduleCoinbaseFailAfterWebViewClose(detail)
					void refreshAppDaemonNow('wallet')
				},
			})
			if (abort.signal.aborted) return
			await runCoinbaseUsdcArrivalWatch({
				address,
				baselineRaw,
				amountHuman,
				payMethod,
				checkoutUrl,
				abort,
			})
		} catch (err) {
			if (abort.signal.aborted) {
				if (coinbaseWebViewCloseFailRef.current) return
				setCoinbaseOnrampStatus((prev) => (prev === 'canceled' ? prev : 'canceled'))
				return
			}
			const message =
				err instanceof Error && err.name === 'AbortError'
					? ''
					: err instanceof Error && err.message
						? err.message
						: tu('coinbase_could_not_open')
			if (!message) {
				setCoinbaseOnrampStatus('canceled')
				return
			}
			setCoinbaseOnrampStatus('error')
			setCoinbaseOnrampStatusError(message)
		} finally {
			if (coinbaseOnrampAbortRef.current === abort) {
				coinbaseOnrampAbortRef.current = null
			}
			setCoinbaseOnrampOpening(false)
		}
	}, [
		abortCoinbaseOnrampWatch,
		coinbaseOnrampAmount,
		coinbaseOnrampLastAmount,
		coinbaseOnrampOpening,
		coinbaseOnrampPayMethod,
		myAddress,
		receiveWalletEoa,
		runCoinbaseUsdcArrivalWatch,
		scheduleCoinbaseFailAfterWebViewClose,
		usdcbalance,
	])

	/**
	 * After Coinbase return: sync hydrate may already set status=waiting + Fund sheet.
	 * This effect only arms the balance watch (and fills UI if still idle).
	 * Skip error/canceled/opening/success to avoid re-arm loops.
	 */
	useEffect(() => {
		if (coinbaseOnrampStatus !== 'idle' && coinbaseOnrampStatus !== 'waiting') return
		if (coinbaseOnrampAbortRef.current) return

		const address =
			receiveWalletEoa ||
			myAddress ||
			coinbaseWaitingBoot?.eoa ||
			''
		if (!address) return

		const session =
			loadCoinbaseOnrampWaitingSession(address) ||
			(coinbaseWaitingBoot?.eoa?.toLowerCase() === address.toLowerCase()
				? coinbaseWaitingBoot
				: null)
		if (!session) return

		let baselineRaw: bigint
		try {
			baselineRaw = BigInt(session.baselineRaw)
		} catch {
			clearCoinbaseOnrampWaitingSession(address)
			return
		}

		const closedAt = session.webviewClosedAt
		if (typeof closedAt === 'number' && Number.isFinite(closedAt)) {
			const elapsed = Date.now() - closedAt
			if (elapsed >= COINBASE_WEBVIEW_CLOSE_GRACE_MS) {
				failCoinbaseWaitingAfterWebViewClose()
				return
			}
		}

		// Abort ref is null here (early-return above if already armed).
		// Do not use abortCoinbaseOnrampWatch — it clears the post-close grace timer.
		const abort = new AbortController()
		coinbaseOnrampAbortRef.current = abort
		setShowPayReceiveSheet(true)
		setShowFooter(false)
		setPayReceiveView('fund')
		setPayReceiveQrMode('receive')
		setCoinbaseOnrampAmount(session.amountHuman)
		setCoinbaseOnrampLastAmount(session.amountHuman)
		setCoinbaseOnrampPayMethod(session.payMethod)
		setCoinbaseOnrampCheckoutUrl(session.checkoutUrl || '')
		setCoinbaseOnrampError('')
		setCoinbaseOnrampStatusError('')
		setCoinbaseOnrampNewBalance('')
		setCoinbaseOnrampOpening(false)
		if (coinbaseOnrampStatus === 'idle') {
			setCoinbaseOnrampStatus('waiting')
		}
		void runCoinbaseUsdcArrivalWatch({
			address: session.eoa || address,
			baselineRaw,
			amountHuman: session.amountHuman,
			payMethod: session.payMethod,
			checkoutUrl: session.checkoutUrl || '',
			abort,
			startedAt: session.startedAt,
		})
		if (typeof closedAt === 'number' && Number.isFinite(closedAt)) {
			const remaining = COINBASE_WEBVIEW_CLOSE_GRACE_MS - (Date.now() - closedAt)
			scheduleCoinbaseFailAfterWebViewClose(undefined, {
				delayMs: remaining,
				markClosed: false,
			})
		}
	}, [
		coinbaseOnrampStatus,
		coinbaseWaitingBoot,
		failCoinbaseWaitingAfterWebViewClose,
		myAddress,
		receiveWalletEoa,
		runCoinbaseUsdcArrivalWatch,
		scheduleCoinbaseFailAfterWebViewClose,
		setShowFooter,
	])

	/** Hide global footer immediately when sync-hydrated into Coinbase waiting. */
	useEffect(() => {
		if (!coinbaseWaitingBoot) return
		setShowFooter(false)
	}, [coinbaseWaitingBoot, setShowFooter])

	const selectReceiveWalletForAmount = useCallback((row: ReceiveWalletAppRow) => {
		if (openingReceiveWalletId) return
		if (receiveWalletTransferStatus === 'signing' || receiveWalletTransferStatus === 'waiting') return
		setSelectedReceiveWallet(row)
		setReceiveWalletAmount(COINBASE_ONRAMP_DEFAULT_AMOUNT)
		setReceiveWalletOpenError('')
		setReceiveWalletTransferStatus('idle')
		setReceiveWalletStatusError('')
		setReceiveWalletNewBalance('')
		setPayReceiveView('wallet-amount')
	}, [openingReceiveWalletId, receiveWalletTransferStatus])

	const backToReceiveWalletPicker = useCallback(() => {
		if (openingReceiveWalletId) return
		if (receiveWalletTransferStatus === 'signing' || receiveWalletTransferStatus === 'waiting') return
		abortReceiveWalletWatch()
		setSelectedReceiveWallet(null)
		setReceiveEoaQrFlow(false)
		setReceiveWalletOpenError('')
		setReceiveWalletAmount(COINBASE_ONRAMP_DEFAULT_AMOUNT)
		setReceiveWalletTransferStatus('idle')
		setReceiveWalletStatusError('')
		setReceiveWalletNewBalance('')
		setPayReceiveView('wallets')
	}, [abortReceiveWalletWatch, openingReceiveWalletId, receiveWalletTransferStatus])

	const applyReceiveWalletAmountPad = useCallback((key: CoinbaseAmountPadKey) => {
		if (openingReceiveWalletId) return
		if (receiveWalletTransferStatus === 'signing' || receiveWalletTransferStatus === 'waiting') return
		setReceiveWalletAmount((prev) => applyCoinbaseAmountPadKey(prev, key))
		if (receiveWalletOpenError) setReceiveWalletOpenError('')
	}, [openingReceiveWalletId, receiveWalletOpenError, receiveWalletTransferStatus])

	const closeReceiveWalletTransferStatus = useCallback(() => {
		// Functional update avoids stale closures when Done is tapped after a
		// failed open (browser automation / late fiber onClick can see old status).
		setReceiveWalletTransferStatus((prev) => {
			if (prev === 'signing' || prev === 'waiting') {
				abortReceiveWalletWatch()
				setOpeningReceiveWalletId(null)
				setReceiveWalletStatusError('')
				return 'canceled'
			}
			abortReceiveWalletWatch()
			setOpeningReceiveWalletId(null)
			setReceiveWalletStatusError('')
			setReceiveWalletNewBalance('')
			setReceiveWalletOpenError('')
			return 'idle'
		})
	}, [abortReceiveWalletWatch])

	const submitReceiveWalletTransfer = useCallback(async () => {
		if (!selectedReceiveWallet || openingReceiveWalletId) return
		if (receiveWalletTransferStatus === 'signing' || receiveWalletTransferStatus === 'waiting') return
		const address = receiveWalletEoa
		if (!address) {
			setReceiveWalletOpenError(tu('wallet_address_unavailable'))
			return
		}
		const parsed = parseReceiveUsdcAmount6(receiveWalletAmount)
		if (!parsed.ok) {
			setReceiveWalletOpenError(parsed.error)
			return
		}

		abortReceiveWalletWatch()
		const abort = new AbortController()
		receiveWalletAbortRef.current = abort
		setOpeningReceiveWalletId(selectedReceiveWallet.id)
		setReceiveWalletOpenError('')
		setReceiveWalletStatusError('')
		setReceiveWalletNewBalance('')
		setReceiveWalletTransferStatus('signing')

		const finishSuccessFromBalance = (balanceDisplay: string) => {
			const display = Number.parseFloat(balanceDisplay)
			setReceiveWalletNewBalance(
				Number.isFinite(display) ? display.toFixed(2) : balanceDisplay,
			)
			setReceiveWalletTransferStatus('success')
			void refreshAppDaemonNow('wallet').catch(() => {})
		}

		const postAuth = async (auth: ReceiveUsdc3009Auth): Promise<boolean> => {
			if (auth.to.toLowerCase() !== address.toLowerCase()) {
				setReceiveWalletTransferStatus('error')
				setReceiveWalletStatusError('Authorization is not for this Beamio wallet')
				return false
			}
			if (auth.value !== parsed.amount6.toString()) {
				setReceiveWalletTransferStatus('error')
				setReceiveWalletStatusError('Authorization amount does not match')
				return false
			}
			setReceiveWalletTransferStatus('waiting')
			const submit = await submitReceiveUsdc3009(auth)
			if (abort.signal.aborted) {
				setReceiveWalletTransferStatus('canceled')
				return false
			}
			if (!submit.ok) {
				setReceiveWalletTransferStatus('error')
				setReceiveWalletStatusError(submit.error || tu('receive_wallet_error_title'))
				return false
			}
			let nextBal = await readBaseUsdcBalance6(address)
			if (nextBal == null) {
				try {
					nextBal =
						(baselineRaw ?? 0n) + parsed.amount6
				} catch {
					nextBal = parsed.amount6
				}
			}
			finishSuccessFromBalance(ethers.formatUnits(nextBal, 6))
			return true
		}

		let baselineRaw: bigint | null = null
		try {
			baselineRaw = await readBaseUsdcBalance6(address)
			if (baselineRaw == null) {
				try {
					baselineRaw = ethers.parseUnits(String(Math.max(0, Number(usdcbalance) || 0)), 6)
				} catch {
					baselineRaw = 0n
				}
			}

			const result = await openReceiveWalletApp(selectedReceiveWallet, address, {
				amount6: parsed.amount6,
			})
			if (abort.signal.aborted) {
				setReceiveWalletTransferStatus('canceled')
				return
			}
			if (!result.ok) {
				if (result.canceled) {
					setReceiveWalletTransferStatus('canceled')
					setReceiveWalletStatusError('')
				} else {
					setReceiveWalletTransferStatus('error')
					setReceiveWalletStatusError(result.error)
				}
				return
			}

			if (result.auth) {
				await postAuth(result.auth)
				return
			}

			// Native shell: wait for auth (EOA EIP-3009) or tx (Smart Wallet transfer); balance is fallback.
			setReceiveWalletTransferStatus('waiting')
			type Race =
				| { kind: 'auth'; auth: ReceiveUsdc3009Auth }
				| { kind: 'tx'; txHash: string }
				| { kind: 'balance'; display: string }
				| { kind: 'timeout' }
				| { kind: 'aborted' }
				| { kind: 'balance_error'; message: string }

			const race = await new Promise<Race>((resolve) => {
				let settled = false
				const done = (value: Race) => {
					if (settled) return
					settled = true
					unsubAuth()
					unsubTx()
					abort.signal.removeEventListener('abort', onAbort)
					resolve(value)
				}
				const unsubAuth = subscribeReceiveUsdcAuth((auth) => {
					done({ kind: 'auth', auth })
				})
				const unsubTx = subscribeReceiveUsdcTx((txHash) => {
					done({ kind: 'tx', txHash })
				})
				const onAbort = () => done({ kind: 'aborted' })
				abort.signal.addEventListener('abort', onAbort)
				void waitForBaseUsdcArrival({
					eoa: address,
					baselineRaw: baselineRaw ?? 0n,
					minIncrease6: parsed.amount6,
					signal: abort.signal,
				}).then((outcome) => {
					if (outcome.status === 'cancelled') {
						done({ kind: 'aborted' })
						return
					}
					if (outcome.status === 'arrived') {
						done({ kind: 'balance', display: outcome.balanceDisplay })
						return
					}
					if (outcome.status === 'timeout') {
						done({ kind: 'timeout' })
						return
					}
					done({
						kind: 'balance_error',
						message: outcome.message || tu('receive_wallet_error_title'),
					})
				})
			})

			if (race.kind === 'aborted') {
				setReceiveWalletTransferStatus((prev) => (prev === 'canceled' ? prev : 'canceled'))
				return
			}
			if (race.kind === 'auth') {
				await postAuth(race.auth)
				return
			}
			if (race.kind === 'tx') {
				// Smart Wallet already broadcast USDC.transfer; wait for Beamio EOA credit.
				const outcome = await waitForBaseUsdcArrival({
					eoa: address,
					baselineRaw: baselineRaw ?? 0n,
					minIncrease6: parsed.amount6,
					signal: abort.signal,
				})
				if (abort.signal.aborted || outcome.status === 'cancelled') {
					setReceiveWalletTransferStatus((prev) => (prev === 'canceled' ? prev : 'canceled'))
					return
				}
				if (outcome.status === 'arrived') {
					finishSuccessFromBalance(outcome.balanceDisplay)
					return
				}
				if (outcome.status === 'timeout') {
					setReceiveWalletTransferStatus('error')
					setReceiveWalletStatusError(tu('receive_wallet_timeout'))
					return
				}
				setReceiveWalletTransferStatus('error')
				setReceiveWalletStatusError(outcome.message || tu('receive_wallet_error_title'))
				return
			}
			if (race.kind === 'balance') {
				finishSuccessFromBalance(race.display)
				return
			}
			if (race.kind === 'timeout') {
				setReceiveWalletTransferStatus('error')
				setReceiveWalletStatusError(tu('receive_wallet_timeout'))
				return
			}
			setReceiveWalletTransferStatus('error')
			setReceiveWalletStatusError(race.message)
		} catch (err) {
			if (abort.signal.aborted) {
				setReceiveWalletTransferStatus('canceled')
				return
			}
			setReceiveWalletTransferStatus('error')
			setReceiveWalletStatusError(
				err instanceof Error && err.message ? err.message : tu('receive_wallet_error_title'),
			)
		} finally {
			if (receiveWalletAbortRef.current === abort) {
				receiveWalletAbortRef.current = null
			}
			setOpeningReceiveWalletId(null)
		}
	}, [
		abortReceiveWalletWatch,
		openingReceiveWalletId,
		receiveWalletAmount,
		receiveWalletEoa,
		receiveWalletTransferStatus,
		selectedReceiveWallet,
		usdcbalance,
	])

	const openReceiveSheetTap = useReliableTapHandler(handleAddFunds)
	const openReceiveFromWalletTap = useReliableTapHandler(openReceiveFromWallet)
	const openCoinbaseAmountViewTap = useReliableTapHandler(openCoinbaseAmountView)
	const openPayCodeSheet = useCallback(() => {
		setPayReceiveView('tabs')
		setPayReceiveQrMode('pay')
		setShowPayReceiveSheet(true)
		setShowFooter(false)
	}, [setShowFooter])
	const payCodeTouchHandledRef = useRef(false)
	const openPayCodeSheetTap = {
		onClick: () => {
			if (payCodeTouchHandledRef.current) {
				payCodeTouchHandledRef.current = false
				return
			}
			openPayCodeSheet()
		},
		onTouchEnd: (event: TouchEvent<HTMLButtonElement>) => {
			event.preventDefault()
			payCodeTouchHandledRef.current = true
			openPayCodeSheet()
			window.setTimeout(() => {
				payCodeTouchHandledRef.current = false
			}, 500)
		},
	}

	/** 余额卡：白底 + 渐变描边 */
	function BalanceCard() {
		const [showSetup, setShowSetup] = useState(false)

		// 🔁 用你真实的 currency state 替换

		const options = useMemo(
			() => [
				{ value: 'USD' as const, label: 'USD', hint: 'US Dollar' },
				{ value: 'CAD' as const, label: 'CAD', hint: 'Canadian Dollar' },
				{ value: 'EUR' as const, label: 'EUR', hint: 'Euro' },                 // 👈 欧元
				{ value: 'JPY' as const, label: 'JPY', hint: 'Japanese Yen' },
				{ value: 'CNY' as const, label: 'CNY', hint: 'Chinese Yuan' },
				{ value: 'HKD' as const, label: 'HKD', hint: 'Hong Kong Dollar' },     // 👈 港币
				{ value: 'TWD' as const, label: 'TWD', hint: 'New Taiwan Dollar' },    // 👈 台币
				{ value: 'SGD' as const, label: 'SGD', hint: 'Singapore Dollar' },     // 👈 新加坡币
			],
			[]
		)

		const closeSetup = () => setShowSetup(false)

		const chooseCurrency = (v: ICurrency) => {

			setCurrency(v)
			// handleSaveAvatar(v)
			// 轻微延迟，保证点击反馈先出现
			setTimeout(() => setShowSetup(false), 80)
			
		}

		return (
			<div className="rounded-3xl bg-gradient-to-br from-[#1b6dff] via-[#6d3dff] to-[#f54b8b] p-4 shadow-lg mb-4 overflow-hidden">
				{/* 顶部：标题 + Base 标识 */}
				<div className="flex items-center justify-between mb-4 w-full max-w-[640px] px-4">
					<div className="text-xs font-medium text-white/80">
						Beamio Balance
					</div>

					<div className="flex items-center gap-1 text-white">
						
						<button
							type="button"
							className="
								inline-flex items-center justify-center
								w-7 h-7
								rounded-full
								border border-white/60
								bg-transparent
								transition
								hover:bg-white/10
								active:scale-[0.95]
								focus:outline-none
								focus-visible:ring-2
								focus-visible:ring-white/40
							"
							onClick={reflashProcess}
							disabled={reflash}
						>
							<IpfsImg
								src={base_icon}
								alt="Base"
								className={[
									"w-5 h-5 object-contain",
									reflash ? "animate-spin opacity-80" : ""
								].join(" ")}
							/>
						</button>
						<span className="text-[15px] font-medium tracking-wide">
							{tu('usdc_on_base')}
						</span>
					</div>
				</div>

				{/* 固定高度视口 */}
				<div className="relative">
					<div
						className={`
							flex w-[200%] h-full
							transition-transform duration-300 ease-out
							${showSetup ? '-translate-x-1/2' : 'translate-x-0'}
						`}
					>
						{/* ===== Page A：主内容 ===== */}
						<div className="w-1/2 h-full flex justify-center">
  							<div className="w-full max-w-[640px] px-4 mb-2">
							{/* 金额 + Setup（右侧） */}
							<div className="mb-4 flex items-center justify-between">
								<div>
									<button
										type="button"
										className="
											inline-flex
											items-center
											rounded-full          /* ⭐ 半圆 / 胶囊 */
											border border-white/30
											bg-white/0
											px-4 py-2
											text-left
											transition
											hover:bg-white/10
											active:scale-[0.98]
											focus:outline-none
											focus-visible:ring-2
											focus-visible:ring-white/40
										"
										onClick={() => setShowSetup(true)}
									>
										<div className="text-3xl font-semibold text-white tabular-nums leading-tight">
											{formatFiat()}
										</div>
									</button>

									<div className="mt-1 flex items-center text-[16px] text-white/80">
										<div className="relative mr-2 flex-shrink-0">
											<IpfsImg
												src={usdcIcon}
												alt="USDC"
												className="w-5 h-5 rounded-full"
											/>
											<IpfsImg
												src={baseIcon}
												alt="Base"
												className="
													w-3 h-3
													absolute -bottom-0.5 -right-0.5
													rounded-full
													border border-white dark:border-slate-900
												"
											/>
										</div>
										<span>
											{homeWalletUsdcTotal.toFixed(4)}
										</span>
									</div>
								</div>

								
							</div>

							{/* Gas sponsored */}
							<div className="flex justify-end mb-4">
								<div className="inline-flex items-center gap-2 rounded-full bg-white/20 px-3 py-1.5 backdrop-blur-sm">
									<Sparkles
										className="w-4 h-4 text-amber-500"
										strokeWidth={2.2}
									/>
									<span className="text-[11px] font-medium text-white">
										Gas sponsored
									</span>
								</div>
							</div>

							{/* 操作按钮 */}
							<div className="flex items-center gap-2 mt-1">
								<button
									type="button"
									data-touch-priority="1"
									{...openReceiveSheetTap}
									className={`
										flex-1 flex items-center justify-center gap-1.5
										py-3 rounded-full
										bg-white/15
										text-[10px] font-medium text-white
										active:bg-white/20 transition
										${HOME_TOUCH_BUTTON_CLASS}
									`}
								>
									<PlusCircle className="h-4 w-4 text-white/90" />
									<span>{tu('add_funds')}</span>
								</button>

								<button
									type="button"
									onClick={handleCashOut}
									className="
										flex-1 flex items-center justify-center gap-1.5
										py-3 rounded-full
										bg-white/10
										text-[10px] font-medium text-white
										hover:bg-white/15 transition
									"
								>
									<ArrowDownCircle className="h-4 w-4 text-white/90" />
									<span>{tu('cash_out')}</span>
								</button>
							</div>
						</div>
						</div>

						{/* ===== Page B：Setup ===== */}
						{
							showSetup && <div className="w-1/2 px-4 overflow-y-auto h-[170px]" data-ignore-footer-scroll="1">
							

							<div className="space-y-2">
								{[
									// ⭐ 已选中的永远放第一
									...options.filter(opt => opt.value === currency),
									// 其余的保持原顺序
									...options.filter(opt => opt.value !== currency),
								].map(opt => {
									const active = currency === opt.value

									return (
										<button
											key={opt.value}
											type="button"
											onClick={() => chooseCurrency(opt.value)}
											className={`
												w-full flex items-center justify-between
												rounded-xl px-3 py-1.5
												backdrop-blur
												transition
												${active
													? 'bg-white/25'
													: 'bg-white/12 hover:bg-white/18'}
											`}
										>
											<div className="text-left">
												<div className="text-[12px] font-semibold text-white">
													{opt.label}
												</div>
												<div className="text-[11px] leading-tight text-white/75">
													{opt.hint}
												</div>
											</div>

											<div className="w-8 h-8 flex items-center justify-center rounded-full bg-white/10">
												{active ? (
													<Check className="w-4 h-4 text-white" />
												) : (
													<span className="text-[11px] text-white/70">
														{opt.value}
													</span>
												)}
											</div>
										</button>
									)
								})}
							</div>
						</div>
						}
						
					</div>
				</div>
			</div>
		)
	}

	const ButtonArea = () => {
		return (
			<div className="flex gap-3 mt-4">
				<button
					className="flex-1 h-9 rounded-full bg-white text-sm font-semibold text-[#1562f0] shadow-md focus:outline-none focus-visible:ring-2 focus-visible:ring-[#1562f0] focus-visible:ring-offset-2"
					onClick={() => {
						setShowAlphaHowItWorks('支付')
					}}
				>{tu('send')}</button>
				<button
					className="flex-1 h-9 rounded-full border border-[#1562f0] text-sm font-semibold text-[#1562f0] bg-white/10 shadow-md focus:outline-none focus-visible:ring-2 focus-visible:ring-[#1562f0] focus-visible:ring-offset-2"
					onClick={() => {
						setPayTag('request')
						navigate('/Pay')
					}}
				>{tu('request')}</button>
			</div>	
		)
	}

	const Claim02Pannel = () => {
		return (
			<section className="mb-4">
				<div className="rounded-3xl bg-gradient-to-r from-[#ff8a3c] via-[#f7478f] to-[#8b5cf6] px-5 py-4 text-white shadow-md">
					<div className="flex items-center gap-2">
					<span className="text-lg">🔥</span>
					<div className="flex flex-col">
						<span className="text-sm font-semibold mb-1">
							0.2 USDC added to your wallet
						</span>
						<span className="text-xs text-white/90 mb-4">
							Use this to try a few small test transfers with friends or family. For everyday payments, you can add more USDC later.
						</span>
					</div>
					</div>
					<div className="flex flex-wrap gap-2 mt-1">
					<button className="flex-1 h-9 rounded-full border border-white/60 text-xs font-medium bg-white/10"
						onClick={() => {
							setShowAlphaHowItWorks('搜索')
						}}
					>
						Start a payment
					</button>
					<button className="flex-1 h-9 rounded-full bg-white text-xs font-semibold text-orange-500"
						onClick={() => {
							setShowAlphaHowItWorks('BeamioTestBalance')
						}}
					>
						About this 0.2 USDC
					</button>
					</div>
				</div>
			</section>
		)
	}

	useEffect(() => {

		if (!showLinkPay) {
			return
		}
		
		if (recipient && !power) {
			navigate('/Pay')
			return
		}

		if ((secureCode || (amt && code && recipient)) && !power) {
			navigate('/Browser')
			return
		}

	
	}, [showLinkPay])


	/** 顶部左侧胶囊：beamioTag 协议（对齐 BeamioPayMe / beamio-capsule）— 头像优先 `image`，否则 `getImg(tag)`；展示单一 `@` + tag */
	const { homeBeamioTagLabel, homeCapsuleAvatarSrc } = useMemo(() => {
		// Display only: the React state first, then the stored wallet name (set before the server call resolves).
		// Offline or a failed lookup: the BeamioTag cached on this device, then the short address. Never a fixed name.
		const normalized = homeAccountName(beamio?.accountName, CoNET_Data?.beamio?.accountName, deviceCachedBeamioTagFor(profiles?.[0]?.keyID))
		const label = homeDisplayLabel(normalized, profiles?.[0]?.keyID)
		const img = beamio?.image != null ? String(beamio.image).trim() : ''
		const src = img || getImg(normalized || profiles?.[0]?.keyID)
		return { homeBeamioTagLabel: label, homeCapsuleAvatarSrc: src }
	}, [beamio?.accountName, beamio?.image, profiles])

	/** CashTrees 卡片区：AA 短地址；Total CAD = (EOA+AA) USDC × BeamioOracle(USDC→CAD) + 基础设施卡 points 按卡币种折 CAD */
	const cashTreesCardDisplay = useMemo(() => {
		const aaFull = (profiles?.[0]?.aaAccount ?? '').trim()
		const d = currencyData as Record<string, number> | undefined
		const cadPerUsdc =
			topUpOracleCadPerUsdc != null && topUpOracleCadPerUsdc > 0
				? topUpOracleCadPerUsdc
				: (Number(d?.CAD) || 1.35) * (Number(d?.USDC) || 1)
		const eoaU = Math.max(0, Number(usdcbalance) || 0)
		const aaU = Math.max(0, Number(aaAccountUsdcBalance) || 0)
		const totalUsdc =
			(Number.isFinite(eoaU) ? Math.max(0, eoaU) : 0) + (Number.isFinite(aaU) ? Math.max(0, aaU) : 0)
		const cadFromUsdc = totalUsdc * cadPerUsdc
		const ptsHuman = Number(cashTreesWalletSnapshot?.points0 ?? '0')
		const safePts = Number.isFinite(ptsHuman) ? Math.max(0, ptsHuman) : 0
		const pCur = (cashTreesWalletSnapshot?.pointsCurrency ?? 'CAD').toUpperCase()
		let pointsCad = 0
		if (safePts > 0) {
			if (pCur === 'CAD') {
				pointsCad = safePts
			} else if (pCur === 'USDC') {
				pointsCad = safePts * cadPerUsdc
			} else {
				const targetPerUsd = Number(d?.CAD) > 0 ? Number(d?.CAD) : 1.35
				const srcRaw = d?.[pCur]
				const srcPerUsd = typeof srcRaw === 'number' && srcRaw > 0 ? srcRaw : 1
				pointsCad = safePts * (targetPerUsd / srcPerUsd)
			}
		}
		const totalCad = cadFromUsdc + pointsCad
		const [whole, frac = '00'] = totalCad.toFixed(2).split('.')
		return { aaFull, aaShort: fmtAddr(aaFull), whole, frac }
	}, [
		profiles?.[0]?.aaAccount,
		currencyData,
		topUpOracleCadPerUsdc,
		usdcbalance,
		aaAccountUsdcBalance,
		cashTreesWalletSnapshot,
	])

	const copyCashTreesAaAddress = async () => {
		if (!cashTreesCardDisplay.aaFull) return
		try {
			await navigator.clipboard.writeText(cashTreesCardDisplay.aaFull)
			setAaAddrCopied(true)
			window.setTimeout(() => setAaAddrCopied(false), 2000)
		} catch {
			// ignore
		}
	}

	useEffect(() => {
		resyncLayerPointerEvents()
	}, [
		resyncLayerPointerEvents,
	])

	const openCashTreesBalanceSheet = () => {
		setShowCashTreesBalanceDetails(true)
		setShowFooter(false)
	}

	const closeCashTreesBalanceSheet = () => {
		setShowCashTreesBalanceDetails(false)
		setShowFooter(true)
		setCashTreesBalanceError(null)
	}

	const formatCashTreesUsd2 = (raw: string | null | undefined) => {
		const n = Number(raw ?? '')
		if (!Number.isFinite(n)) return '—'
		return `$${n.toFixed(2)}`
	}

	useEffect(() => {
		if (!showCashTreesBalanceDetails) return
		setCashTreesSheetEoaUsdc(String(usdcbalance))
		setCashTreesSheetAaUsdc(aaAccountUsdcBalance)
	}, [showCashTreesBalanceDetails, usdcbalance, aaAccountUsdcBalance])

	useEffect(() => {
		if (!showCashTreesBalanceDetails || !profiles?.[0]) return
		const profile = profiles[0]
		let cancelled = false
		setCashTreesBalanceLoading(true)
		setCashTreesBalanceError(null)
		setCashTreesSheetPoints0(null)
		loadCashTreesPointsSnapshot(profile)
			.then((snap) => {
				if (cancelled) return
				setCashTreesSheetPoints0(snap.points0)
			})
			.catch((e: unknown) => {
				if (!cancelled) setCashTreesBalanceError(e instanceof Error ? e.message : 'Failed to load balances')
			})
			.finally(() => {
				if (!cancelled) setCashTreesBalanceLoading(false)
			})
		return () => {
			cancelled = true
		}
	}, [showCashTreesBalanceDetails, profiles?.[0]?.keyID])

	const closePayReceiveSheet = useCallback(() => {
		setShowPayReceiveSheet(false)
		setPayReceiveView('fund')
		setPayReceiveQrMode('receive')
		resetPayReceiveAuxState()
		setShowFooter(true)
		const state = location.state as { fundSheetFromWallet?: boolean } | null
		if (state?.fundSheetFromWallet) navigate('/wallet', { replace: true })
	}, [location.state, navigate, resetPayReceiveAuxState, setShowFooter])
	closePayReceiveSheetRef.current = closePayReceiveSheet

	const closePayReceiveSheetTap = useReliableTapHandler(closePayReceiveSheet)
	const closeCoinbaseOnrampCheckoutTap = useReliableTapHandler(closeCoinbaseOnrampCheckout)
	const continueCoinbaseOnrampCheckoutTap = useReliableTapHandler(() => {
		void continueCoinbaseOnrampCheckout()
	})
	const payReceiveUsesPayChrome = payReceiveView === 'tabs' && payReceiveQrMode === 'pay'
	const payReceiveUsesFundChrome =
		payReceiveView === 'fund' ||
		payReceiveView === 'qr' ||
		payReceiveView === 'wallets' ||
		payReceiveView === 'wallet-amount' ||
		payReceiveView === 'coinbase'
	const receiveWalletTransferStatusOpen = receiveWalletTransferStatus !== 'idle'
	const closeReceiveWalletTransferStatusTap = useReliableTapHandler(closeReceiveWalletTransferStatus)
	const fundWalletOptionClass = `flex w-full items-center justify-between gap-4 rounded-[1.35rem] border border-[#e8eaed] bg-white px-4 py-[1.05rem] text-left shadow-[0_1px_2px_rgba(15,23,42,0.04)] transition active:scale-[0.99] active:bg-gray-50 dark:border-slate-700 dark:bg-slate-800 dark:active:bg-slate-700 ${HOME_TOUCH_BUTTON_CLASS}`
	const receiveWalletPickerRowClass = `flex w-full items-center justify-between gap-4 rounded-[1.35rem] bg-[#f2f2f7] px-5 py-[1.15rem] text-left transition active:scale-[0.99] active:bg-[#e8e8ed] dark:bg-slate-800 dark:active:bg-slate-700 ${HOME_TOUCH_BUTTON_CLASS}`

	const payRelayDeadlineUnix = useMemo(() => {
		if (!payRelayQRPayload?.deadline) return NaN
		const n = parseInt(String(payRelayQRPayload.deadline), 10)
		return Number.isFinite(n) ? n : NaN
	}, [payRelayQRPayload])

	const payQrDisplayValue = useMemo(
		() =>
			payRelayQRPayload
				? encodeOpenContainerRelayQrPayload(payRelayQRPayload)
				: '',
		[payRelayQRPayload]
	)

	/** Pay tab：Open Relay QR 剩余有效期（与 payTemp1 顶部倒计时一致） */
	useEffect(() => {
		if (!showPayReceiveSheet || payReceiveView !== 'tabs' || payReceiveQrMode !== 'pay' || !Number.isFinite(payRelayDeadlineUnix)) {
			return
		}
		let cancelled = false
		let timer: number | undefined
		const tick = () => {
			if (cancelled) return
			setPayRelaySecondsLeft(Math.max(0, payRelayDeadlineUnix - Math.floor(Date.now() / 1000)))
			timer = window.setTimeout(tick, 1000) as unknown as number
		}
		tick()
		return () => {
			cancelled = true
			if (timer !== undefined) window.clearTimeout(timer)
		}
	}, [showPayReceiveSheet, payReceiveView, payReceiveQrMode, payRelayDeadlineUnix])

	useEffect(() => {
		if (!showPayReceiveSheet || payReceiveView !== 'tabs' || payReceiveQrMode !== 'pay') return
		const compute = () => {
			const vh = window.innerHeight
			const vw = window.innerWidth
			const reserved = 52 + 156 + 100 + 20 + 40
			const maxByH = Math.floor(vh - reserved)
			const maxByW = vw - 64
			let s = Math.min(256, maxByH, maxByW - 48)
			s = Math.max(152, Math.round(s / 8) * 8)
			setPaySheetQrSize((prev) => (Math.abs(prev - s) < 4 ? prev : s))
		}
		const onResize = () => requestAnimationFrame(compute)
		onResize()
		window.addEventListener('resize', onResize)
		return () => window.removeEventListener('resize', onResize)
	}, [showPayReceiveSheet, payReceiveView, payReceiveQrMode])

	/** Pay tab：打开时签署一次 Open Relay QR（5 分钟有效，不自动重签） */
	useEffect(() => {
		if (!showPayReceiveSheet || payReceiveView !== 'tabs' || payReceiveQrMode !== 'pay') {
			setPayRelaySecondsLeft(0)
			return
		}
		const profile = profiles?.[0]
		// A shell without the chat capability signs nothing and shows no pay QR.
		if (!profile?.privateKeyArmor || identityEntryDisabled) {
			setPayRelayQRPayload(null)
			setPayRelayQRLoading(false)
			setPayRelaySecondsLeft(0)
			return
		}
		let cancelled = false

		void (async () => {
			setPayRelayQRLoading(true)
			setPayRelayQRPayload(null)
			try {
				const aaAccount = await ensureConetAaForProfileAndPersist(profile, setProfiles)
				if (!aaAccount) throw new Error('CoNET Smart Account is not available')
				const payload = await signAAtoEOA_USDC_with_BeamioContainerMainRelayedOpenOnConet(
					{ privateKeyArmor: profile.privateKeyArmor, aaAccount },
					'0',
					{ deadlineSeconds: PAY_RELAY_QR_TTL_SECONDS }
				)
				if (!cancelled) setPayRelayQRPayload(payload)
			} catch (e) {
				console.error('[Home] signAAtoEOA_USDC_with_BeamioContainerMainRelayedOpenOnConet failed:', e)
				if (!cancelled) setPayRelayQRPayload(null)
			} finally {
				if (!cancelled) setPayRelayQRLoading(false)
			}
		})()

		return () => {
			cancelled = true
			setPayRelayQRPayload(null)
			setPayRelayQRLoading(false)
		}
	}, [showPayReceiveSheet, payReceiveView, payReceiveQrMode, profiles?.[0]?.privateKeyArmor, profiles?.[0]?.aaAccount, setProfiles, identityEntryDisabled])

	/** Scan to Pay：轮询 CoNET AA openRelayedNonce；商户 relay 消耗本 QR 签名 nonce 后自动关闭 */
	useEffect(() => {
		if (!showPayReceiveSheet || payReceiveView !== 'tabs' || payReceiveQrMode !== 'pay' || !payRelayQRPayload) return

		const aaAccount = payRelayQRPayload.account
		if (!aaAccount || !ethers.isAddress(aaAccount) || !payRelayQRPayload.nonce) return

		let signedNonce: bigint
		try {
			signedNonce = BigInt(payRelayQRPayload.nonce)
		} catch {
			return
		}

		let cancelled = false
		let timer: ReturnType<typeof setTimeout> | undefined
		const POLL_MS = 4000

		const poll = async () => {
			if (cancelled) return
			try {
				const storedNonce = await readContainerNonceFromAAStorage(
					conetDepinProvider,
					aaAccount,
					'openRelayed'
				)
				if (cancelled) return
				if (storedNonce > signedNonce) {
					closePayReceiveSheet()
					return
				}
			} catch (e) {
				console.warn('[Home] Scan to Pay openRelay nonce poll failed:', e)
			}
			if (!cancelled) {
				timer = setTimeout(() => {
					void poll()
				}, POLL_MS)
			}
		}

		void poll()

		return () => {
			cancelled = true
			if (timer !== undefined) clearTimeout(timer)
		}
	}, [showPayReceiveSheet, payReceiveView, payReceiveQrMode, payRelayQRPayload, closePayReceiveSheet])

	/** Android WebView：Activate 场景下外层 overflow-hidden + flex 常导致滚动视口高度塌成一条；原生壳内改为单层 flex 链 */
	const homeScrollUsesSingleFlexChain = isCashTreesNativeWebView()

	/** Hub Universal Cash：EOA = Base-USDC + CoNET-USDC；AA 仅 CoNET-USDC（Base Consumer AA 已弃用，不计入） */
	const homeHubWalletUsdcDisplay = useMemo(() => {
		const baseEoa = Math.max(0, Number(usdcbalance) || 0)
		const conetEoa = Math.max(0, Number(conetWalletBalances?.usdc) || 0)
		const conetAa = Math.max(0, Number(conetAaWalletBalances?.usdc) || 0)
		return formatDigitalAssetDisplay(baseEoa + conetEoa + conetAa, { prefix: '$' })
	}, [usdcbalance, conetWalletBalances?.usdc, conetAaWalletBalances?.usdc])

	const homeHubMerchantCad = useMemo(() => {
		const d = currencyData as Record<string, number>
		const cadPerUsdc = (Number(d.CAD) || 1.35) * (Number(d.USDC) || 1)
		let pointsCad = 0
		for (const [cardKey, entry] of Object.entries(myBrandCardDetails)) {
			if (isCardExcludedFromDisplay(cardKey)) continue
			const assets = entry?.assets
			if (!assets) continue
			const pts = Number(assets.points ?? 0)
			if (!Number.isFinite(pts) || pts <= 0) continue
			const pCur = (assets.cardCurrency ?? 'CAD').toUpperCase()
			if (pCur === 'CAD') {
				pointsCad += pts
			} else if (pCur === 'USDC') {
				pointsCad += pts * cadPerUsdc
			} else {
				const targetPerUsd = Number(d.CAD) > 0 ? Number(d.CAD) : 1.35
				const srcRaw = d[pCur]
				const srcPerUsd = typeof srcRaw === 'number' && srcRaw > 0 ? srcRaw : 1
				pointsCad += pts * (targetPerUsd / srcPerUsd)
			}
		}
		return cadPartsFromNumber(pointsCad)
	}, [myBrandCardDetails, currencyData])

	const homeHubRewardPtsDisplay = useMemo(() => {
		let total = 0
		for (const [cardKey, entry] of Object.entries(myBrandCardDetails)) {
			if (isCardExcludedFromDisplay(cardKey)) continue
			total += rewardPointsTotal(entry?.assets)
		}
		const formatted = Math.max(0, total).toLocaleString('en-US', {
			maximumFractionDigits: 2,
			minimumFractionDigits: 2,
		})
		return `${formatted} PT`
	}, [myBrandCardDetails])

	const merchantGiftCardOptions = useMemo((): MerchantGiftCardOption[] => {
		const out: MerchantGiftCardOption[] = []
		for (const uc of myBrandCards) {
			if (isCardExcludedFromDisplay(uc.cardAddress)) continue
			const addrKey = uc.cardAddress.toLowerCase()
			const detail = myBrandCardDetails[addrKey]
			const pts = Number(detail?.assets?.points ?? 0)
			if (!Number.isFinite(pts) || pts <= 0) continue
			const title = pickMerchantCardListTitle({
				workerName: resolveName(uc.cardAddress),
				metaName: detail?.meta?.name,
				chainName: uc.name,
			})
			out.push({
				cardAddress: uc.cardAddress,
				title,
				points: pts,
				currency: detail?.assets?.cardCurrency ?? uc.currency ?? 'CAD',
			})
		}
		return out.sort((a, b) => b.points - a.points)
	}, [myBrandCards, myBrandCardDetails, resolveName])

	const merchantGiftEnabled = useMemo(() => {
		if (merchantGiftCardOptions.length > 0) return true
		const cad = Number(`${homeHubMerchantCad.whole}.${homeHubMerchantCad.frac}`)
		return Number.isFinite(cad) && cad > 0
	}, [merchantGiftCardOptions.length, homeHubMerchantCad])

	const closeMerchantGiftSheet = useCallback(() => {
		setShowMerchantGiftSheet(false)
		setShowFooter(true)
	}, [setShowFooter])

	const openMerchantGiftSheetTap = useReliableTapHandler(() => {
		if (!merchantGiftEnabled || merchantGiftCardOptions.length === 0) return
		setShowMerchantGiftSheet(true)
		setShowFooter(false)
	})

	return (
		<div
			className="
		relative box-border flex min-h-[100dvh] w-full min-w-0 max-w-full flex-1 flex-col overflow-x-hidden overflow-y-hidden overscroll-x-none bg-[#eef7ff] pb-[env(safe-area-inset-bottom,0px)] pl-[env(safe-area-inset-left,0px)] pr-[env(safe-area-inset-right,0px)] text-[#080b58] dark:text-slate-100
		"
			style={{
				backgroundImage: 'radial-gradient(circle at 70% 17%, rgba(77,166,255,.34), transparent 24%), radial-gradient(circle at 70% 72%, rgba(74,151,255,.16), transparent 25%), linear-gradient(150deg, #f8fcff 0%, #eef8ff 52%, #f8fbff 100%)',
			}}
		>
			{/* 0.53.102: the notices sit below the fixed wallet capsule (top max(1rem, safe-area), about 58px tall). The stack starts at the same
				clearance as the scroll area's top spacer, and `empty:hidden` keeps it at zero height while no notice is shown. */}
			<div
				className="empty:hidden"
				style={{ paddingTop: 'calc(max(1rem, env(safe-area-inset-top, 0px)) + 5rem)' }}
				data-home-notice-stack
			>
				<HomeBridgeHandoffNotice />
				<ShellSyncNotice />
			</div>
			{/* <div className="px-5 pt-6 flex flex-col gap-2">
				<button
					type="button"
							className={styles.headerBtn}
							aria-label={tu('toggle_theme')}
							onClick={() => setDarkModle(!darkModle)}
				>
					<span className={styles.headerBtnIcon}>
						{darkModle ? <LightDrakMode /> : <LightDrakModeBlue />}
					</span>
				</button>
			</div> */}
			{/* 顶部栏：指针事件由 useScrollCapsuleOpacity 按 opacity 同步控制，兼容原生 WebView。 */}
			{!openSearch && (
				<div
					className="pointer-events-none fixed inset-x-0 z-30 px-3 sm:px-5"
					style={{
						// 与下方主内容顶部占位一致；WebView 常返回 safe-area 0，需至少 1rem 与浏览器+PWA 视觉对齐
						top: 'max(1rem, env(safe-area-inset-top, 0px))',
					}}
				>
				<div
					ref={setCapsuleLayerRef}
					className="mx-auto grid w-full max-w-lg grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 transition-opacity duration-300"
				>
					<button
						type="button"
						onClick={() => navigate('/myWallet')}
						className="pointer-events-auto flex min-w-0 max-w-full items-center justify-self-start"
						data-capsule-interactive
						data-touch-priority="1"
						aria-label="Open wallet"
					>
						<div className="flex min-w-0 max-w-full items-center gap-2.5 rounded-full border border-slate-100/90 bg-white py-2 pl-2 pr-4 shadow-[0_4px_24px_rgba(15,23,42,0.08)] transition-transform group active:scale-[0.98] dark:border-slate-700/80 dark:bg-slate-800">
							<div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full bg-slate-100 ring-1 ring-inset ring-slate-200/80 dark:bg-slate-700/80 dark:ring-slate-600/80">
								<IpfsImg
									src={homeCapsuleAvatarSrc}
									alt=""
									className="h-full w-full object-cover"
									draggable={false}
								/>
							</div>
							<span className="min-w-0 truncate text-[15px] font-bold tracking-tight text-[#0F172A] dark:text-slate-100">
								{homeBeamioTagLabel}
							</span>
						</div>
					</button>
					<div
						className="pointer-events-none min-w-0 max-w-[28vw] justify-self-center min-[400px]:max-w-[min(40vw,10rem)]"
						aria-hidden
					/>
					<div className="relative z-10 flex shrink-0 items-center justify-self-end gap-1.5">
						<HomeLanguageSelector />
						
					</div>
				</div>
				</div>
			)}

			{/*
				默认：外层 overflow-hidden + 内层 overflow-y-auto。
				Activate Wallet：去掉外层 overflow-hidden，并对滚动层写 flex: 1 1 0% + minHeight: 0，避免 Android WebView 可视区域塌条只露出顶部胶囊。
			*/}
			<div
				className={
					homeScrollUsesSingleFlexChain
						? 'flex min-h-0 w-full min-w-0 max-w-full flex-1 flex-col overflow-x-hidden'
						: 'flex min-h-0 w-full min-w-0 max-w-full flex-1 flex-col overflow-hidden'
				}
			>
				<div
					data-home-main-scroll
					ref={setScrollRef}
					onScroll={onCapsuleScroll}
					className={
						homeScrollUsesSingleFlexChain
							? 'flex min-h-0 w-full min-w-0 max-w-full flex-1 flex-col overflow-x-hidden overflow-y-auto overscroll-x-none overscroll-y-contain pb-24 [overflow-anchor:none]'
							: 'flex min-h-0 w-full min-w-0 max-w-full flex-1 flex-col overflow-x-hidden overflow-y-auto overscroll-x-none overscroll-y-contain pb-44 [overflow-anchor:none]'
					}
					style={
						homeScrollUsesSingleFlexChain
							? {
									WebkitOverflowScrolling: 'touch',
									flex: '1 1 0%',
									minHeight: 0,
									overflowX: 'hidden',
									overscrollBehaviorX: 'none',
								}
							: {
									WebkitOverflowScrolling: 'touch',
									overflowX: 'hidden',
									overscrollBehaviorX: 'none',
								}
					}
				>
					{!openSearch && (
						<div className="w-full shrink-0 overflow-x-hidden">
							{/* 顶部留白：与固定胶囊 top 同源 max(1rem, safe-area) + 5rem；避免 WebView 下 safe-area=0 时面板贴顶 */}
							<div
								className="shrink-0"
								style={{
									minHeight: 'calc(max(1rem, env(safe-area-inset-top, 0px)) + 5rem)',
								}}
							/>

							<div className="relative mx-auto w-full min-w-0 max-w-lg self-center space-y-8 px-3 pt-2 sm:px-5">
							<section
								className="relative mb-[50px] grid w-full min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-3"
								style={{ containerType: 'inline-size' }}
							>
								<div className="relative z-10 min-w-0" style={{ containerType: 'inline-size' }}>
									<h2
										className="m-0 max-w-full text-[1.85rem] font-extrabold leading-[1.03] tracking-[-0.06em] text-[#080b58] dark:text-slate-100"
										style={{ fontSize: 'clamp(1.7rem, 17.5cqi, 3.75rem)' }}
									>
										One QR.
										<span className="block bg-gradient-to-b from-[#63b9ff] to-[#0560f6] bg-clip-text text-transparent">
											More
											<br />
											Possibilities.
										</span>
									</h2>
									<p
										className="mb-3 mt-[0.45em] text-[0.875rem] text-[#66749d] dark:text-slate-400"
										style={{ fontSize: 'clamp(0.75rem, 7cqi, 1.5rem)' }}
									>
										Pay. Top up. Earn. Connect.
									</p>
									<span className="block h-1 w-10 rounded bg-[#0866ff]" aria-hidden />
								</div>
								<div className="relative flex w-[min(9.25rem,46cqw)] shrink-0 justify-center">
									<HomeHeroQrRings />
									<div className="relative z-[1] w-full rounded-[clamp(0.75rem,3vw,1.25rem)] bg-white/80 px-[8%] pb-[8%] pt-[11%] text-center shadow-[0_22px_42px_rgba(53,133,205,0.18)] backdrop-blur-[18px] dark:bg-slate-900/90">
										<HomeDecorativeQrMark activateProps={openPayCodeSheetTap} />
										<p className="mt-[0.35em] text-[0.625rem] font-extrabold leading-tight text-[#080b58] dark:text-slate-100">Tap to activate</p>
										<p className="mt-[0.1em] text-[0.5rem] leading-snug text-[#66749d] dark:text-slate-400">
											Generate your secure QR code
										</p>
									</div>
								</div>
							</section>

							<section>
								<div className="mb-3.5 flex items-center justify-between">
									<h2 className="m-0 text-[23px] font-extrabold tracking-[-0.8px] text-[#080b58] dark:text-slate-100">My Store Cards</h2>
									<button
										type="button"
										onClick={() => setShowMyBrandsDrawer(true)}
										className="flex items-center gap-0.5 border-0 bg-transparent text-[14px] font-medium text-[#0866ff]"
									>
										See All
										<ChevronRight size={16} strokeWidth={2.5} />
									</button>
								</div>
								{myBrandCardsPreview.length === 0 ? (
									<p className="rounded-2xl bg-white px-4 py-5 text-sm font-medium text-[#424655] shadow-sm dark:bg-slate-900 dark:text-slate-400">
										{tu('no_merchant_brands_yet')}
									</p>
								) : (
									<div style={{ filter: 'drop-shadow(0 12px 25px rgba(26,53,94,0.14))' }}>
									<div
										className="flex gap-2 overflow-x-auto overscroll-x-contain pb-10 pt-4 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
										style={{ touchAction: 'pan-x pan-y' }}
									>
										{myBrandCardsPreview.map((uc) => {
											const detail = myBrandCardDetails[uc.cardAddress.toLowerCase()]
											const title = pickMerchantCardListTitle({
												workerName: resolveName(uc.cardAddress),
												metaName: detail?.meta?.name,
												chainName: uc.name,
											})
											const photo = pickNonFactoryMerchantAssetUrl(
												pickMerchantCardListIconUrl({
													workerImage: resolveImage(uc.cardAddress),
													meta: detail?.meta,
												}),
											)
											const balanceLine = formatMyBrandBalanceLine(detail, uc.currency ?? 'CAD')
											const ptTotal = rewardPointsTotal(detail?.assets)
											const ptLine = detail === undefined
												? '…'
												: `${ptTotal.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} PT`
											const brandColor = parseDiscoverMerchantBrandColor(
												detail?.meta as Record<string, unknown> | null | undefined,
											) ?? '#1562f0'
											return (
												<HomeStoreBrandCard
													key={uc.cardAddress}
													photo={photo ?? null}
													brandColor={brandColor}
													title={title}
													balanceLine={balanceLine}
													ptLine={ptLine}
													onOpen={() => navigate('/discover', { state: { openDiscoverMerchantCard: uc.cardAddress } })}
												/>
											)
										})}
									</div>
									</div>
								)}
							</section>

							<section>
								<div
									className="flex w-[calc(100%+7rem)] -mx-14 snap-x snap-mandatory overflow-x-auto overscroll-x-contain px-14 pb-16 pt-4 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
									style={{ touchAction: 'pan-x pan-y' }}
									onScroll={(event) => {
										const slide = event.currentTarget.firstElementChild
										const width = slide instanceof HTMLElement ? slide.offsetWidth : event.currentTarget.clientWidth
										if (width <= 0) return
										const next = Math.max(
											0,
											Math.min(HOME_OFFER_PANELS.length - 1, Math.round(event.currentTarget.scrollLeft / width)),
										)
										setOfferPanelIndex((prev) => (prev === next ? prev : next))
									}}
								>
									{HOME_OFFER_PANELS.map((panel) => (
										<article
											key={panel.id}
											className="relative min-h-[232px] w-full min-w-full shrink-0 snap-start overflow-hidden rounded-[28px] border border-white/90 bg-[#e7f4ff] shadow-[0_20px_45px_rgba(57,126,205,0.10)]"
										>
											<img
												src={panel.art}
												alt=""
												onError={retryHomeOfferArtWithAlternateBase}
												className="pointer-events-none absolute inset-y-0 -right-8 h-full w-[70%] max-w-none object-cover object-right"
												draggable={false}
											/>
											<div
												className="pointer-events-none absolute inset-y-0 left-0 w-[52%] bg-gradient-to-r from-[#e7f4ff] from-40% via-[#e7f4ff]/95 to-transparent"
												aria-hidden
											/>
											{/* Same box as the art (cover, right-anchored), so the tags cover the words drawn on its cards.
											    The text stays right of the copy column when a tall card zooms the art. */}
											<div className="pointer-events-none absolute inset-y-0 -right-8 w-[70%] overflow-hidden [container-type:size]">
												<p className="m-0 absolute right-[18.8cqh] top-[7.5%] flex h-[24%] w-[min(38cqh,calc(100%_-_18.8cqh))] items-center justify-end rounded-[2cqh] bg-[#eef6fd] text-[11px] font-semibold leading-[1.15] text-[#1557d6] shadow-[0_0_4px_3px_#eef6fd] [font-size:min(4.2cqh,13px)]">
													<span className="w-[min(100%,calc(74cqw_+_26px_-_18.8cqh))]">{tu(panel.featureKeys[0])}</span>
												</p>
												<p className="m-0 absolute right-[20.9cqh] top-[65.7%] flex h-[24%] w-[min(47.4cqh,calc(100%_-_20.9cqh))] items-center justify-end rounded-[2cqh] bg-[#eef6fd] text-[11px] font-semibold leading-[1.15] text-[#1557d6] shadow-[0_0_4px_3px_#eef6fd] [font-size:min(5cqh,15px)]">
													<span className="w-[min(100%,calc(74cqw_+_26px_-_20.9cqh))]">{tu(panel.featureKeys[1])}</span>
												</p>
											</div>
											<div className="relative z-10 flex min-h-[232px] w-[48%] flex-col justify-center py-5 pl-5 pr-1">
												<h2 className="m-0 text-[22px] font-extrabold leading-[1.05] tracking-[-0.5px] text-[#07064d]">
													{tu(panel.titleKey)}
												</h2>
												<p className="mt-1 text-[15px] font-extrabold leading-tight text-[#0768ff]">
													{tu(panel.accentKey)}
												</p>
												<p className="mt-2 text-[12px] leading-snug text-[#62709d]">{tu(panel.bodyKey)}</p>
												<button
													type="button"
													onClick={() => navigate('/discover', { state: { rewardPtUsdcOnly: true } })}
													className="mt-3 inline-flex w-fit items-center rounded-full bg-[#0866ff] px-4 py-2 text-[14px] font-semibold text-white"
												>
													{tu(panel.ctaKey)}
												</button>
											</div>
										</article>
									))}
								</div>
								{HOME_OFFER_PANELS.length > 1 ? (
									<div className="mt-3 flex items-center justify-center gap-1.5" aria-hidden>
										{HOME_OFFER_PANELS.map((panel, index) => (
											<span
												key={panel.id}
												className={
													index === offerPanelIndex
														? 'h-2 w-2 rounded-full bg-[#0866ff]'
														: 'h-2 w-2 rounded-full bg-[#c7d5e9]'
												}
											/>
										))}
									</div>
								) : null}
							</section>

							{show200OK && (
								<div className="bg-white rounded-[28px] p-5 shadow-sm border border-gray-100">
									<p className="text-[11px] font-semibold tracking-[0.18em] uppercase text-slate-400 mb-1">{tu('beamio_alpha_reward')}</p>
									<h4 className="font-bold text-gray-900">{tu('youve_claimed_0_1_usdc')}</h4>
									<p className="mt-1 text-[11px] text-gray-500 leading-snug">
										{tu('thank_you_for_testing_beamio_on_base_your_beamio_wallet_has_been_funded_with')}{' '}
										<span className="font-semibold text-gray-900">0.1 USDC</span>{' '}
										{tu('so_you_can_try_your_first_gasless_payment')}
									</p>
								</div>
							)}

							{/* Recent Activity - 与 Total Valuation、Send/Receive 同层级，左右边距统一 px-5；bare 无外层圆角/边框/边距，内部控件与上方对齐 */}
							<ActiveHistoryPannelNew
								title={tu('recent_activity')}
								compact
								compactLimit={RECENT_ACTIVITY_PREVIEW_COUNT}
								bare
								sectionTitleClassName="text-lg font-bold tracking-tight text-[#0F172A] dark:text-slate-100"
								viewAllClassName="text-[#1562f0] hover:text-[#0e4cbb]"
								onCompactViewAll={() => navigate('/Pay')}
							/>
						</div>

							<div className="pointer-events-none h-[128px] shrink-0 pb-[env(safe-area-inset-bottom,0px)]" />
						</div>
					)}
				</div>
			</div>




			{/* Receive - BeamioPayMe 底部滑出 */}
			{createPortal(
				<AnimatePresence>
					{showPayMeSheet && (
						<>
							<motion.div
								className="fixed inset-0 z-[9997] bg-black/40"
								initial={{ opacity: 0 }}
								animate={{ opacity: 1 }}
								exit={{ opacity: 0 }}
								transition={{ duration: 0.2 }}
								onClick={() => setShowPayMeSheet(false)}
							/>
							<motion.div
								className="fixed left-0 right-0 bottom-0 z-[9998] bg-white dark:bg-slate-900 rounded-t-[24px] shadow-2xl flex flex-col max-h-[92dvh] pb-[calc(env(safe-area-inset-bottom)+2rem)] min-[480px]:pb-[calc(env(safe-area-inset-bottom)+4rem)]"
								initial={{ y: '100%' }}
								animate={{ y: 0 }}
								exit={{ y: '100%' }}
								transition={{ type: 'spring', damping: 30, stiffness: 300 }}
								onClick={(e) => e.stopPropagation()}
							>
								<div className="flex-shrink-0 flex items-center justify-between px-4 py-2">
									<div className="w-10" />
									<div className="w-10 h-1 rounded-full bg-gray-300 dark:bg-slate-600" />
									<button
										type="button"
										onClick={() => setShowPayMeSheet(false)}
										className="w-10 h-10 rounded-full flex items-center justify-center text-gray-500 hover:bg-gray-100 dark:hover:bg-slate-700 transition-colors"
										aria-label={tu('close')}
									>
										<X className="w-5 h-5" />
									</button>
								</div>
								<div className="flex-1 overflow-y-auto min-h-0 overscroll-contain">
									<BeamioPayMe
										showActiveTab={false}
										hideOuterFrame
										onClose={() => setShowPayMeSheet(false)}
										onShowFuelCenter={() => {
											setShowPayMeSheet(false)
											setShowFuelView(true)
										}}
									/>
								</div>
							</motion.div>
						</>
					)}
				</AnimatePresence>,
				document.body
			)}

			{/* Gift merchant points — bottom sheet */}
			{createPortal(
				<AnimatePresence>
					{showMerchantGiftSheet && merchantGiftCardOptions.length > 0 && (
						<>
							<motion.div
								className="fixed inset-0 z-[9997] bg-black/40"
								initial={{ opacity: 0 }}
								animate={{ opacity: 1 }}
								exit={{ opacity: 0 }}
								transition={{ duration: 0.2 }}
								onClick={closeMerchantGiftSheet}
							/>
							<motion.div
								className="fixed left-0 right-0 bottom-0 z-[9998] flex max-h-[92dvh] flex-col rounded-t-[24px] bg-white pb-[calc(env(safe-area-inset-bottom)+2rem)] shadow-2xl dark:bg-slate-900"
								initial={{ y: '100%' }}
								animate={{ y: 0 }}
								exit={{ y: '100%' }}
								transition={{ type: 'spring', damping: 30, stiffness: 300 }}
								onClick={(e) => e.stopPropagation()}
							>
								<div className="flex shrink-0 items-center justify-between px-4 py-2">
									<div className="w-10" />
									<div className="h-1 w-10 rounded-full bg-gray-300 dark:bg-slate-600" />
									<button
										type="button"
										onClick={closeMerchantGiftSheet}
										className="flex h-10 w-10 items-center justify-center rounded-full text-gray-500 hover:bg-gray-100 dark:hover:bg-slate-700"
										aria-label={tu('close')}
									>
										<X className="h-5 w-5" aria-hidden />
									</button>
								</div>
								<div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pt-2">
									<MerchantAssetGiftSheet
										onClose={closeMerchantGiftSheet}
										cards={merchantGiftCardOptions}
										profile={profiles?.[0]}
										onSuccess={() => void refreshRecentActivityNoAa()}
									/>
								</div>
							</motion.div>
						</>
					)}
				</AnimatePresence>,
				document.body
			)}

			{/* My Store Card：首页横向卡点击摘要（对齐 renderAction） */}
			{createPortal(
				<AnimatePresence>
					{selectedHomeStoreCard && (
						<>
							<motion.div
								key="home-store-card-backdrop"
								className="fixed inset-0 z-[10040] bg-black/50 dark:bg-black/60 backdrop-blur-sm"
								initial={{ opacity: 0 }}
								animate={{ opacity: 1 }}
								exit={{ opacity: 0 }}
								transition={{ duration: 0.2 }}
								onClick={() => setSelectedHomeStoreCard(null)}
							/>
							<motion.div
								key="home-store-card-sheet"
								className="fixed left-0 right-0 bottom-0 z-[10041] bg-white dark:bg-slate-900 rounded-t-[24px] shadow-2xl pb-[calc(env(safe-area-inset-bottom)+1.25rem)] px-6 pt-2"
								initial={{ y: '100%' }}
								animate={{ y: 0 }}
								exit={{ y: '100%' }}
								transition={{ type: 'spring', damping: 30, stiffness: 300 }}
								onClick={(e) => e.stopPropagation()}
							>
								<div className="mx-auto w-12 h-1.5 bg-gray-200 dark:bg-slate-600 rounded-full mb-4" />
								<div className="flex justify-between items-start gap-3 mb-4">
									<div className="min-w-0">
										<h3 className="text-xl font-bold text-[#0F172A] dark:text-slate-100 truncate">{selectedHomeStoreCard.name}</h3>
										<p className="text-sm text-gray-500 dark:text-slate-400 mt-1">{selectedHomeStoreCard.type}</p>
									</div>
									<button
										type="button"
										onClick={() => setSelectedHomeStoreCard(null)}
										className="shrink-0 w-10 h-10 rounded-full flex items-center justify-center text-gray-500 hover:bg-gray-100 dark:hover:bg-slate-800 transition-colors"
										aria-label={tu('close')}
									>
										<X className="w-5 h-5" />
									</button>
								</div>
								<p className="text-sm text-gray-500 dark:text-slate-400 mb-2">{tu('store_balance_cad')}</p>
								<p className="text-3xl font-extrabold text-[#0F172A] dark:text-slate-100 mb-6">${selectedHomeStoreCard.balanceCad.toFixed(2)}</p>
								<button
									type="button"
									onClick={() => {
										setSelectedHomeStoreCard(null)
										navigate('/Browser')
									}}
									className="w-full py-3.5 rounded-2xl bg-[#1562f0] text-white font-bold hover:bg-[#1257d9] active:scale-[0.99] transition-transform focus:outline-none focus-visible:ring-2 focus-visible:ring-[#1562f0]/80 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-900"
								>
									View in Discover
								</button>
							</motion.div>
						</>
					)}
				</AnimatePresence>,
				document.body,
			)}

			{/* CashTrees 卡：Balance Details（链上 EOA+AA USDC + 基础设施卡 token #0 / points） */}
			{createPortal(
				<AnimatePresence>
					{showCashTreesBalanceDetails && (
						<motion.div
							key="cash-trees-balance-details"
							className="fixed inset-0 z-[10050] flex flex-col justify-end pointer-events-none"
							initial={{ opacity: 0 }}
							animate={{ opacity: 1 }}
							exit={{ opacity: 0 }}
							transition={{ duration: 0.2 }}
						>
							{/* 单根子树：避免 Fragment 下双 motion 时 AnimatePresence 只驱动第一个，底栏卡在 y:100% 仅见蒙版 */}
							<div
								className="absolute inset-0 pointer-events-auto bg-gray-900/40 dark:bg-black/50 backdrop-blur-md"
								onClick={closeCashTreesBalanceSheet}
								aria-hidden
							/>
							<motion.div
								className="relative z-10 w-full max-h-[85dvh] pointer-events-auto bg-[#F3F8FF] dark:bg-slate-900 rounded-t-[2.5rem] p-6 flex flex-col shadow-[0_-10px_40px_rgba(0,0,0,0.1)] border-t border-gray-200/80 dark:border-slate-700 pb-[calc(env(safe-area-inset-bottom)+1.5rem)] overflow-y-auto overscroll-contain"
								initial={{ y: '100%' }}
								animate={{ y: 0 }}
								exit={{ y: '100%' }}
								transition={{ type: 'spring', damping: 30, stiffness: 300 }}
								onClick={(e) => e.stopPropagation()}
							>
								<div className="mx-auto w-12 h-1.5 bg-gray-300 dark:bg-slate-600 rounded-full mb-6 shrink-0" />

								<h3 className="text-2xl font-bold text-gray-900 dark:text-slate-100 mb-2 tracking-tight text-center">{tu('balance_details')}</h3>
								
								{cashTreesBalanceLoading && (
									<div className="flex flex-col items-center justify-center py-10 gap-3 mb-4">
										<Loader2 className="w-10 h-10 text-[#1562f0] animate-spin" aria-hidden />
										<span className="text-sm text-gray-500 dark:text-slate-400">{tu('loading_balances')}</span>
									</div>
								)}

								{cashTreesBalanceError && !cashTreesBalanceLoading && (
									<p className="text-sm text-amber-600 dark:text-amber-400 text-center mb-6">{cashTreesBalanceError}</p>
								)}

								{!cashTreesBalanceLoading && !cashTreesBalanceError && (
									<div className="w-full bg-white dark:bg-slate-800 rounded-3xl shadow-sm border border-gray-100 dark:border-slate-700 overflow-hidden flex flex-col mb-8">
										{/* Wallet (USDC)：EOA + AA 链上 USDC 合计 */}
										<div className="p-4 flex items-center justify-between border-b border-gray-100/50 dark:border-slate-700">
											<div className="flex items-center gap-3 min-w-0">
												<div className="w-10 h-10 bg-gray-50 dark:bg-slate-900 rounded-2xl flex items-center justify-center border border-gray-200 dark:border-slate-600 shrink-0 relative">
													<div className="relative w-7 h-7 shrink-0">
														<IpfsImg src={usdcIcon} alt="" className="block w-7 h-7 rounded-full object-contain" />
														<IpfsImg src={baseIcon} alt="" className="block w-4 h-4 absolute -bottom-0.5 -right-0.5 rounded-full border border-white dark:border-slate-900 bg-white" />
													</div>
												</div>
												<div className="flex flex-col min-w-0">
													<span className="text-sm font-bold text-gray-900 dark:text-slate-100 tracking-tight">{tu('wallet_usdc')}</span>
												</div>
											</div>
											<div className="text-right shrink-0 pl-2">
												<span className="text-lg font-bold text-gray-900 dark:text-slate-100">
													{formatCashTreesUsd2(
														String(
															Math.max(0, Number(cashTreesSheetEoaUsdc ?? '') || 0) +
																Math.max(0, Number(cashTreesSheetAaUsdc ?? '') || 0)
														)
													)}
												</span>
											</div>
										</div>

										{/* 基础设施卡 token #0 / points */}
										<div className="p-4 flex items-center justify-between bg-gradient-to-r from-[#1562f0]/15 to-transparent dark:from-[#1562f0]/20 dark:to-transparent">
											<div className="flex items-center gap-3 min-w-0">
												<div className="w-10 h-10 bg-white dark:bg-slate-900 rounded-2xl flex items-center justify-center shadow-sm border border-[#1562f0]/30 dark:border-[#1562f0]/40 shrink-0" aria-hidden>
													<IpfsImg
														src={`${process.env.PUBLIC_URL ?? ''}/logo512.png`}
														alt=""
														className="h-7 w-7 object-contain"
														draggable={false}
													/>
												</div>
												<div className="flex flex-col min-w-0">
													<span className="text-sm font-bold text-gray-900 dark:text-slate-100 tracking-tight">Sen Pho + Cafe</span>
													<span className="text-[10px] text-[#1562f0] dark:text-[#6ba3ff] font-bold uppercase tracking-wider mt-0.5">{tu('eligible_for_store_discounts')}</span>
												</div>
											</div>
											<div className="text-right shrink-0 pl-2">
												<span className="text-lg font-bold text-gray-900 dark:text-slate-100">{formatCashTreesUsd2(cashTreesSheetPoints0)}</span>
											</div>
										</div>
									</div>
								)}

								<button
									type="button"
									onClick={closeCashTreesBalanceSheet}
									className="w-full py-4 bg-white dark:bg-slate-800 hover:bg-gray-50 dark:hover:bg-slate-700 active:scale-[0.98] text-gray-900 dark:text-slate-100 rounded-2xl font-bold transition-all shadow-sm border border-gray-200 dark:border-slate-600 shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#1562f0]/55 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-900"
								>
									Close
								</button>
							</motion.div>
						</motion.div>
					)}
				</AnimatePresence>,
				document.body
			)}


			{/* Pay / Receive 底栏（对齐 renderAction index Pay|Receive） */}
			{createPortal(
				<AnimatePresence>
					{showPayReceiveSheet && (
						<>
							<motion.div
								className={
									payReceiveUsesPayChrome
										? 'fixed inset-0 z-[10020] bg-[#191c1d]/10 backdrop-blur-md'
										: 'fixed inset-0 z-[10020] bg-black/40 backdrop-blur-md dark:bg-black/50'
								}
								initial={{ opacity: 0 }}
								animate={{ opacity: 1 }}
								exit={{ opacity: 0 }}
								transition={{ duration: 0.2 }}
								role="button"
								tabIndex={-1}
								aria-label={tu('close')}
								data-touch-priority="1"
								{...closePayReceiveSheetTap}
							/>
							<motion.div
								className={
									payReceiveUsesFundChrome
											? 'fixed bottom-0 left-0 right-0 z-[10021] flex max-h-[92dvh] flex-col items-center overflow-hidden overscroll-contain rounded-t-2xl bg-white pb-[calc(env(safe-area-inset-bottom)+1.25rem)] shadow-[0_-20px_50px_rgba(0,0,0,0.14)] dark:bg-slate-900'
										: payReceiveUsesPayChrome
										? 'fixed bottom-0 left-0 right-0 z-[10021] flex max-h-[92dvh] flex-col items-center overflow-hidden overscroll-contain rounded-t-xl bg-[#f3f4f5] pb-[calc(env(safe-area-inset-bottom)+1.5rem)] shadow-[0_-20px_60px_rgba(0,0,0,0.1)] dark:bg-slate-900'
										: 'fixed bottom-0 left-0 right-0 z-[10021] flex flex-col items-center overflow-hidden overscroll-contain rounded-t-2xl bg-white pb-[calc(env(safe-area-inset-bottom)+1.25rem)] shadow-[0_-20px_50px_rgba(0,0,0,0.1)] dark:bg-slate-900'
								}
								initial={{ y: '100%' }}
								animate={{ y: 0 }}
								exit={{ y: '100%' }}
								transition={{ type: 'spring', damping: 32, stiffness: 320 }}
								onClick={(e) => e.stopPropagation()}
							>
								{payReceiveView === 'fund' ? (
									<div className="mx-auto w-full max-w-lg px-5 pb-1">
										<div className="flex justify-center pb-3 pt-2">
											<div className="h-1.5 w-12 rounded-full bg-gray-200 dark:bg-slate-600" />
										</div>
										<div className="mb-3 flex items-center justify-between gap-3">
											<h2 className="min-w-0 text-[1.65rem] font-bold tracking-tight text-[#191c1d] dark:text-slate-100">
												{tu('fund_your_wallet')}
											</h2>
											<button
												type="button"
												tabIndex={-1}
												data-touch-priority="1"
												{...closePayReceiveSheetTap}
												className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#eceef2] text-[#191c1d] transition-colors active:bg-gray-200 dark:bg-slate-700 dark:text-slate-100 dark:active:bg-slate-600 ${HOME_TOUCH_BUTTON_CLASS}`}
												aria-label={tu('close')}
											>
												<X className="h-4 w-4" aria-hidden />
											</button>
										</div>
										<div className="mb-4 h-px w-full bg-[#eceef2] dark:bg-slate-700" />
										<div className="flex flex-col gap-3">
											<button
												type="button"
												className={fundWalletOptionClass}
												{...openCoinbaseAmountViewTap}
											>
												<span className="min-w-0">
													<span className="block text-base font-semibold text-[#191c1d] dark:text-slate-100">
														{tu('coinbase')}
													</span>
													<span className="mt-0.5 block text-sm text-[#737687] dark:text-slate-400">
														{tu('use_your_coinbase_account')}
													</span>
												</span>
												<CoinbaseCMark />
											</button>
											<button
												type="button"
												className={fundWalletOptionClass}
												onClick={() => dismissPayReceiveThenOpenAddCash('stripe')}
											>
												<span className="min-w-0">
													<span className="block text-base font-semibold text-[#191c1d] dark:text-slate-100">
														{tu('debit_card')}
													</span>
													<span className="mt-0.5 block text-sm text-[#737687] dark:text-slate-400">
														{tu('pay_with_your_debit_card')}
													</span>
												</span>
												<VisaMastercardMark />
											</button>
											<button
												type="button"
												className={fundWalletOptionClass}
												{...openReceiveFromWalletTap}
											>
												<span className="min-w-0">
													<span className="block text-base font-semibold text-[#191c1d] dark:text-slate-100">
														{tu('receive_from_a_wallet')}
													</span>
													<span className="mt-0.5 block text-sm text-[#737687] dark:text-slate-400">
														{tu('transfer_crypto')}
													</span>
												</span>
												<ReceiveWalletClusterMark />
											</button>
										</div>
									</div>
								) : receiveEoaQrFlow &&
								  (payReceiveView === 'wallet-amount' || payReceiveView === 'qr') ? (
									<div className="mx-auto flex min-h-0 w-full max-w-lg flex-1 flex-col overflow-hidden bg-white pb-1 dark:bg-slate-900">
										<div className="flex shrink-0 justify-center px-5 pb-3 pt-2">
											<div className="h-1.5 w-12 rounded-full bg-gray-200 dark:bg-slate-600" />
										</div>
										<ReceiveFundsPanel
											eoa={receiveWalletEoa || ''}
											onBack={backToReceiveWalletPicker}
											initialMode="request-amount"
										/>
									</div>
								) : payReceiveView === 'wallets' ? (
									<div className="mx-auto flex min-h-0 w-full max-w-lg flex-1 flex-col overflow-y-auto px-5 pb-1">
										<div className="flex justify-center pb-3 pt-2">
											<div className="h-1.5 w-12 rounded-full bg-gray-200 dark:bg-slate-600" />
										</div>
										<div className="relative flex items-center">
											<BeamioCircularBackButton
												variant="onLight"
												onClick={backToFundView}
												disabled={!!openingReceiveWalletId}
												className="relative z-10"
											/>
											<h2 className="pointer-events-none absolute inset-x-0 text-center text-[17px] font-semibold tracking-tight text-[#191c1d] dark:text-slate-100">
												{tu('receive_from_a_wallet')}
											</h2>
										</div>
										<div className="mb-5 mt-4 h-px w-full bg-[#e8eaed] dark:bg-slate-700" aria-hidden />
										{receiveWalletOpenError ? (
											<div
												role="alert"
												className="mb-3 flex items-start gap-2 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:border-amber-800/60 dark:bg-amber-950/40 dark:text-amber-200"
											>
												<AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
												<p>{receiveWalletOpenError}</p>
											</div>
										) : null}
										{!receiveWalletEoa ? (
											<div
												role="alert"
												className="mb-3 flex items-start gap-2 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:border-amber-800/60 dark:bg-amber-950/40 dark:text-amber-200"
											>
												<AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
												<p>{tu('wallet_address_unavailable')}</p>
											</div>
										) : null}
										<div className="flex flex-col gap-3">
											{receiveWalletVisibleRows.map((row) => {
												const opening = openingReceiveWalletId === row.id
												const rowDisabled = !!openingReceiveWalletId || !receiveWalletEoa
												return (
													<button
														key={row.id}
														type="button"
														disabled={rowDisabled}
														aria-busy={opening}
														aria-label={row.label}
														onClick={() => selectReceiveWalletForAmount(row)}
														className={`${receiveWalletPickerRowClass} disabled:cursor-not-allowed disabled:opacity-60`}
													>
														<span className="min-w-0">
															<span className="block text-base font-semibold text-[#191c1d] dark:text-slate-100">
																{row.label}
															</span>
														</span>
														{opening ? (
															<Loader2 className="h-10 w-10 shrink-0 animate-spin text-[#0051d1]" aria-hidden />
														) : (
															<ReceiveWalletRowIcon
																brandId={row.brandId}
																brandLetter={row.brandLetter}
																brandBg={row.brandBg}
																brandFg={row.brandFg}
															/>
														)}
													</button>
												)
											})}
											<button
												type="button"
												disabled={!receiveWalletEoa}
												aria-label={tu('receive_funds')}
												onClick={openReceiveEoaQr}
												className={`${receiveWalletPickerRowClass} disabled:cursor-not-allowed disabled:opacity-60`}
											>
												<span className="min-w-0">
													<span className="block text-base font-semibold text-[#191c1d] dark:text-slate-100">
														{tu('receive_funds')}
													</span>
													<span className="mt-0.5 block text-[13px] leading-snug text-[#737687] dark:text-slate-400">
														{tu('receive_funds_hint')}
													</span>
												</span>
												<ReceiveWalletRowIcon
													brandId="receive_funds"
													brandLetter="Ξ"
													brandBg="#627EEA"
													brandFg="#ffffff"
												/>
											</button>
										</div>
										{receiveWalletEoa &&
										!receiveWalletsLooking &&
										receiveWalletVisibleRows.length === 0 ? (
											<div
												role="alert"
												className="mt-3 flex items-start gap-2 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:border-amber-800/60 dark:bg-amber-950/40 dark:text-amber-200"
											>
												<AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
												<p>
													{isReceiveFromWalletNativeShell()
														? tu('no_wallets_found_native')
														: tu('no_wallets_found')}
												</p>
											</div>
										) : null}
									</div>
								) : payReceiveView === 'wallet-amount' && selectedReceiveWallet ? (
									<div className="mx-auto flex min-h-0 w-full max-w-lg flex-1 flex-col overflow-hidden bg-white px-5 pb-1">
										<div className="flex shrink-0 justify-center pb-3 pt-2">
											<div className="h-1.5 w-12 rounded-full bg-gray-200" />
										</div>
										<div className="relative flex shrink-0 items-center">
											<BeamioCircularBackButton
												variant="onLight"
												onClick={backToReceiveWalletPicker}
												disabled={!!openingReceiveWalletId}
												className="relative z-10"
											/>
											<h2 className="pointer-events-none absolute inset-x-0 text-center text-[17px] font-semibold tracking-tight text-[#191c1d]">
												{selectedReceiveWallet.label}
											</h2>
										</div>
										<div className="mb-4 mt-4 h-px w-full bg-[#e8eaed]" aria-hidden />
										<div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
											<div className="relative mb-3 overflow-hidden rounded-[1.75rem] bg-[#f4f6f8] px-4 pb-5 pt-4">
												<div className="flex items-center gap-2.5">
													<ReceiveWalletRowIcon
														brandId={selectedReceiveWallet.brandId}
														brandLetter={selectedReceiveWallet.brandLetter}
														brandBg={selectedReceiveWallet.brandBg}
														brandFg={selectedReceiveWallet.brandFg}
													/>
													<div className="min-w-0">
														<p className="truncate text-sm font-semibold text-[#191c1d]">
															{selectedReceiveWallet.label}
														</p>
														<p className="truncate text-xs text-[#737687]">
															{tu('receive_wallet_usdc_amount_hint')}
														</p>
													</div>
												</div>
												<p
													className="mt-5 text-center text-[3.25rem] font-semibold leading-none tracking-tight text-[#191c1d]"
													aria-live="polite"
													aria-label={tu('receive_wallet_usdc_amount_label')}
												>
													<span className="mr-0.5 text-[2.15rem] font-medium text-[#737687]" aria-hidden>
														$
													</span>
													{receiveWalletAmount || '0'}
												</p>
												<p className="mt-3 flex items-center justify-center gap-1 text-sm text-[#737687]">
													<img src={usdcIcon} alt="" className="h-4 w-4 rounded-full object-contain" />
													{tu('receive_wallet_usdc_preview', {
														amount: receiveWalletAmount || '0',
													})}
												</p>
											</div>
										</div>
										<div className="grid shrink-0 grid-cols-3 py-0.5">
											{COINBASE_AMOUNT_PAD_KEYS.map((key) => (
												<button
													key={key}
													type="button"
													tabIndex={-1}
													disabled={!!openingReceiveWalletId}
													aria-label={
														key === 'back'
															? tu('coinbase_keypad_delete')
															: key === '.'
																? tu('coinbase_keypad_decimal')
																: key
													}
													onClick={() => applyReceiveWalletAmountPad(key)}
													className={`flex h-11 items-center justify-center text-[1.55rem] font-medium text-[#191c1d] disabled:opacity-50 ${HOME_TOUCH_BUTTON_CLASS}`}
												>
													{key === 'back' ? (
														<Delete className="h-6 w-6" strokeWidth={1.75} aria-hidden />
													) : (
														key
													)}
												</button>
											))}
										</div>
										{receiveWalletOpenError ? (
											<div
												role="alert"
												className="mb-2 flex shrink-0 items-start gap-2 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800"
											>
												<AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
												<p>{receiveWalletOpenError}</p>
											</div>
										) : null}
										<button
											type="button"
											tabIndex={1}
											disabled={!!openingReceiveWalletId || !receiveWalletEoa}
											aria-busy={!!openingReceiveWalletId}
											aria-label={tu('next')}
											onClick={() => {
												void submitReceiveWalletTransfer()
											}}
											className={`flex w-full shrink-0 items-center justify-center gap-2 rounded-full bg-[#0051d1] px-4 py-3.5 text-base font-semibold text-white transition active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-60 ${HOME_TOUCH_BUTTON_CLASS}`}
										>
											{openingReceiveWalletId ? (
												<Loader2 className="h-5 w-5 animate-spin" aria-hidden />
											) : (
												tu('next')
											)}
										</button>
									</div>
								) : payReceiveView === 'coinbase' ? (
									<div className="mx-auto flex min-h-0 w-full max-w-lg flex-1 flex-col overflow-hidden px-5 pb-1">
										<div className="flex shrink-0 justify-center pb-3 pt-2">
											<div className="h-1.5 w-12 rounded-full bg-gray-200 dark:bg-slate-600" />
										</div>
										<div className="relative flex shrink-0 items-center">
											<BeamioCircularBackButton
												variant="onLight"
												onClick={backToFundView}
												disabled={coinbaseOnrampOpening}
												className="relative z-10"
											/>
											<p className="pointer-events-none absolute inset-x-0 text-center text-[11px] font-semibold uppercase tracking-[0.16em] text-[#737687] dark:text-slate-400">
												{tu('fund_your_wallet')}
											</p>
										</div>
										<div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pt-3">
										<div className="relative mb-3 shrink-0 overflow-hidden rounded-[1.75rem] bg-[#f4f6f8] px-4 pb-5 pt-3">
											<div className="flex items-center justify-between gap-2">
												<button
													type="button"
													tabIndex={-1}
													disabled={coinbaseOnrampOpening}
													aria-expanded={coinbaseOnrampPayMethodPickerOpen}
													aria-label={tu('coinbase_choose_payment')}
													onClick={() => {
														if (coinbaseOnrampOpening) return
														setCoinbaseOnrampPayMethodPickerOpen((open) => !open)
													}}
													className={`flex min-w-0 flex-1 items-center gap-2.5 rounded-2xl text-left ${HOME_TOUCH_BUTTON_CLASS}`}
												>
													<CoinbaseCMark className="h-9 w-9 shrink-0" />
													<div className="min-w-0">
														<p className="truncate text-sm font-semibold text-[#191c1d]">
															{tu('coinbase')}
														</p>
														<p className="truncate text-xs text-[#737687]">
															{coinbaseOnrampPayMethod === 'card'
																? tu('coinbase_pay_method_card_subtitle')
																: tu('coinbase_pay_method_usdc_subtitle')}
														</p>
													</div>
													<ChevronRight
														className={`h-4 w-4 shrink-0 text-[#737687] transition ${coinbaseOnrampPayMethodPickerOpen ? 'rotate-90' : ''}`}
														strokeWidth={2.25}
														aria-hidden
													/>
												</button>
												<button
													type="button"
													tabIndex={-1}
													disabled={coinbaseOnrampOpening}
													aria-label={tu('coinbase_amount_preset', {
														amount: normalizeCoinbaseOnrampAmount(coinbaseOnrampLastAmount) ?? COINBASE_ONRAMP_DEFAULT_AMOUNT,
													})}
													onClick={() => {
														if (coinbaseOnrampOpening) return
														const last = coinbaseOnrampLastAmount || COINBASE_ONRAMP_DEFAULT_AMOUNT
														setCoinbaseOnrampAmount(last)
														if (coinbaseOnrampError) setCoinbaseOnrampError('')
													}}
													className={`shrink-0 rounded-full border border-[#d5d8de] bg-white px-3 py-1 text-sm font-semibold text-[#191c1d] ${HOME_TOUCH_BUTTON_CLASS}`}
												>
													{tu('coinbase_amount_preset', {
														amount: normalizeCoinbaseOnrampAmount(coinbaseOnrampLastAmount) ?? COINBASE_ONRAMP_DEFAULT_AMOUNT,
													})}
												</button>
											</div>
											<p
												id="coinbase-onramp-usdc-amount"
												className="mt-5 text-center text-[3.25rem] font-semibold leading-none tracking-tight text-[#191c1d]"
												aria-live="polite"
												aria-label={tu('receive_wallet_usdc_amount_label')}
											>
												<span className="mr-0.5 text-[2.15rem] font-medium text-[#737687]" aria-hidden>
													$
												</span>
												{coinbaseOnrampAmount || '0'}
											</p>
											<p className="mt-3 flex items-center justify-center gap-1 text-sm text-[#737687]">
												<ArrowUp className="h-3.5 w-3.5" strokeWidth={2.25} aria-hidden />
												{tu('coinbase_amount_usdc_preview', {
													amount: coinbaseOnrampAmount || '0',
												})}
											</p>
										</div>
										{coinbaseOnrampPayMethodPickerOpen ? (
											<div
												className="mb-2 flex shrink-0 flex-col gap-2"
												role="radiogroup"
												aria-label={tu('coinbase_choose_payment')}
											>
												<button
													type="button"
													role="radio"
													tabIndex={-1}
													disabled={coinbaseOnrampOpening}
													aria-checked={coinbaseOnrampPayMethod === 'usdc'}
													onClick={() => selectCoinbaseOnrampPayMethod('usdc')}
													className={`flex items-center gap-3 rounded-[1.35rem] border px-4 py-3 ${
														coinbaseOnrampPayMethod === 'usdc'
															? 'border-[#0052FF]/35 bg-[#f4f6f8]'
															: 'border-transparent bg-[#f4f6f8]'
													} ${HOME_TOUCH_BUTTON_CLASS}`}
												>
													<img src={usdcIcon} alt="" className="h-9 w-9 shrink-0 rounded-full object-contain" />
													<span className="min-w-0 flex-1 text-left">
														<span className="block text-base font-semibold text-[#191c1d]">
															{tu('coinbase_pay_with_usdc')}
														</span>
														<span className="block text-xs text-[#737687]">
															{tu('coinbase_pay_with_usdc_hint')}
														</span>
													</span>
													{coinbaseOnrampPayMethod === 'usdc' ? (
														<Check className="h-4 w-4 shrink-0 text-emerald-500" strokeWidth={2.5} aria-hidden />
													) : null}
												</button>
												<button
													type="button"
													role="radio"
													tabIndex={-1}
													disabled={coinbaseOnrampOpening}
													aria-checked={coinbaseOnrampPayMethod === 'card'}
													onClick={() => selectCoinbaseOnrampPayMethod('card')}
													className={`flex items-center gap-3 rounded-[1.35rem] border px-4 py-3 ${
														coinbaseOnrampPayMethod === 'card'
															? 'border-[#0052FF]/35 bg-[#f4f6f8]'
															: 'border-transparent bg-[#f4f6f8]'
													} ${HOME_TOUCH_BUTTON_CLASS}`}
												>
													<span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white">
														<CreditCard className="h-5 w-5 text-[#191c1d]" strokeWidth={2} aria-hidden />
													</span>
													<span className="min-w-0 flex-1 text-left">
														<span className="block text-base font-semibold text-[#191c1d]">
															{tu('coinbase_pay_with_card')}
														</span>
														<span className="block text-xs text-[#737687]">
															{tu('coinbase_pay_with_card_hint')}
														</span>
													</span>
													{coinbaseOnrampPayMethod === 'card' ? (
														<Check className="h-4 w-4 shrink-0 text-emerald-500" strokeWidth={2.5} aria-hidden />
													) : null}
												</button>
											</div>
										) : (
											<div className="pointer-events-none mb-2 flex w-full shrink-0 items-center gap-3 rounded-[1.35rem] bg-[#f4f6f8] px-4 py-3">
												{coinbaseOnrampPayMethod === 'card' ? (
													<span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white">
														<CreditCard className="h-5 w-5 text-[#191c1d]" strokeWidth={2} aria-hidden />
													</span>
												) : (
													<img src={usdcIcon} alt="" className="h-9 w-9 shrink-0 rounded-full object-contain" />
												)}
												<span className="flex min-w-0 flex-1 items-center gap-1 text-left text-base font-semibold text-[#191c1d]">
													{coinbaseOnrampPayMethod === 'card'
														? tu('coinbase_pay_with_card')
														: tu('coinbase_pay_with_usdc')}
													<Check className="h-4 w-4 text-emerald-500" strokeWidth={2.5} aria-hidden />
												</span>
											</div>
										)}
										</div>
										<div className="grid shrink-0 grid-cols-3 py-0.5">
											{COINBASE_AMOUNT_PAD_KEYS.map((key) => (
												<button
													key={key}
													type="button"
													tabIndex={-1}
													disabled={coinbaseOnrampOpening}
													aria-label={
														key === 'back'
															? tu('coinbase_keypad_delete')
															: key === '.'
																? tu('coinbase_keypad_decimal')
																: key
													}
													onClick={() => applyCoinbaseAmountPad(key)}
													className={`flex h-11 items-center justify-center text-[1.55rem] font-medium text-[#191c1d] disabled:opacity-50 ${HOME_TOUCH_BUTTON_CLASS}`}
												>
													{key === 'back' ? (
														<Delete className="h-6 w-6" strokeWidth={1.75} aria-hidden />
													) : (
														key
													)}
												</button>
											))}
										</div>
										{coinbaseOnrampError ? (
											<div
												role="alert"
												className="mb-2 flex shrink-0 items-start gap-2 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800"
											>
												<AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
												<p>{coinbaseOnrampError}</p>
											</div>
										) : null}
										<div className="mb-2 flex shrink-0 items-center justify-between px-1 text-sm text-[#737687]">
											<span>{tu('coinbase_amount_total')}</span>
											<span className="tabular-nums text-[#191c1d]">
												{`$${(Number.parseFloat(coinbaseOnrampAmount.replace(/\.$/, '')) || 0).toFixed(2)}`}
											</span>
										</div>
										<button
											type="button"
											tabIndex={1}
											disabled={coinbaseOnrampOpening}
											aria-busy={coinbaseOnrampOpening}
											aria-label={tu('continue_to_coinbase')}
											onClick={() => void openCoinbaseOnrampFromFund()}
											className={`flex w-full shrink-0 items-center justify-center gap-2 rounded-full bg-[#0052FF] px-4 py-3.5 text-base font-semibold text-white transition active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-60 ${HOME_TOUCH_BUTTON_CLASS}`}
										>
											{coinbaseOnrampOpening ? (
												<Loader2 className="h-5 w-5 animate-spin" aria-hidden />
											) : (
												tu('continue_to_coinbase')
											)}
										</button>
									</div>
								) : (
									<>
										<div
											className={
												payReceiveUsesPayChrome
													? 'flex w-full shrink-0 items-center justify-between px-4 pb-2 pt-3'
													: 'flex w-full shrink-0 items-center justify-between px-4 pb-1 pt-2'
											}
										>
											<span className="w-10 shrink-0" aria-hidden />
											<div
												className={
													payReceiveUsesPayChrome
														? 'h-1.5 w-12 shrink-0 rounded-full bg-[#e1e3e4] dark:bg-slate-600'
														: 'h-1.5 w-12 shrink-0 rounded-full bg-gray-200 dark:bg-slate-600'
												}
											/>
											<button
												type="button"
												tabIndex={-1}
												data-touch-priority="1"
												{...closePayReceiveSheetTap}
												className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#f3f4f5] text-[#191c1d] transition-colors active:bg-gray-200 dark:bg-slate-700 dark:text-slate-100 dark:active:bg-slate-600 ${HOME_TOUCH_BUTTON_CLASS}`}
												aria-label={tu('close')}
											>
												<X className="h-4 w-4" aria-hidden />
											</button>
										</div>
										<div
											className={
												payReceiveUsesPayChrome
													? 'mx-auto w-full max-w-lg shrink-0 overflow-hidden overscroll-none px-6 pb-4'
													: 'mx-auto w-full max-w-lg shrink-0 overflow-hidden overscroll-none px-5 pb-3'
											}
										>
									{payReceiveQrMode === 'pay' ? (
										<div className="mx-auto flex w-full max-w-md flex-col gap-4 px-0 pb-2 pt-0 sm:px-2">
											<div className="shrink-0 space-y-2 text-center">
												<h2 className="text-2xl font-extrabold tracking-tight text-[#191c1d] dark:text-slate-100">
													{tu('my_beamio_code')}
												</h2>
												<p className="mx-auto max-w-[280px] text-sm leading-snug text-[#424655] dark:text-slate-400">
													{tu('present_this_to_the_merchant_to_seamlessly_pay_or_top_up')}
												</p>
											</div>

											<div className="relative flex shrink-0 flex-col items-center py-2">
												{payRelayQRLoading && !payRelayQRPayload && (
													<div className="flex flex-col items-center gap-3 py-8">
														<Loader2 className="h-12 w-12 animate-spin text-[#1562f0]" aria-hidden />
														<span className="text-sm text-[#424655] dark:text-slate-400">{tu('generating_pay_code')}</span>
													</div>
												)}
												{!payRelayQRLoading && !payRelayQRPayload && (
													<p className="max-w-sm px-4 text-center text-sm text-amber-600 dark:text-amber-400">
														{identityEntryDisabled ? shellChatBlockedText() : !profiles?.[0]?.privateKeyArmor
															? 'Unlock your wallet to show pay QR.'
															: 'Could not generate pay code. Close and try again.'}
													</p>
												)}
												{payRelayQRPayload && payQrDisplayValue && (
													<div className="relative shrink-0">
														<div
															aria-hidden
															className="absolute -left-4 -top-4 h-12 w-12 rounded-tl-xl border-l-4 border-t-4 border-[#1562f0] opacity-20"
														/>
														<div
															aria-hidden
															className="absolute -right-4 -top-4 h-12 w-12 rounded-tr-xl border-r-4 border-t-4 border-[#1562f0] opacity-20"
														/>
														<div
															aria-hidden
															className="absolute -bottom-4 -left-4 h-12 w-12 rounded-bl-xl border-b-4 border-l-4 border-[#1562f0] opacity-20"
														/>
														<div
															aria-hidden
															className="absolute -bottom-4 -right-4 h-12 w-12 rounded-br-xl border-b-4 border-r-4 border-[#1562f0] opacity-20"
														/>
														<div className="rounded-xl bg-gradient-to-br from-[#1562f0] to-[#004bc3] p-2 shadow-xl min-[400px]:p-3">
															<div className="rounded-lg border border-[#e1e3e4] bg-white p-2 shadow-xl dark:border-slate-200 min-[400px]:p-4">
																<div
																	className="relative flex items-center justify-center"
																	style={{ width: paySheetQrSize, height: paySheetQrSize }}
																>
																	<QRCodeCanvas
																		value={payQrDisplayValue}
																		size={paySheetQrSize}
																		level="M"
																		includeMargin={false}
																		bgColor="#ffffff"
																		fgColor="#000000"
																		className="block rounded-sm"
																	/>
																	<div
																		className="pointer-events-none absolute left-1/2 top-1/2 flex -translate-x-1/2 -translate-y-1/2 items-center justify-center bg-white shadow-[0_4px_14px_rgba(0,0,0,0.12)]"
																		style={{
																			width: Math.min(64, Math.max(44, Math.round((64 * paySheetQrSize) / 256))),
																			height: Math.min(64, Math.max(44, Math.round((64 * paySheetQrSize) / 256))),
																			borderRadius: Math.min(18, Math.max(12, Math.round((18 * paySheetQrSize) / 256))),
																			padding: Math.min(6, Math.max(4, Math.round((6 * paySheetQrSize) / 256))),
																		}}
																	>
																		<IpfsImg
																			src={APP_LOGO_SRC}
																			alt="Beamio"
																			className="h-full w-full object-contain"
																			style={{
																				borderRadius: Math.min(14, Math.max(10, Math.round((14 * paySheetQrSize) / 256))),
																			}}
																			draggable={false}
																		/>
																	</div>
																	{payRelaySecondsLeft <= 0 && (
																		<div
																			className="absolute inset-0 flex items-center justify-center rounded-sm bg-white/90 backdrop-blur-sm dark:bg-slate-900/85"
																			aria-label="Pay code expired"
																		>
																			<span className="text-lg font-bold text-slate-800 dark:text-slate-100">
																				Expired
																			</span>
																		</div>
																	)}
																</div>
															</div>
														</div>
													</div>
												)}
											</div>

											<div className="mx-auto w-full max-w-xs shrink-0 pb-1 min-[400px]:pb-2">
												{payRelayQRPayload && (
													<div className="space-y-3">
														<div className="flex items-end justify-between">
															<div className="flex min-w-0 items-center gap-2">
																<ShieldCheck
																	className="h-4 w-4 shrink-0 text-[#1562f0] dark:text-[#6ba3ff]"
																	strokeWidth={2.5}
																	aria-hidden
																/>
																<span className="text-[10px] font-bold uppercase tracking-widest text-[#1562f0] dark:text-[#6ba3ff]">
																	Secure Dynamic Key
																</span>
															</div>
															<span className="shrink-0 font-mono text-[10px] text-[#424655] dark:text-slate-400">
																{formatPayRelayCountdown(payRelaySecondsLeft)}
															</span>
														</div>
														<div className="h-1.5 w-full overflow-hidden rounded-full bg-[#edeeef] dark:bg-slate-700">
															<div
																className="h-full rounded-full bg-[#004bc3] shadow-[0_0_8px_rgba(0,75,195,0.4)] transition-[width] duration-300 ease-out dark:bg-[#1562f0]"
																style={{
																	width: `${Math.min(100, Math.max(0, (payRelaySecondsLeft / PAY_RELAY_QR_TTL_SECONDS) * 100))}%`,
																}}
															/>
														</div>
													</div>
												)}
											</div>
										</div>
									) : (
										<div
											className="flex w-full flex-col items-center overflow-hidden overscroll-none"
											style={{ touchAction: 'manipulation' }}
										>
											<button
												type="button"
												disabled={!receiveWalletEoa}
												onClick={() => void copyReceiveWalletAddress()}
												className={`mb-3 flex w-full max-w-sm items-center gap-2 rounded-full border px-3 py-2 text-left ${HOME_TOUCH_BUTTON_CLASS}`}
												style={{
													borderColor: receiveWalletEoaAccent.border,
													backgroundColor: receiveWalletEoaAccent.surfaceBg,
													color: receiveWalletEoaAccent.bodyText,
												}}
												aria-label={tu('copy_wallet_address')}
											>
												<Wallet
													className="h-3.5 w-3.5 shrink-0"
													style={{ color: receiveWalletEoaAccent.accent }}
													strokeWidth={2.25}
													aria-hidden
												/>
												<span className="min-w-0 flex-1 truncate font-mono text-sm font-semibold">
													{receiveWalletEoa ? fmtAddr(receiveWalletEoa) : 'EOA unavailable'}
												</span>
												{receiveWalletCopied ? (
													<Check className="h-4 w-4 shrink-0 text-emerald-500" aria-hidden />
												) : (
													<Copy
														className="h-4 w-4 shrink-0"
														style={{ color: receiveWalletEoaAccent.accent }}
														aria-hidden
													/>
												)}
											</button>
											<div className="mb-4 flex items-center justify-center gap-2">
												<span className="inline-flex items-center gap-1.5 rounded-full border border-[#dce2f7] bg-[#e9edff] px-2.5 py-1 text-xs font-semibold text-[#424655]">
													<img src={baseIcon} alt="" className="h-3.5 w-3.5 rounded-full" />
													Base
												</span>
												<span className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-semibold text-[#424655] dark:border-slate-600 dark:bg-slate-800 dark:text-slate-300">
													<img src={conetTokenIcon} alt="" className="h-3.5 w-3.5 rounded-full" />
													CoNET
												</span>
											</div>
											<div className="relative flex justify-center">
												{receiveQrUri ? (
													<div className="rounded-xl border border-[#e8eaed] bg-white p-3 shadow-sm dark:border-slate-700 dark:bg-slate-800">
														<QRCodeCanvas
															value={receiveQrUri}
															size={176}
															level="M"
															includeMargin={false}
															bgColor="#ffffff"
															fgColor="#000000"
															className="block rounded-sm"
														/>
													</div>
												) : (
													<div
														role="alert"
														className="flex h-44 w-44 items-center justify-center text-center text-sm text-[#424655] dark:text-slate-400"
													>
														{tu('wallet_address_unavailable')}
													</div>
												)}
											</div>
											<button
												type="button"
												disabled={!receiveWalletEoa}
												onClick={() => void copyReceiveWalletAddress()}
												className={`mt-5 flex w-full max-w-sm items-center justify-center gap-2 rounded-full bg-[#1562f0] py-3.5 text-sm font-semibold text-white disabled:opacity-50 ${HOME_TOUCH_BUTTON_CLASS}`}
											>
												{receiveWalletCopied ? (
													<Check className="h-4 w-4 text-emerald-300" aria-hidden />
												) : (
													<Copy className="h-4 w-4" aria-hidden />
												)}
												{tu('copy_wallet_address')}
											</button>
										</div>
									)}
										</div>
									</>
								)}
							</motion.div>
						</>
					)}
				</AnimatePresence>,
				document.body
			)}

			{createPortal(
				<AnimatePresence>
					{showPayReceiveSheet && coinbaseOnrampStatus !== 'idle' ? (
						<>
							<motion.div
								className="fixed inset-0 z-[10022] bg-black/40 backdrop-blur-md dark:bg-black/50"
								initial={{ opacity: 0 }}
								animate={{ opacity: 1 }}
								exit={{ opacity: 0 }}
								transition={{ duration: 0.2 }}
								role="button"
								tabIndex={-1}
								aria-label={tu('close')}
								data-touch-priority="1"
								{...closeCoinbaseOnrampCheckoutTap}
							/>
							<motion.div
								className="fixed bottom-0 left-0 right-0 z-[10023] flex h-[92dvh] max-h-[92dvh] flex-col overflow-hidden overscroll-contain rounded-t-2xl bg-white shadow-[0_-20px_50px_rgba(0,0,0,0.14)] dark:bg-slate-900"
								initial={{ y: '100%' }}
								animate={{ y: 0 }}
								exit={{ y: '100%' }}
								transition={{ duration: 0.3, ease: 'easeOut' }}
								role="dialog"
								aria-modal="true"
								aria-label={tu('coinbase')}
							>
								<div className="flex shrink-0 justify-center pb-1 pt-2">
									<div className="h-1.5 w-12 rounded-full bg-gray-300 dark:bg-slate-600" />
								</div>
								<div
									className="relative flex shrink-0 items-center px-4"
									style={{ paddingTop: 'max(0.25rem, env(safe-area-inset-top, 0px))' }}
								>
									<BeamioCircularBackButton
										variant="onLight"
										onClick={closeCoinbaseOnrampCheckout}
										tabIndex={-1}
									/>
								</div>
								<header className="shrink-0 px-5 pb-3 pt-4">
									<p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-[#737687] dark:text-slate-400">
										{tu('fund_your_wallet')}
									</p>
									<h2 className="mt-1 text-[1.375rem] font-bold tracking-tight text-[#191c1d] dark:text-slate-100">
										{tu('coinbase')}
									</h2>
								</header>
								<div className="flex min-h-0 flex-1 flex-col px-5 pb-[max(1.5rem,env(safe-area-inset-bottom,0px))]">
									{(coinbaseOnrampStatus === 'opening' || coinbaseOnrampStatus === 'waiting') && (
										<div className="flex flex-1 flex-col items-center justify-center gap-4 px-2 text-center">
											<div className="flex h-16 w-16 items-center justify-center rounded-full bg-[#e9edff] dark:bg-slate-800">
												<Loader2 className="h-8 w-8 animate-spin text-[#0051d1]" aria-hidden />
											</div>
											<div className="space-y-2">
												<p className="text-lg font-semibold text-[#191c1d] dark:text-slate-100">
													{coinbaseOnrampStatus === 'opening'
														? tu('coinbase_onramp_opening_title')
														: tu('coinbase_onramp_waiting_title')}
												</p>
												<p className="text-[15px] leading-snug text-[#737687] dark:text-slate-400">
													{coinbaseOnrampStatus === 'opening'
														? coinbaseOnrampPayMethod === 'usdc'
															? tu('coinbase_onramp_opening_hint_usdc')
															: tu('coinbase_onramp_opening_hint')
														: coinbaseOnrampPayMethod === 'usdc'
															? tu('coinbase_onramp_waiting_hint_usdc')
															: tu('coinbase_onramp_waiting_hint')}
												</p>
												{coinbaseOnrampStatus === 'waiting' &&
												coinbaseOnrampPayMethod === 'usdc' ? (
													<div className="mx-auto flex w-full max-w-sm flex-col gap-2 pt-1">
														<p className="text-base font-semibold text-[#191c1d] dark:text-slate-100">
															{tu('coinbase_onramp_waiting_send_amount', {
																amount: coinbaseOnrampAmount || coinbaseOnrampLastAmount,
															})}
														</p>
														<p className="text-xs font-medium uppercase tracking-wide text-[#737687] dark:text-slate-400">
															{tu('coinbase_onramp_waiting_to_address')}
														</p>
														<button
															type="button"
															disabled={!receiveWalletEoa}
															onClick={() => void copyReceiveWalletAddress()}
															className={`flex w-full items-center gap-2 rounded-full border px-3 py-2 text-left ${HOME_TOUCH_BUTTON_CLASS}`}
															style={{
																borderColor: receiveWalletEoaAccent.border,
																backgroundColor: receiveWalletEoaAccent.surfaceBg,
																color: receiveWalletEoaAccent.bodyText,
															}}
															aria-label={tu('copy_wallet_address')}
														>
															<Wallet
																className="h-3.5 w-3.5 shrink-0"
																style={{ color: receiveWalletEoaAccent.accent }}
																strokeWidth={2.25}
																aria-hidden
															/>
															<span className="min-w-0 flex-1 truncate font-mono text-sm font-semibold">
																{receiveWalletEoa
																	? fmtAddr(receiveWalletEoa)
																	: 'EOA unavailable'}
															</span>
															{receiveWalletCopied ? (
																<Check
																	className="h-4 w-4 shrink-0 text-emerald-500"
																	aria-hidden
																/>
															) : (
																<Copy
																	className="h-4 w-4 shrink-0"
																	style={{ color: receiveWalletEoaAccent.accent }}
																	aria-hidden
																/>
															)}
														</button>
														{receiveWalletCopied ? (
															<p className="text-xs font-medium text-emerald-600 dark:text-emerald-400">
																{tu('coinbase_onramp_waiting_address_copied')}
															</p>
														) : null}
													</div>
												) : null}
												{coinbaseOnrampStatus === 'waiting' ? (
													<p className="text-sm font-medium text-[#0051d1] dark:text-[#6ba3ff]">
														{tu('coinbase_onramp_waiting_progress')}
													</p>
												) : null}
											</div>
											{coinbaseOnrampStatus === 'waiting' ? (
												<button
													type="button"
													className={`${HOME_TOUCH_BUTTON_CLASS} mt-2 flex h-12 w-full max-w-sm items-center justify-center gap-2 rounded-full bg-[#0052ff] text-[15px] font-semibold text-white disabled:opacity-60`}
													aria-label={tu('continue_in_coinbase')}
													aria-busy={coinbaseOnrampOpening}
													disabled={coinbaseOnrampOpening}
													data-touch-priority="1"
													{...continueCoinbaseOnrampCheckoutTap}
												>
													<span className="flex h-6 w-6 items-center justify-center rounded-full bg-white">
														<CoinbaseCMark className="h-5 w-5" />
													</span>
													{tu('continue_in_coinbase')}
												</button>
											) : null}
										</div>
									)}

									{coinbaseOnrampStatus === 'canceled' && (
										<div className="flex flex-1 flex-col items-center justify-center gap-4 px-2 text-center">
											<div className="flex h-16 w-16 items-center justify-center rounded-full bg-slate-100 dark:bg-slate-800">
												<Ban className="h-8 w-8 text-slate-500 dark:text-slate-300" aria-hidden />
											</div>
											<div className="space-y-2">
												<p className="text-lg font-semibold text-[#191c1d] dark:text-slate-100">
													{tu('coinbase_onramp_canceled_title')}
												</p>
												<p className="text-[15px] leading-snug text-[#737687] dark:text-slate-400">
													{tu('coinbase_onramp_canceled_hint')}
												</p>
											</div>
										</div>
									)}

									{coinbaseOnrampStatus === 'error' && (
										<div className="flex flex-1 flex-col items-center justify-center gap-4 px-2 text-center">
											<div className="flex h-16 w-16 items-center justify-center rounded-full bg-amber-50 dark:bg-amber-950/40">
												<AlertTriangle className="h-8 w-8 text-amber-500" aria-hidden />
											</div>
											<div className="space-y-2">
												<p className="text-lg font-semibold text-[#191c1d] dark:text-slate-100">
													{tu('coinbase_onramp_error_title')}
												</p>
												<p
													role="alert"
													className="text-[15px] leading-snug text-[#737687] dark:text-slate-400"
												>
													{coinbaseOnrampStatusError || tu('coinbase_could_not_open')}
												</p>
											</div>
											<button
												type="button"
												className={`${HOME_TOUCH_BUTTON_CLASS} mt-2 flex h-12 w-full max-w-sm items-center justify-center gap-2 rounded-full bg-[#0052ff] text-[15px] font-semibold text-white disabled:opacity-60`}
												aria-label={tu('continue_in_coinbase')}
												aria-busy={coinbaseOnrampOpening}
												disabled={coinbaseOnrampOpening}
												data-touch-priority="1"
												{...continueCoinbaseOnrampCheckoutTap}
											>
												<span className="flex h-6 w-6 items-center justify-center rounded-full bg-white">
													<CoinbaseCMark className="h-5 w-5" />
												</span>
												{tu('continue_in_coinbase')}
											</button>
										</div>
									)}

									{coinbaseOnrampStatus === 'success' && (
										<div className="flex flex-1 flex-col items-center justify-center gap-4 px-2 text-center">
											<div className="flex h-16 w-16 items-center justify-center rounded-full bg-emerald-50 dark:bg-emerald-950/40">
												<Check className="h-8 w-8 text-emerald-500" strokeWidth={2.5} aria-hidden />
											</div>
											<div className="space-y-2">
												<p className="text-lg font-semibold text-[#191c1d] dark:text-slate-100">
													{tu('coinbase_onramp_success_title')}
												</p>
												<p className="text-[15px] leading-snug text-[#737687] dark:text-slate-400">
													{tu('coinbase_onramp_success_subtitle')}
												</p>
											</div>
											<div className="mt-1 w-full max-w-sm rounded-2xl border border-[#dce2f7] bg-[#e9edff] px-5 py-4 dark:border-slate-600 dark:bg-slate-800">
												<p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#737687] dark:text-slate-400">
													USDC
												</p>
												<p className="mt-1 text-3xl font-bold tracking-tight text-[#191c1d] dark:text-slate-100">
													$
													{coinbaseOnrampNewBalance ||
														(Number.isFinite(Number(usdcbalance))
															? Number(usdcbalance).toFixed(2)
															: '0.00')}
												</p>
											</div>
										</div>
									)}
								</div>
							</motion.div>
						</>
					) : null}
				</AnimatePresence>,
				document.body
			)}

			{createPortal(
				<AnimatePresence>
					{showPayReceiveSheet && receiveWalletTransferStatusOpen && selectedReceiveWallet ? (
						<>
							<motion.div
								className="fixed inset-0 z-[10022] bg-black/40 backdrop-blur-md"
								initial={{ opacity: 0 }}
								animate={{ opacity: 1 }}
								exit={{ opacity: 0 }}
								transition={{ duration: 0.2 }}
								role="button"
								tabIndex={-1}
								aria-label={tu('close')}
								data-touch-priority="1"
								{...closeReceiveWalletTransferStatusTap}
							/>
							<motion.div
								className="fixed bottom-0 left-0 right-0 z-[10023] flex h-[92dvh] max-h-[92dvh] flex-col overflow-hidden overscroll-contain rounded-t-2xl bg-white shadow-[0_-20px_50px_rgba(0,0,0,0.14)]"
								initial={{ y: '100%' }}
								animate={{ y: 0 }}
								exit={{ y: '100%' }}
								transition={{ duration: 0.3, ease: 'easeOut' }}
								role="dialog"
								aria-modal="true"
								aria-label={selectedReceiveWallet.label}
							>
								<div className="flex shrink-0 justify-center pb-1 pt-2">
									<div className="h-1.5 w-12 rounded-full bg-gray-300" />
								</div>
								<div
									className="relative flex shrink-0 items-center px-4"
									style={{ paddingTop: 'max(0.25rem, env(safe-area-inset-top, 0px))' }}
								>
									<BeamioCircularBackButton
										variant="onLight"
										onClick={closeReceiveWalletTransferStatus}
										tabIndex={-1}
									/>
								</div>
								<header className="shrink-0 px-5 pb-3 pt-4">
									<p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-[#737687]">
										{tu('receive_from_a_wallet')}
									</p>
									<h2 className="mt-1 text-[1.375rem] font-bold tracking-tight text-[#191c1d]">
										{selectedReceiveWallet.label}
									</h2>
								</header>
								<div className="flex min-h-0 flex-1 flex-col px-5 pb-[max(1.5rem,env(safe-area-inset-bottom,0px))]">
									{(receiveWalletTransferStatus === 'signing' ||
										receiveWalletTransferStatus === 'waiting') && (
										<div className="flex flex-1 flex-col items-center justify-center gap-4 px-2 text-center">
											<div className="flex h-16 w-16 items-center justify-center rounded-full bg-[#e9edff]">
												<Loader2 className="h-8 w-8 animate-spin text-[#0051d1]" aria-hidden />
											</div>
											<div className="space-y-2">
												<p className="text-lg font-semibold text-[#191c1d]">
													{receiveWalletTransferStatus === 'signing'
														? tu('receive_wallet_signing_title')
														: tu('receive_wallet_waiting_title')}
												</p>
												<p className="text-[15px] leading-snug text-[#737687]">
													{receiveWalletTransferStatus === 'signing'
														? tu('receive_wallet_signing_hint')
														: tu('receive_wallet_waiting_hint')}
												</p>
												{receiveWalletTransferStatus === 'waiting' ? (
													<p className="text-sm font-medium text-[#0051d1]">
														{tu('receive_wallet_waiting_progress')}
													</p>
												) : null}
											</div>
										</div>
									)}

									{receiveWalletTransferStatus === 'canceled' && (
										<div className="flex flex-1 flex-col items-center justify-center gap-4 px-2 text-center">
											<div className="flex h-16 w-16 items-center justify-center rounded-full bg-slate-100">
												<Ban className="h-8 w-8 text-slate-500" aria-hidden />
											</div>
											<div className="space-y-2">
												<p className="text-lg font-semibold text-[#191c1d]">
													{tu('receive_wallet_canceled_title')}
												</p>
												<p className="text-[15px] leading-snug text-[#737687]">
													{tu('receive_wallet_canceled_hint')}
												</p>
											</div>
											<button
												type="button"
												className={`${HOME_TOUCH_BUTTON_CLASS} mt-2 flex h-12 w-full max-w-sm items-center justify-center rounded-full bg-[#0051d1] text-[15px] font-semibold text-white`}
												aria-label={tu('done')}
												data-touch-priority="1"
												onClick={closeReceiveWalletTransferStatus}
											>
												{tu('done')}
											</button>
										</div>
									)}

									{receiveWalletTransferStatus === 'error' && (
										<div className="flex flex-1 flex-col items-center justify-center gap-4 px-2 text-center">
											<div className="flex h-16 w-16 items-center justify-center rounded-full bg-amber-50">
												<AlertTriangle className="h-8 w-8 text-amber-500" aria-hidden />
											</div>
											<div className="space-y-2">
												<p className="text-lg font-semibold text-[#191c1d]">
													{tu('receive_wallet_error_title')}
												</p>
												<p
													role="alert"
													className="text-[15px] leading-snug text-[#737687]"
												>
													{receiveWalletStatusError || tu('receive_wallet_error_title')}
												</p>
											</div>
											<button
												type="button"
												className={`${HOME_TOUCH_BUTTON_CLASS} mt-2 flex h-12 w-full max-w-sm items-center justify-center rounded-full bg-[#0051d1] text-[15px] font-semibold text-white`}
												aria-label={tu('done')}
												data-touch-priority="1"
												onClick={closeReceiveWalletTransferStatus}
											>
												{tu('done')}
											</button>
										</div>
									)}

									{receiveWalletTransferStatus === 'success' && (
										<div className="flex flex-1 flex-col items-center justify-center gap-4 px-2 text-center">
											<div className="flex h-16 w-16 items-center justify-center rounded-full bg-emerald-50">
												<Check className="h-8 w-8 text-emerald-500" strokeWidth={2.5} aria-hidden />
											</div>
											<div className="space-y-2">
												<p className="text-lg font-semibold text-[#191c1d]">
													{tu('receive_wallet_success_title')}
												</p>
												<p className="text-[15px] leading-snug text-[#737687]">
													{tu('receive_wallet_success_subtitle')}
												</p>
											</div>
											<div className="mt-1 w-full max-w-sm rounded-2xl border border-[#dce2f7] bg-[#e9edff] px-5 py-4">
												<p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#737687]">
													USDC
												</p>
												<p className="mt-1 text-3xl font-bold tracking-tight text-[#191c1d]">
													$
													{receiveWalletNewBalance ||
														(Number.isFinite(Number(usdcbalance))
															? Number(usdcbalance).toFixed(2)
															: '0.00')}
												</p>
											</div>
											<button
												type="button"
												className={`${HOME_TOUCH_BUTTON_CLASS} mt-2 flex h-12 w-full max-w-sm items-center justify-center rounded-full bg-[#0051d1] text-[15px] font-semibold text-white`}
												aria-label={tu('done')}
												data-touch-priority="1"
												onClick={closeReceiveWalletTransferStatus}
											>
												{tu('done')}
											</button>
										</div>
									)}
								</div>
							</motion.div>
						</>
					) : null}
				</AnimatePresence>,
				document.body
			)}

			{/* Add Cash — 与 beamio.ca renderAction 同结构（methods / store_qr / coinbase / topup_store） */}
			{createPortal(
				<AnimatePresence>
					{showAddCashSheet && (
						<>
							<motion.div
								className="fixed inset-0 z-[9997] bg-black/40 backdrop-blur-md"
								initial={{ opacity: 0 }}
								animate={{ opacity: 1 }}
								exit={{ opacity: 0 }}
								transition={{ duration: 0.2 }}
								onClick={closeAddCashSheet}
							/>
							<motion.div
								className="fixed left-0 right-0 bottom-0 z-[9998] bg-white dark:bg-slate-900 rounded-t-[2.5rem] shadow-2xl flex flex-col max-h-[85dvh] pb-[calc(env(safe-area-inset-bottom)+1.5rem)] shadow-[0_-10px_40px_rgba(0,0,0,0.1)]"
								initial={{ y: '100%' }}
								animate={{ y: 0 }}
								exit={{ y: '100%' }}
								transition={{ type: 'spring', damping: 30, stiffness: 300 }}
								onClick={(e) => e.stopPropagation()}
							>
								<div className="flex-shrink-0 flex items-center justify-between px-4 pt-2 pb-1">
									<div className="w-10" />
									<div className="w-12 h-1.5 rounded-full bg-gray-200 dark:bg-slate-600" />
									{addCashMode === 'methods' ? (
										<button
											type="button"
											onClick={closeAddCashSheet}
											className="w-10 h-10 rounded-full flex items-center justify-center text-gray-500 hover:bg-gray-100 dark:hover:bg-slate-700 transition-colors"
											aria-label={tu('close')}
										>
											<X className="h-5 w-5 text-[#191c1d] dark:text-slate-100" aria-hidden />
										</button>
									) : (
										<div className="w-10" aria-hidden />
									)}
								</div>
								<div className="flex-1 overflow-y-auto min-h-0 overscroll-contain px-6 pb-4 flex flex-col">
									{showAddUsdcInSheet ? (
										<>
											<BeamioAddUSDCFlow
												embedInSheet
												handoffWindow={coinbaseHandoffRef.current}
												onOpened={() => {
													coinbaseHandoffRef.current = null
													closeAddCashSheet()
												}}
												onCancel={() => {
													closeReservedExternalWindow(coinbaseHandoffRef.current)
													coinbaseHandoffRef.current = null
													closeAddCashSheet()
												}}
											/>
										</>
									) : addCashMode === 'methods' ? (
										<>
											<h3 className="text-2xl font-bold text-gray-900 dark:text-slate-100 mb-2 tracking-tight text-center">
												Add Funds
											</h3>
											<p className="text-sm text-gray-500 dark:text-slate-400 mb-8 text-center px-4">
												Fund your self-custodial wallet or top up merchant cards.
											</p>
											<div className="space-y-3 mb-auto">
												<h4 className="text-sm font-bold text-gray-900 dark:text-slate-100 mb-3 px-1">{tu('funding_source')}</h4>
												<button
													type="button"
													onClick={() => setAddCashMode('store_qr')}
													className="w-full text-left bg-white dark:bg-slate-800/80 border border-[#1562f0]/50 rounded-2xl p-4 flex items-center justify-between shadow-sm cursor-pointer hover:bg-[#1562f0]/10 dark:hover:bg-[#1562f0]/15 active:scale-[0.98] transition-all relative overflow-hidden group"
												>
													<div className="absolute top-0 right-0 w-24 h-24 bg-[#1562f0]/20 rounded-full -mr-10 -mt-10 blur-xl group-hover:bg-[#1562f0]/30 transition-colors" />
													<div className="flex items-center relative z-10">
														<div className="w-10 h-10 bg-[#1562f0] rounded-xl flex items-center justify-center mr-3 shadow-sm">
															<Store className="text-white" size={20} />
														</div>
														<div>
															<p className="font-bold text-gray-900 dark:text-slate-100">{tu('load_store_card_via_cashier')}</p>
															<p className="text-xs text-gray-600 dark:text-slate-400">{tu('give_physical_cash_to_the_issuing_merchant')}</p>
														</div>
													</div>
													<QrCode className="text-gray-900 dark:text-slate-100 relative z-10" size={20} />
												</button>
												<button
													type="button"
													onClick={() => setAddCashMode('stripe')}
													className="w-full text-left bg-white dark:bg-slate-800/80 border border-gray-200 dark:border-slate-600 rounded-2xl p-4 flex items-center justify-between shadow-sm cursor-pointer hover:bg-gray-50 dark:hover:bg-slate-700/50 active:scale-[0.98] transition-all mt-4"
												>
													<div className="flex items-center">
														<div className="w-10 h-10 bg-[#0051d1] rounded-xl flex items-center justify-center mr-3 shadow-sm">
															<CreditCard className="text-white" size={20} />
														</div>
														<div>
															<p className="font-bold text-gray-900 dark:text-slate-100">Buy USDC with card</p>
															<p className="text-xs text-gray-500 dark:text-slate-400">Card checkout. USDC sent to your EOA Wallet.</p>
														</div>
													</div>
													<ChevronRight className="text-gray-400" size={20} />
												</button>
												<button
													type="button"
													onClick={() => setAddCashMode('coinbase')}
													className="w-full text-left bg-white dark:bg-slate-800/80 border border-gray-200 dark:border-slate-600 rounded-2xl p-4 flex items-center justify-between shadow-sm cursor-pointer hover:bg-gray-50 dark:hover:bg-slate-700/50 active:scale-[0.98] transition-all mt-4"
												>
													<div className="flex items-center">
														<div className="w-10 h-10 bg-[#0052FF] rounded-xl flex items-center justify-center mr-3 shadow-sm">
															<span className="text-white font-bold text-xl">C</span>
														</div>
														<div>
															<p className="font-bold text-gray-900 dark:text-slate-100">{tu('buy_usdc_via_coinbase')}</p>
															<p className="text-xs text-gray-500 dark:text-slate-400">3rd-party platform. Auto-deposits to wallet.</p>
														</div>
													</div>
													<ChevronRight className="text-gray-400" size={20} />
												</button>
												<button
													type="button"
													onClick={() => setAddCashMode('topup_store')}
													className="w-full text-left bg-white dark:bg-slate-800/80 border border-gray-200 dark:border-slate-600 rounded-2xl p-4 flex items-center justify-between shadow-sm cursor-pointer hover:bg-gray-50 dark:hover:bg-slate-700/50 active:scale-[0.98] transition-all mt-4"
												>
													<div className="flex items-center">
														<div className="w-10 h-10 bg-[#1562f0]/10 dark:bg-slate-700 border border-[#1562f0]/20 dark:border-slate-600 rounded-xl flex items-center justify-center mr-3">
															<ArrowRightLeft className="text-[#1562f0] dark:text-[#6ba3ff]" size={20} />
														</div>
														<div>
															<p className="font-bold text-gray-900 dark:text-slate-100">{tu('top_up_store_card')}</p>
															<p className="text-xs text-gray-500 dark:text-slate-400">{tu('use_your_usdc_to_fund_a_merchant_card')}</p>
														</div>
													</div>
													<ChevronRight className="text-gray-400" size={20} />
												</button>
											</div>
										</>
									) : addCashMode === 'store_qr' ? (
										<>
											<div className="flex items-center mb-6 w-full relative">
												<BeamioCircularBackButton
													onClick={() => setAddCashMode('methods')}
													className="absolute left-0 top-1"
												/>
												<h3 className="text-xl font-bold text-gray-900 dark:text-slate-100 tracking-tight mx-auto">{tu('store_deposit')}</h3>
											</div>
											<div className="flex flex-col items-center justify-center mb-auto pt-4">
												<p className="text-sm text-gray-500 dark:text-slate-400 mb-8 text-center max-w-[260px] leading-relaxed">
													Show this code to the <span className="font-bold text-gray-900 dark:text-slate-100">{tu('issuing_merchant')}</span> and hand
													them your paper cash.
												</p>
												<div className="w-64 h-64 bg-white dark:bg-slate-800 rounded-[2rem] p-4 mb-6 shadow-md border border-gray-100 dark:border-slate-600">
													<div className="w-full h-full bg-gray-50 dark:bg-slate-900/80 rounded-2xl flex flex-col items-center justify-center relative overflow-hidden border border-gray-200 dark:border-slate-600">
														{addCashDepositAddress ? (
															<QRCodeCanvas
																value={addCashDepositAddress}
																size={180}
																className="rounded-xl"
																includeMargin={false}
															/>
														) : (
															<QrCode size={140} className="text-gray-900 dark:text-slate-300" />
														)}
													</div>
												</div>
											</div>
										</>
									) : addCashMode === 'stripe' ? (
										<>
											<div className="flex items-center mb-6 w-full relative">
												<BeamioCircularBackButton
													onClick={() => {
														if (addCashOpenedAsStripe) {
															closeAddCashSheet()
															return
														}
														setAddCashMode('methods')
													}}
													className="absolute left-0 top-1"
												/>
												<h3 className="text-xl font-bold text-gray-900 dark:text-slate-100 tracking-tight mx-auto">Buy USDC with card</h3>
											</div>
											<EoaUsdcStripePanel walletAddress={resolveStripeDepositEoa(profiles)} />
										</>
									) : addCashMode === 'coinbase' ? (
										<>
											<div className="flex items-center mb-6 w-full relative">
												<BeamioCircularBackButton
													onClick={() => {
														if (addCashOpenedAsStripe) {
															closeAddCashSheet()
															return
														}
														setAddCashMode('methods')
													}}
													className="absolute left-0 top-1"
												/>
												<h3 className="text-xl font-bold text-gray-900 dark:text-slate-100 tracking-tight mx-auto">Coinbase</h3>
											</div>
											<div className="flex flex-col items-center justify-center mb-auto pt-4 w-full">
												<div className="w-16 h-16 bg-[#0052FF] rounded-2xl flex items-center justify-center text-white font-bold text-3xl shadow-lg mb-6">
													C
												</div>
												<h4 className="text-lg font-bold text-gray-900 dark:text-slate-100 mb-2">{tu('buy_usdc_directly')}</h4>
												<p className="text-sm text-gray-500 dark:text-slate-400 mb-8 text-center px-4 leading-relaxed">
													CashTrees is a self-custodial wallet and never touches your fiat. You will be securely redirected to Coinbase to
													complete your purchase. USDC will auto-deposit to your wallet.
												</p>
												<div className="w-full max-w-[280px] bg-gray-50 dark:bg-slate-800/80 rounded-2xl p-4 border border-gray-200 dark:border-slate-600 mb-6 shadow-sm">
													<div className="flex justify-between items-center mb-3 gap-2">
														<span className="text-xs text-gray-500 dark:text-slate-400 font-medium shrink-0">{tu('to_wallet')}</span>
														<span className="text-xs font-mono text-gray-900 dark:text-slate-100 font-bold bg-white dark:bg-slate-900 px-2 py-1 rounded shadow-sm border border-gray-100 dark:border-slate-600 truncate max-w-[60%]">
															{addCashDepositAddress || '—'}
														</span>
													</div>
													<div className="flex justify-between items-center">
														<span className="text-xs text-gray-500 dark:text-slate-400 font-medium">{tu('network')}</span>
														<div className="flex items-center bg-white dark:bg-slate-900 px-2 py-1 rounded shadow-sm border border-gray-100 dark:border-slate-600">
															<div className="w-3.5 h-3.5 bg-[#1562f0] rounded-full flex items-center justify-center mr-1.5" />
															<span className="text-xs font-bold text-gray-900 dark:text-slate-100">Base</span>
														</div>
													</div>
												</div>
												<button
													type="button"
													onClick={() => {
														closeReservedExternalWindow(coinbaseHandoffRef.current)
														coinbaseHandoffRef.current = reserveExternalBrowserWindow()
														setShowAddUsdcInSheet(true)
													}}
													className="w-full max-w-[280px] py-4 rounded-2xl font-bold bg-[#0052FF] text-white hover:bg-[#0047e0] active:scale-[0.98] transition-all shadow-lg"
												>
													Continue with Coinbase
												</button>
											</div>
										</>
									) : addCashMode === 'topup_store' ? (
										isSelectingTopUpStore ? (
											<div className="flex flex-col h-full min-h-[280px]">
												<div className="flex items-center mb-6 relative w-full">
													<button
														type="button"
														onClick={() => setIsSelectingTopUpStore(false)}
														className="absolute left-0 p-2 text-gray-400 hover:bg-gray-100 dark:hover:bg-slate-700 rounded-full transition-colors"
														aria-label={tu('back')}
													>
														<ChevronLeft size={20} />
													</button>
													<h3 className="text-lg font-bold text-gray-900 dark:text-slate-100 mx-auto">{tu('select_store_card')}</h3>
												</div>
												<div className="space-y-4 overflow-y-auto pb-6">
													{homeStoreCards.map((card) => {
														const IconCmp = card.icon
														return (
															<button
																type="button"
																key={card.id}
																onClick={() => {
																	setTopUpStore(card)
																	setIsSelectingTopUpStore(false)
																}}
																className="w-full flex items-center p-4 bg-gray-50 dark:bg-slate-800/80 border border-gray-200 dark:border-slate-600 rounded-2xl cursor-pointer hover:border-[#1562f0] dark:hover:border-[#1562f0] hover:bg-[#1562f0]/5 dark:hover:bg-[#1562f0]/10 transition-colors shadow-sm text-left"
															>
																<div
																	className={`w-12 h-12 rounded-xl flex items-center justify-center mr-4 shadow-inner bg-gradient-to-br ${card.color} text-white`}
																>
																	<IconCmp size={18} />
																</div>
																<div className="flex-1 min-w-0">
																	<h4 className="font-bold text-gray-900 dark:text-slate-100">{card.name}</h4>
																	<p className="text-[10px] text-gray-500 dark:text-slate-400 font-bold uppercase tracking-wider">{card.type}</p>
																</div>
																<div className="text-right shrink-0">
																	<p className="text-sm font-bold text-gray-900 dark:text-slate-100">CA$ {card.balanceCad.toFixed(2)}</p>
																</div>
															</button>
														)
													})}
												</div>
											</div>
										) : (
											<>
												<div className="flex items-center mb-6 w-full relative">
													<BeamioCircularBackButton
														onClick={() => setAddCashMode('methods')}
														className="absolute left-0 top-1"
													/>
													<h3 className="text-xl font-bold text-gray-900 dark:text-slate-100 tracking-tight mx-auto">{tu('top_up_store_card')}</h3>
												</div>
												<div className="flex flex-col mb-auto pt-2 w-full">
													<div className="bg-gray-50 dark:bg-slate-800/80 border border-gray-200 dark:border-slate-600 rounded-3xl p-5 mb-2 relative shadow-inner">
														<div className="flex justify-between items-center mb-2">
															<span className="text-sm font-semibold text-gray-500 dark:text-slate-400">{tu('from_vault_usdc')}</span>
															<span className="text-xs font-bold text-gray-400 dark:text-slate-500">Bal: {addCashVaultUsdc.toFixed(2)}</span>
														</div>
														<div className="flex items-center justify-between gap-2">
															<span className="text-3xl font-bold text-gray-900 dark:text-slate-100 break-all">
																{addCashAmountCad &&
																addCashTopUpCadPerUsdc > 0 &&
																Number.isFinite(parseFloat(addCashAmountCad))
																	? (parseFloat(addCashAmountCad) / addCashTopUpCadPerUsdc).toFixed(2)
																	: '0.00'}
															</span>
															<div className="flex items-center bg-white dark:bg-slate-900 px-3 py-1.5 rounded-full shadow-sm border border-gray-100 dark:border-slate-600 shrink-0">
																<div className="w-5 h-5 bg-[#1562f0] rounded-full flex items-center justify-center text-white font-bold text-[10px] mr-1.5">
																	$
																</div>
																<span className="text-sm font-bold text-gray-900 dark:text-slate-100">USDC</span>
															</div>
														</div>
													</div>
													<div className="flex justify-center -my-4 relative z-10">
														<div className="w-10 h-10 bg-white dark:bg-slate-800 border border-gray-200 dark:border-slate-600 rounded-full flex items-center justify-center shadow-sm">
															<ArrowDownToLine size={18} className="text-gray-400" />
														</div>
													</div>
													<div className="bg-white dark:bg-slate-800/80 border border-[#1562f0]/50 rounded-3xl p-5 mt-2 relative shadow-sm">
														<div className="flex justify-between items-center mb-2">
															<span className="text-sm font-semibold text-gray-500 dark:text-slate-400">{tu('to_store_card_cad')}</span>
															<button
																type="button"
																onClick={() => setIsSelectingTopUpStore(true)}
																className="text-xs text-[#1562f0] dark:text-[#6ba3ff] font-bold hover:underline"
															>
																Change
															</button>
														</div>
														<div className="flex items-center justify-between mb-4">
															<div className="flex items-center gap-2 min-w-0">
																<div
																	className={`w-6 h-6 rounded-full bg-gradient-to-br ${topUpStore.color} border border-gray-200 dark:border-slate-600 shadow-inner shrink-0`}
																/>
																<span className="font-bold text-gray-900 dark:text-slate-100 truncate">{topUpStore.name}</span>
															</div>
														</div>
														<div className="flex items-center justify-between gap-2">
															<input
																type="number"
																placeholder="0.00"
																value={addCashAmountCad}
																onChange={(e) => setAddCashAmountCad(e.target.value)}
																inputMode="decimal"
																autoComplete="off"
																className="bg-transparent text-3xl font-bold text-[#1562f0] dark:text-[#6ba3ff] outline-none w-1/2 min-w-0 placeholder-[#1562f0]/30 dark:placeholder-[#6ba3ff]/35 [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none [-moz-appearance:textfield]"
															/>
															<div className="flex items-center bg-gray-50 dark:bg-slate-900 px-3 py-1.5 rounded-full border border-gray-100 dark:border-slate-600 shrink-0">
																<span className="text-sm font-bold text-gray-700 dark:text-slate-200">CAD</span>
															</div>
														</div>
													</div>
													<div className="mt-8 bg-gray-50 dark:bg-slate-800/50 rounded-2xl p-4 border border-gray-200 dark:border-slate-600">
														<div className="flex justify-between items-start gap-2 text-sm mb-2">
															<span className="text-gray-500 dark:text-slate-400 shrink-0">{tu('exchange_rate')}</span>
															<div className="flex flex-col items-end gap-1 min-w-0">
																<div className="flex items-center gap-2">
																	<span className="font-semibold text-gray-900 dark:text-slate-100 text-right inline-flex items-center gap-1">
																		1 USDC = {addCashTopUpCadPerUsdc.toFixed(4)} CAD
																		{topUpOracleLoading && topUpRateRefreshStatus === 'idle' ? (
																			<Loader2 className="w-3.5 h-3.5 animate-spin text-[#1562f0] shrink-0" aria-hidden />
																		) : null}
																	</span>
																	<button
																		type="button"
																		onClick={() => void refreshTopUpOracleRate(true)}
																		disabled={topUpRateRefreshStatus !== 'idle'}
																		className="p-1.5 rounded-lg border border-gray-200 dark:border-slate-600 bg-white dark:bg-slate-800 text-gray-600 dark:text-slate-300 disabled:opacity-60 disabled:cursor-not-allowed shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#1562f0]/60"
																		aria-label="Refresh exchange rate"
																	>
																		{topUpRateRefreshStatus === 'loading' ? (
																			<Loader2 className="w-4 h-4 animate-spin" aria-hidden />
																		) : topUpRateRefreshStatus === 'success' ? (
																			<Check className="w-4 h-4 text-[#1562f0]" aria-hidden />
																		) : topUpRateRefreshStatus === 'error' ? (
																			<AlertTriangle className="w-4 h-4 text-amber-500" aria-hidden />
																		) : (
																			<RefreshCw className="w-4 h-4" aria-hidden />
																		)}
																	</button>
																</div>
																<span className="text-[10px] text-gray-400 dark:text-slate-500 text-right">
																	Base BeamioOracle (USDC→CAD)
																</span>
															</div>
														</div>
														{topUpOracleError ? (
															<p className="text-[11px] text-amber-600 dark:text-amber-400 mb-1">
																Oracle unreachable; using app cache fallback. Use refresh to retry.
															</p>
														) : null}
														<p className="text-[11px] text-gray-400 dark:text-slate-500">
															Demo: store card balances update locally only; vault balance follows chain after refresh.
														</p>
													</div>
													<button
														type="button"
														onClick={handleConfirmHomeTopUp}
														disabled={
															!addCashAmountCad ||
															addCashTopUpCadPerUsdc <= 0 ||
															!Number.isFinite(parseFloat(addCashAmountCad)) ||
															parseFloat(addCashAmountCad) / addCashTopUpCadPerUsdc > addCashVaultUsdc
														}
														className={`w-full py-4 mt-6 rounded-2xl font-bold transition-all flex items-center justify-center gap-2 ${
															!addCashAmountCad ||
															addCashTopUpCadPerUsdc <= 0 ||
															!Number.isFinite(parseFloat(addCashAmountCad)) ||
															parseFloat(addCashAmountCad) / addCashTopUpCadPerUsdc > addCashVaultUsdc
																? 'bg-gray-200 dark:bg-slate-700 text-gray-400 dark:text-slate-500 cursor-not-allowed'
																: 'bg-[#1562f0] hover:bg-[#1257d9] active:scale-95 text-white shadow-[0_4px_14px_rgba(21,98,240,0.45)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#1562f0]/80 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-900'
														}`}
													>
														<ArrowDownToLine
															size={20}
															className={
																!addCashAmountCad ||
																addCashTopUpCadPerUsdc <= 0 ||
																!Number.isFinite(parseFloat(addCashAmountCad)) ||
																parseFloat(addCashAmountCad) / addCashTopUpCadPerUsdc > addCashVaultUsdc
																	? 'text-gray-400'
																	: 'text-white'
															}
														/>
														Confirm Top Up
													</button>
												</div>
											</>
										)
									) : null}
								</div>
							</motion.div>
						</>
					)}
				</AnimatePresence>,
				document.body
			)}


			{showFuelView && createPortal(
				<AnimatePresence>
					<motion.div
						key="fuel-view-overlay"
						className="fixed inset-0 z-[9999] bg-white dark:bg-slate-900 flex flex-col"
						initial={{ x: "100%" }}
						animate={{ x: 0 }}
						exit={{ x: "100%" }}
						transition={{ duration: 0.28, ease: "easeOut" }}
					>
						<div className="flex-1 overflow-y-auto min-h-0 overscroll-contain pt-[env(safe-area-inset-top)]">
							<FuelView
								onClose={() => setShowFuelView(false)}
								bUnitBalance={bUnitBalance}
								account={profiles?.[0]?.keyID}
								onRefresh={() => {
									const p = profiles?.[0]
									if (p?.keyID) getBUnitBalanceOnConet(p.keyID).then((read) => setBUnitBalance(bunitBalanceView(read))).catch(() => setBUnitBalance('unavailable'))
								}}
							/>
						</div>
					</motion.div>
				</AnimatePresence>,
				document.body
			)}

			{!openSearch && showAlphaHowItWorks && createPortal(
				<AnimatePresence>
					<motion.div
						key="modal-overlay"
						className="
							fixed inset-0 z-[9999] bg-white dark:bg-slate-900 flex flex-col
						"
						initial={{ x: "100%" }}
						animate={{ x: 0 }}
						exit={{ x: "100%" }}
						transition={{ duration: 0.28, ease: "easeOut" }}
						onTouchMove={(e) => e.stopPropagation()}
					>
					{/* 顶部 Header */}
					<BeamioNavBack
						title={
							showAlphaHowItWorks === 'BeamioAlphaHowItWorks' ? 'How Beamio Alpha works'
							: showAlphaHowItWorks === 'BeamioLearnHowItWorksCard' ? 'How Beamio works'
							: showAlphaHowItWorks === 'BeamioTestBalance' ? 'About this 0.2 USDC'
							: showAlphaHowItWorks === '支付' ? '支付'
							: ''
						}
						onClose={() => {
							setShowAlphaHowItWorks('')
							setShowFooter(true)
						}}
						onMore={() => {

						}}
					/>

						{/* 内容区域 */}
						<div className="flex-1 overflow-y-auto min-h-0 overscroll-contain">
							{showAlphaHowItWorks === 'BeamioAlphaHowItWorks' && <BeamioAlphaHowItWorks />}
							{showAlphaHowItWorks === 'BeamioLearnHowItWorksCard' && <BeamioLearnHowItWorksCard />}
							{showAlphaHowItWorks === 'BeamioAlphaDropConfirm' && (
							<BeamioAlphaDropConfirm
								wallet={myAddress}
								close={(success) => {
									setShowAlphaHowItWorks('')

									if (!success) return
									if (success === 'error') {
										return setShowGetFaucet('sameIP')
									}
									storee()
									setShowGetFaucet('finished')
								}}
							/>
							)}
							{showAlphaHowItWorks === 'BeamioTestBalance' && <BeamioTestBalanceDetailsCard />}
							
							
							{showAlphaHowItWorks === '支付' && <PayScreen 
								beamioer={userPreviewItem||undefined}
								close={path => {
									setShowAlphaHowItWorks('')
								}}
								onShowFuelCenter={() => {
									setShowAlphaHowItWorks('')
									setShowFuelView(true)
								}}
							/>}
							{showAlphaHowItWorks === 'OnrampOfframpGuide' && <OnrampOfframpGuide />}
							{/* @deprecated Page-version Add USDC hub. Prefer Fund upward drawer + Add Cash embedInSheet. */}
							{showAlphaHowItWorks === 'CoinbaseRamps' && <BeamioAddUSDCFlow />}
							{showAlphaHowItWorks === 'BeamioContactProfilePreview' && userPreviewItem && 
								<BeamioContactProfilePreview 
								item={userPreviewItem} 
								close={item => {
									setShowAlphaHowItWorks('')
									setSettingsOpen('支付')
									setShowFooter(false)
							}} />}

							{
								showAlphaHowItWorks === 'TransactionsItemDetail' && itemTx &&
								<TransactionsItemDetail
									localMode='pay' tx={itemTx}
								/>
							}

						</div>
					</motion.div>
				</AnimatePresence>
				, document.body
			)}



			{/**		检索	 */}
			{openSearch && createPortal(
				<div
					className="fixed inset-0 z-[9998] bg-white w-full h-full overscroll-none touch-action-none pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]"
					style={{ top: 0, left: 0, bottom: 0, right: 0 }}
				>
					<div className="h-full w-full flex flex-col">
						<BeamioSearch
							isOpen={openSearch}
							close={(item) => {
								
								if (!item || typeof item === "string") {
									
								} else {
									setUserPreviewItem(item)
									setShowAlphaHowItWorks('BeamioContactProfilePreview')
								}
								setShowFooter(true)
								setOpenSearch(false)
							}}
						/>
					</div>
				</div>,
				document.body
			)}

			{/* 底部向上弹出窗口 */}
			{settingsOpen ? (
			<div
			className="fixed inset-0 z-40 pointer-events-auto"
			>
				{/* 灰色遮罩：父页面不可用 */}
				<div
					className="absolute inset-0 bg-black/50 transition-opacity duration-300 ease-out opacity-100"
					onClick={() => {
						setShowFooter(true)
						setSettingsOpen('')
					}}
				/>

				{/* Bottom Sheet：全宽，从底部上来 */}
				<div
					className="absolute inset-x-0 bottom-0 transition-transform duration-300 ease-out translate-y-0"
					onTouchMove={(e) => e.stopPropagation()}
				>
					{/* Sheet 本体：h-auto 自适应内容高度 */}
					<div
					className={[
						"w-full",
						"bg-white dark:bg-slate-900",
						"rounded-t-[22px]",

						// ✅ 自适应高度，但最多不超过屏幕（避免顶到状态栏）
						// 你也可以改成 90dvh
						"max-h-[calc(100dvh-env(safe-area-inset-top)-12px)]",
						"h-auto",

						// ✅ 安全区：底部留出 Home indicator
						"pb-[env(safe-area-inset-bottom)]"
					].join(" ")}
					>
						{/* 顶部拖拽条（可选） */}
						<div className="pt-2 pb-1 flex justify-center">
							<div className="h-1 w-10 rounded-full bg-slate-300/70 dark:bg-white/15" />
						</div>


						{/* 内容区：内容少就不滚动；内容多才滚动 */}
						<div className="px-4 pb-4 overflow-y-auto">
							{ settingsOpen === 'BeamioBetaAccess' && 
							<BeamioBetaAccess 

							onClose={() => {
								setShowFooter(true)
								setSettingsOpen('')
							}} />}

							{ settingsOpen === '支付' && (
								<PayScreen 
									beamioer={userPreviewItem ?? undefined}
									close={() => {
										setSettingsOpen('')
										setShowFooter(true)
									}}
									onShowFuelCenter={() => {
										setSettingsOpen('')
										setShowFooter(true)
										setShowFuelView(true)
									}}
								/>
							)}
							{/* <div
								className="
								h-[24px]
								pb-[env(safe-area-inset-bottom)]
								pointer-events-none
								"
							/> */}
						</div>
					</div>
				</div>
			</div>
			) : null}

			<MyBrandsFullScreenDrawer
				open={showMyBrandsDrawer}
				onClose={() => setShowMyBrandsDrawer(false)}
				onAddNewMerchantCard={() => {
					setShowMyBrandsDrawer(false)
					navigate('/discover')
				}}
			/>

			{activateGiftVoucherScreen
				? createPortal(
						<AnimatePresence>
							<motion.div
								key="activate-gift-voucher-overlay"
								className="fixed inset-0 z-[10000] flex min-h-0 flex-col bg-white dark:bg-slate-900"
								initial={{ x: '100%' }}
								animate={{ x: 0 }}
								exit={{ x: '100%' }}
								transition={{ duration: 0.3, ease: 'easeOut' }}
							>
								{activateGiftVoucherScreen === 'activeCoupons' ? (
									identityEntryDisabled ? (
										<ShellChatUnavailableNotice onBack={() => setActivateGiftVoucherScreen('')} />
									) : (
										<ActiveCouponsScreen
											onBack={() => setActivateGiftVoucherScreen('')}
											onManualEntry={() => setActivateGiftVoucherScreen('redeemVoucher')}
											getPrivateKeyArmor={() => resolveSigningPrivateKeyArmor(profiles?.[0]) || undefined}
											onWalletUnlock={() => navigate('/settings')}
										/>
									)
								) : null}
								{activateGiftVoucherScreen === 'redeemVoucher' ? (
									<RedeemVoucherScreen
										onBack={() => setActivateGiftVoucherScreen('activeCoupons')}
										onActivateVoucher={(voucherInput) => {
											const path = buildRedeemVoucherHistoryPath(voucherInput)
											if (!path) return
											setActivateGiftVoucherScreen('')
											setShowFooter(true)
											navigate(path)
										}}
									/>
								) : null}
							</motion.div>
						</AnimatePresence>,
						document.body
					)
				: null}
		</div>
	)
}

export default Home
