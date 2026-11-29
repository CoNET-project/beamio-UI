// Legacy route behavior while group chat is disabled: show a safe exit and do not open stored group state or enqueue work.
import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'
import GroupChatScreen from './GroupChatScreen'
import { pendingCountOf, resetPendingSendsForTest } from '@/services/pendingSends'

const OWN = `0x${'a1'.repeat(20)}`
const mockSend = jest.fn()
const mockCreate = jest.fn()
const mockEnd = jest.fn()
const mockList = jest.fn(() => [{ roster: { groupId: 'g1', members: [{ eoa: `0x${'a1'.repeat(20)}` }], policy: { name: 'synthetic group', owner: `0x${'a1'.repeat(20)}` } }, messages: [], proposals: [], tombstone: false }])
jest.mock('@/services/conetGroupChat', () => ({ createGroupChat: (...a: unknown[]) => mockCreate(...a), endGroupChat: (...a: unknown[]) => mockEnd(...a), listGroupChats: () => mockList(), sendGroupChatMessage: (...a: unknown[]) => mockSend(...a), subscribeGroupChats: jest.fn(() => () => undefined) }))
jest.mock('@/services/chat', () => ({ lookupRecipientRecord: jest.fn() }))
jest.mock('@/utils/recipientPublicKey', () => ({ resolveRecipientForSend: async () => ({ ok: true, publicArmored: 'k', routersArmoreds: 'r' }) }))
jest.mock('@/utils/globals', () => ({ CoNET_Data: { profiles: [{ keyID: `0x${'a1'.repeat(20)}` }] } }))
jest.mock('@/providers/BeamioTagDatabaseProvider', () => ({ useBeamioTagDatabase: () => ({ resolveTagPlain: () => '' }) }))
jest.mock('@/hooks/useVisualViewportFrame', () => ({ useVisualViewportFrame: () => undefined }))
jest.mock('@/components/BeamioCircularBackButton', () => ({ BeamioCircularBackButton: () => null, BEAMIO_CIRCULAR_BACK_ROW_CLASS: '' }))

beforeEach(() => { resetPendingSendsForTest(); mockSend.mockReset(); mockCreate.mockReset(); mockEnd.mockReset(); mockList.mockClear() })

it('legacy group screen shows a controlled unavailable state without reading or sending groups', () => {
	const onClose = jest.fn()
	render(<GroupChatScreen onClose={onClose} />)
	expect(screen.getByRole('status')).toHaveTextContent('Group chat is currently unavailable.')
	expect(screen.queryByPlaceholderText('Message')).not.toBeInTheDocument()
	expect(screen.queryByRole('button', { name: 'Create group' })).not.toBeInTheDocument()
	expect(mockList).not.toHaveBeenCalled()
	expect(mockSend).not.toHaveBeenCalled()
	expect(mockCreate).not.toHaveBeenCalled()
	expect(mockEnd).not.toHaveBeenCalled()
	fireEvent.click(screen.getByRole('button', { name: 'Back to chats' }))
	expect(onClose).toHaveBeenCalledTimes(1)
	expect(pendingCountOf(OWN)).toBe(0)
})
