// Writes stdin to a session's messaging pipe and exits 0 once it's all sent.
// Exit 1 if the pipe isn't there or the connection fails. Used by lib/inbox.js.

import { connect } from 'node:net';
import { readFileSync } from 'node:fs';

const lines = readFileSync(0, 'utf8');
const pipe = connect(process.argv[2], () => pipe.end(lines));
pipe.on('error', () => process.exit(1));
pipe.on('close', failed => process.exit(failed ? 1 : 0));
