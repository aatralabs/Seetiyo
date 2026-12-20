// This computer's address on the home network, for install links: a page opened at localhost
// would otherwise make links that only this computer can open. Used by the Node server
// (server.js); a server with PUBLIC_URL never asks.
import { createSocket } from 'node:dgram'
import { existsSync } from 'node:fs'
import { networkInterfaces, release } from 'node:os'

// Addresses a home router gives out
const isHomeAddress = (address) => /^(192\.168|10\.\d+|172\.(1[6-9]|2\d|3[01]))\.\d+\.\d+$/.test(address)

// Adapters of virtual machines, containers and VPNs: other devices at home cannot reach them
const VIRTUAL = /vethernet|virtual|vmware|vmnet|vbox|docker|^br-|^veth|virbr|wsl|tailscale|zerotier|wireguard|vpn|^(tun|tap|utun|wg|ppp)\d*/i

// The address to give other devices, or null. outbound: the address this computer uses to
// reach the internet (or null); interfaces: os.networkInterfaces().
export function pickNetworkAddress({ outbound = null, interfaces }) {
  const found = []
  for (const [name, addresses] of Object.entries(interfaces)) {
    if (VIRTUAL.test(name)) continue
    for (const { family, internal, address } of addresses ?? []) {
      if (family === 'IPv4' && !internal && isHomeAddress(address)) found.push(address)
    }
  }
  if (outbound && found.includes(outbound)) return outbound
  return found.find((address) => address.startsWith('192.168.')) ?? found[0] ?? null
}

// The address this computer would use for the internet. Connecting a UDP socket only picks
// the route: nothing is sent. 192.0.2.1 is an address kept for documentation.
function outboundAddress() {
  return new Promise((resolve) => {
    const socket = createSocket('udp4')
    const done = (address) => {
      try { socket.close() } catch { /* closed already */ }
      resolve(address)
    }
    socket.once('error', () => done(null))
    socket.connect(53, '192.0.2.1', () => done(socket.address().address))
  })
}

// Inside a container, or Linux under Windows (WSL), the address seen is not the computer's own
const insideAnother = () => existsSync('/.dockerenv') || existsSync('/run/.containerenv') || /microsoft/i.test(release())

// Asked each time, as the router may give the computer another address
export async function homeNetworkAddress() {
  if (insideAnother()) return null
  return pickNetworkAddress({ outbound: await outboundAddress(), interfaces: networkInterfaces() })
}
