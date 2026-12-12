const fs = require('node:fs');
const path = require('node:path');
const root = 'D:/reactjs/medvoice';
const file = path.join(root, 'src/session/RoomSession.ts');
let source = fs.readFileSync(file, 'utf8');
function replace(from, to) {
  if (!source.includes(from)) throw new Error('Could not find expected RoomSession code: ' + from.slice(0, 90));
  source = source.replace(from, to);
}

replace("import { uploadRoomRecording } from '../api/recordings.api'", "import { uploadRoomRecording } from '../api/recordings.api'\nimport { getRtcIceServers } from '../api/rtc.api'");
replace(`function iceServers(): RTCIceServer[] {
  const configured = import.meta.env.VITE_ICE_SERVERS
  if (configured) {
    try {
      const parsed: unknown = JSON.parse(configured)
      if (Array.isArray(parsed)) return parsed as RTCIceServer[]
    } catch { /* fall back to public STUN */ }
  }
  return [{ urls: 'stun:stun.l.google.com:19302' }]
}`, `function fallbackIceServers(): RTCIceServer[] {
  const configured = import.meta.env.VITE_ICE_SERVERS
  if (configured) {
    try {
      const parsed: unknown = JSON.parse(configured)
      if (Array.isArray(parsed)) return parsed as RTCIceServer[]
    } catch { /* use public STUN if the local fallback is invalid */ }
  }
  return [{ urls: 'stun:stun.cloudflare.com:3478' }, { urls: 'stun:stun.l.google.com:19302' }]
}

function hasTurnServer(servers: RTCIceServer[]) {
  return servers.some(server => {
    const urls = Array.isArray(server.urls) ? server.urls : [server.urls]
    return urls.some(url => /^turns?:/i.test(url))
  })
}`);
replace('  private peer?: RTCPeerConnection\n', '  private peer?: RTCPeerConnection\n  private iceServers = fallbackIceServers()\n  private iceServersTask?: Promise<void>\n  private relayFallbackAttempted = false\n');
replace('    this.active = true\n', '    this.active = true\n    this.iceServersTask = this.loadIceServers()\n');
replace("      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: false, autoGainControl: false } })", "      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: false, autoGainControl: false } })\n      await this.iceServersTask");
replace('  private ensurePeer() {\n', `  private async loadIceServers() {
    try {
      const servers = await getRtcIceServers()
      if (servers.length) this.iceServers = servers
    } catch {
      this.iceServers = fallbackIceServers()
      this.publish({ realtimeError: 'Could not load TURN settings. Trying the available direct connection.' })
    }
  }

  private ensurePeer() {
`);
replace('    const peer = new RTCPeerConnection({ iceServers: iceServers() })', '    const peer = new RTCPeerConnection({ iceServers: this.iceServers, iceTransportPolicy: \'all\' })');
replace(`    peer.oniceconnectionstatechange = () => this.publish({ connection: peer.iceConnectionState })`, `    peer.oniceconnectionstatechange = () => {
      const state = peer.iceConnectionState
      this.publish({ connection: state === 'completed' ? 'connected' : state, ...(state === 'connected' || state === 'completed' ? { realtimeError: '' } : {}) })
      if (state === 'failed') void this.retryThroughTurn(peer)
    }`);
replace('  private async tryCreateOffer() {\n', `  private async retryThroughTurn(peer: RTCPeerConnection) {
    if (this.relayFallbackAttempted || peer !== this.peer || !hasTurnServer(this.iceServers)) return
    this.relayFallbackAttempted = true
    this.publish({ realtimeError: 'Direct connection failed. Retrying through the TURN relay…' })
    try {
      peer.setConfiguration({ ...peer.getConfiguration(), iceTransportPolicy: 'relay' })
      peer.restartIce()
      if (this.room?.creatorId === this.currentUserId()) await this.tryCreateOffer(true)
      else this.socket?.emit('signal', { roomId: this.roomId, data: { iceRestartRequest: true } })
    } catch {
      this.publish({ realtimeError: 'TURN fallback could not be started. Check the TURN credentials and network access.' })
    }
  }

  private async tryCreateOffer(iceRestart = false) {
`);
replace('    if (!room || !userId || room.creatorId !== userId || this.offerSent || !this.snapshot.localStream) return', '    if (!room || !userId || room.creatorId !== userId || (this.offerSent && !iceRestart) || !this.snapshot.localStream) return');
replace('    const offer = await peer.createOffer()\n', '    const offer = await peer.createOffer(iceRestart ? { iceRestart: true } : undefined)\n');
replace('    const data = event.data\n    const peer = this.ensurePeer()\n', `    const data = event.data
    await this.iceServersTask
    if (data.iceRestartRequest === true) {
      if (this.room?.creatorId === this.currentUserId()) await this.tryCreateOffer(true)
      return
    }
    const peer = this.ensurePeer()
`);

fs.writeFileSync(file, source, 'utf8');
const rtcApi = path.join(root, 'src/api/rtc.api.ts');
fs.writeFileSync(rtcApi, `import { api } from './client'

export async function getRtcIceServers(): Promise<RTCIceServer[]> {
  const response = await api.get<{ iceServers: RTCIceServer[]; expiresInSeconds: number | null; provider: string }>('/rtc/ice-servers')
  return response.data.iceServers
}
`, 'utf8');
console.log('Connected RoomSession to API ICE configuration and TURN fallback.');
