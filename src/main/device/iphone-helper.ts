import { createRequire } from 'node:module'
import { type Native, Phone } from './iphone-phone'
import type { FromHelper, ToHelper } from './iphone-protocol'

// The process that reads a simulator's screen and touches it (iphone.ts), through
// @expo/serve-sim's native code: private parts of Xcode, kept out of Gui's main process. One
// for each time a phone boots: after a reboot its touches would go nowhere. serve-sim's own
// command and server are never run: the command opens Device Hub, the server a port.

const port = process.parentPort
const send = (message: FromHelper) => port.postMessage(message)

function load(): Native | null {
  try {
    const native = createRequire(import.meta.url)(process.argv[2] ?? '') as Native
    send({ is: 'loaded' })
    return native
  } catch (error) {
    send({
      is: 'failed',
      stage: 'load',
      detail: error instanceof Error ? error.message : String(error),
    })
    return null
  }
}

const native = load()
let phone: Phone | null = null
port.on('message', ({ data }: { data: ToHelper }) => {
  if (data.do === 'start' && native) {
    phone = new Phone(native, data.udid, send)
    void phone.start()
  } else if (data.do === 'input') phone?.input(data.input)
  else if (data.do === 'dropKeys') phone?.dropKeys()
  else if (data.do === 'settle') phone?.settle(data.id)
  else if (data.do === 'refresh') phone?.refresh()
  else if (data.do === 'screenshot') void phone?.screenshot(data.id)
  else if (data.do === 'describe') void phone?.describe(data.id)
})
