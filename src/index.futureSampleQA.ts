// Refusal must execute before the host guard or any module that can capture WebSocket.
import './utils/webSocketGuard'
// The QA entry never imports App/providers. This host guard only wraps request entry points.
import './utils/retiredHostGuardBoot'
import { mountFutureSampleGate } from './qa/futureSampleGate'

mountFutureSampleGate()
