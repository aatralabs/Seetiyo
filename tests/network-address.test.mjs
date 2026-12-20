// The address install links carry when the setup page is opened at localhost
import { afterEach, describe, expect, it } from 'vitest'
import app from '../src/api/index.js'
import { setRuntime } from '../src/runtime.js'
import { pickNetworkAddress } from '../src/network-address.js'

const v4 = (address, internal = false) => ({ family: 'IPv4', internal, address })

describe('pickNetworkAddress', () => {
  it('takes the address this computer reaches the internet with', () => {
    const interfaces = { Ethernet: [v4('192.168.1.7')], 'Wi-Fi': [{ family: 'IPv6', internal: false, address: 'fe80::1' }, v4('192.168.1.20')], lo: [v4('127.0.0.1', true)] }
    expect(pickNetworkAddress({ outbound: '192.168.1.20', interfaces })).toBe('192.168.1.20')
  })

  it('passes over virtual machines, containers and VPNs', () => {
    const interfaces = { 'vEthernet (WSL)': [v4('172.20.0.1')], docker0: [v4('172.17.0.1')], tun0: [v4('10.8.0.2')], 'Wi-Fi': [v4('10.0.0.5')] }
    // a VPN takes the traffic: the home network's address all the same
    expect(pickNetworkAddress({ outbound: '10.8.0.2', interfaces })).toBe('10.0.0.5')
  })

  it('has none to give without a home network', () => {
    expect(pickNetworkAddress({ outbound: '203.0.113.9', interfaces: { eth0: [v4('203.0.113.9')] } })).toBeNull()
    expect(pickNetworkAddress({ interfaces: {} })).toBeNull()
  })
})

describe('Install links made at localhost', () => {
  const savedPublicUrl = process.env.PUBLIC_URL
  afterEach(() => {
    setRuntime({ networkAddress: async () => null })
    if (savedPublicUrl === undefined) delete process.env.PUBLIC_URL
    else process.env.PUBLIC_URL = savedPublicUrl
  })
  const make = async (origin) => {
    const res = await app.request(`${origin}/api/config`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ settings: { rows: ['ta_latest'] }, keep: 'link' }) })
    expect(res.status).toBe(200)
    return new URL((await res.json()).manifest_url)
  }

  it('carry the network address, and the port', async () => {
    delete process.env.PUBLIC_URL
    setRuntime({ networkAddress: async () => '192.168.1.20' })
    expect((await make('http://localhost:3000')).origin).toBe('http://192.168.1.20:3000')
    expect((await make('http://127.0.0.1:3000')).origin).toBe('http://192.168.1.20:3000')
    // any other address is the one people reach the server at
    expect((await make('http://192.168.1.99:3000')).origin).toBe('http://192.168.1.99:3000')
    expect((await make('https://seetiyo.example')).origin).toBe('https://seetiyo.example')
  })

  it('carry localhost when no network address is known, and PUBLIC_URL when it is set', async () => {
    delete process.env.PUBLIC_URL
    expect((await make('http://localhost:3000')).origin).toBe('http://localhost:3000')
    process.env.PUBLIC_URL = 'https://seetiyo.example'
    setRuntime({ networkAddress: async () => '192.168.1.20' })
    expect((await make('http://localhost:3000')).origin).toBe('https://seetiyo.example')
  })
})
