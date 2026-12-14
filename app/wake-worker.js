// One wake, off the server's main thread. wake() waits on the claude command
// for a few seconds, and on the main thread that froze every page refresh.

import { parentPort, workerData } from 'node:worker_threads';
import { wake } from '../lib/sessions.js';

const { folder, who, message, patient, inbox } = workerData;
try {
  parentPort.postMessage(wake(folder, who, message, { patient, inbox }));
} catch (err) {
  parentPort.postMessage({ error: err.message });
}
