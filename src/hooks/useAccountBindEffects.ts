/**
 * The account effects that write to CoNET or to the chain once an account is entered (approach a′): the AA ensure
 * (GET /api/ensureAAForEOAOnConet, a server-side write) and the stashed referrer / share-referee binds (contract writes).
 *
 * The effects run for the entered account only. A record without a valid mnemonic is never entered (see holdsBrowserStart in
 * App's init), so no separate flag is needed here. Moved here from App; the rule can be tested with the real effect logic
 * (see useAccountBindEffects.test.tsx).
 */
import { useEffect, useSyncExternalStore } from 'react'
import { ethers } from 'ethers'
import { ensureConetAaForProfileAndPersist } from '@/utils/ensureConetAa'
import { bindStashedShareRefereesIfNeeded } from '@/utils/discoverShareClickEvent'
import { DISCOVER_SHARE_REFERRER_STASHED_EVENT } from '@/utils/discoverShareReferrerStash'
import { AGENT_INVITE_INTRODUCER_STASHED_EVENT } from '@/utils/agentInviteIntroducerStash'
import { bindStashedAgentInviteReferrerIfNeeded } from '@/utils/agentInviteReferrerBind'
import { resolveSigningPrivateKeyArmor } from '@/utils/resolveSigningPrivateKeyArmor'
import { getChatAccessState, subscribeChatAccess } from '@/services/passcode/chatAccessGuard'

type SetProfiles = Parameters<typeof ensureConetAaForProfileAndPersist>[1]
/** The account's profile; the mnemonic field is read by the account route (the profile type does not declare it). */
type AccountProfile = profile & { mnemonicPhrase?: string }

export function useAccountBindEffects(opts: {
  isInitialLoading: boolean
  profiles: AccountProfile[] | undefined
  setProfiles: SetProfiles
}): void {
  const { isInitialLoading, profiles, setProfiles } = opts
  // Chat lock (chatAccessGuard): while locked the key resolves to '' (see resolveSigningPrivateKeyArmor). An effect that reads the key at run time
  // must run again on unlock, or the binds for the entered account are skipped until the next profile change.
  const chatLocked = useSyncExternalStore(subscribeChatAccess, () => getChatAccessState().locked)

  /** 钱包解锁后静默 ensure CoNET AA（任意路由；深链 /discover 不再仅限 Home `/`）。 */
  useEffect(() => {
    if (isInitialLoading) return
    const profile = profiles?.[0]
    const eoa = profile?.keyID?.trim()
    if (!eoa || !ethers.isAddress(eoa)) return
    const persistedAa = profile?.aaAccount?.trim()
    if (
      persistedAa &&
      ethers.isAddress(persistedAa) &&
      persistedAa.toLowerCase() !== eoa.toLowerCase()
    ) {
      return
    }
    void ensureConetAaForProfileAndPersist(profile, setProfiles)
  }, [isInitialLoading, profiles?.[0]?.keyID, profiles?.[0]?.aaAccount, setProfiles])

  /** Agent invite `invite=0x` → offline RegisterReferrer under introducer. */
  useEffect(() => {
    if (isInitialLoading) return
    const profile = profiles?.[0]
    const eoa = profile?.keyID?.trim()
    if (!eoa || !ethers.isAddress(eoa)) return
    // Wait until signing material exists (or bind's brief retry); keep stash otherwise.
    if (!resolveSigningPrivateKeyArmor(profile)) return
    void bindStashedAgentInviteReferrerIfNeeded(eoa)
  }, [
    isInitialLoading,
    profiles?.[0]?.keyID,
    profiles?.[0]?.privateKeyArmor,
    profiles?.[0]?.mnemonicPhrase,
    chatLocked,
  ])

  // The stash listener reads the key when the event fires, so it needs no lock dependency; the effect above reruns on unlock and picks up a stash that came while locked.
  useEffect(() => {
    if (typeof window === 'undefined') return
    const onStashed = () => {
      const profile = profiles?.[0]
      const eoa = profile?.keyID?.trim()
      if (!eoa || !ethers.isAddress(eoa)) return
      if (!resolveSigningPrivateKeyArmor(profile)) return
      void bindStashedAgentInviteReferrerIfNeeded(eoa)
    }
    window.addEventListener(AGENT_INVITE_INTRODUCER_STASHED_EVENT, onStashed)
    return () => window.removeEventListener(AGENT_INVITE_INTRODUCER_STASHED_EVENT, onStashed)
  }, [profiles?.[0]?.keyID, profiles?.[0]?.privateKeyArmor, profiles?.[0]?.mnemonicPhrase])

  /** Share-link `ref=` binds need the opener's AA, which usually appears after the first open. */
  useEffect(() => {
    if (isInitialLoading) return
    const profile = profiles?.[0]
    const eoa = profile?.keyID?.trim()
    const aa = profile?.aaAccount?.trim()
    if (!eoa || !ethers.isAddress(eoa)) return
    if (!aa || !ethers.isAddress(aa) || aa.toLowerCase() === eoa.toLowerCase()) return
    const privateKeyArmor = resolveSigningPrivateKeyArmor(profile)
    if (!privateKeyArmor) return
    void bindStashedShareRefereesIfNeeded(privateKeyArmor)
  }, [isInitialLoading, profiles?.[0]?.keyID, profiles?.[0]?.aaAccount, chatLocked])

  // Same as the stash listener above: the retry reads the key at event time, so no lock dependency is needed.
  useEffect(() => {
    if (isInitialLoading) return
    const retryBind = () => {
      const profile = profiles?.[0]
      const eoa = profile?.keyID?.trim()
      const aa = profile?.aaAccount?.trim()
      if (!eoa || !ethers.isAddress(eoa)) return
      if (!aa || !ethers.isAddress(aa) || aa.toLowerCase() === eoa.toLowerCase()) return
      const privateKeyArmor = resolveSigningPrivateKeyArmor(profile)
      if (!privateKeyArmor) return
      void bindStashedShareRefereesIfNeeded(privateKeyArmor)
    }
    window.addEventListener(DISCOVER_SHARE_REFERRER_STASHED_EVENT, retryBind)
    return () => window.removeEventListener(DISCOVER_SHARE_REFERRER_STASHED_EVENT, retryBind)
  }, [isInitialLoading, profiles?.[0]?.keyID, profiles?.[0]?.aaAccount])
}
