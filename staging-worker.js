import worker from './worker.js'
import { stagingWorker } from './staging-guard.js'

export default stagingWorker(worker)

export { LiveRoom, LiveGate } from './worker.js'
