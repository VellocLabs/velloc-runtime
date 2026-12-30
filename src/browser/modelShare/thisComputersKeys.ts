/** Contract: this computer's keys (F-47, F-48), through the host in use at each call. */
import { hostDeviceKeys, hostKeySlots, type DeviceKeys, type KeySlots } from '../deviceKey/deviceKey'
import { readyShareHost } from './waitingInvite'

/** A half can be started before the host has said what it can do. */
const HOST_WAIT_MS = 10_000

const host = () => readyShareHost(HOST_WAIT_MS)
export const thisComputersKeys: DeviceKeys = hostDeviceKeys(host)
export const thisComputersKeySlots: KeySlots = hostKeySlots(host)
