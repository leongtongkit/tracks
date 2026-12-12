// The messages between the scan client (scan.ts) and the scan worker (scan-worker.ts).

export type ScanRequest =
  | { id: number; type: 'scan'; gray: Uint8Array; width: number; height: number }
  | { id: number; type: 'cancel' }

export type ScanResponse =
  | { id: number; type: 'progress'; stage: 'model' | 'read'; frac: number }
  | { id: number; type: 'done'; result: ScanResult }
  | { id: number; type: 'aborted' }
  | { id: number; type: 'error'; stage: 'load' | 'run'; message: string }

export type ScanResult =
  | { ok: true; text: string; notes: number; staves: number; messages: string[] }
  | { ok: false; kind: 'multi_staff' | 'unreadable' | 'no_music' }
