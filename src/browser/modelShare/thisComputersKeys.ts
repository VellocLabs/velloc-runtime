/** Contract: this computer's key as both halves of model sharing use it (F-47), through the host in use at each call. */
import { hostDeviceKeys, type DeviceKeys } from '../deviceKey/deviceKey'
import { readyShareHost } from './waitingInvite'

/** A half can be started before the host has said what it can do. */
const HOST_WAIT_MS = 10_000

export const thisComputersKeys: DeviceKeys = hostDeviceKeys(() => readyShareHost(HOST_WAIT_MS))
