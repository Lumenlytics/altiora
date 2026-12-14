// What the owner's answer to a mail does. A mail that carries an action (approve
// a spec, more time for a build, start the guided test, stop a fix build, make
// an answer standing, post a drafted GitHub issue or PR) is written by Altiora's
// own commands with a fixed set of options, and each option has a code here.
// The app sends the option's number, never words for the server to guess from:
// "Approve and build" and "Approve, build later" are different actions, and
// "I approve of none of this" is not an approval.
//
// Typed words on an action mail are a comment: they reach the lead, and the
// mail stays open with its buttons. Typed words on a plain mail are the answer.

// The field that marks a mail's action, and what each of its options does.
const ACTIONS = {
  spec: {
    'Approve and build': 'approve-build',
    'Approve, build later': 'approve-later',
    'Change something': 'change',
  },
  'job-limit': {
    'Give it 45 more minutes': 'more-time:45',
    'Leave it': 'leave',
  },
  build: {
    'Start the guided test': 'start-test',
    Later: 'later',
  },
  test: {
    'Nothing needed': 'none',
    'Stop the fix build': 'stop-fix',
  },
  // A GitHub issue or PR a lead drafted (lib/publish.js). Edits happen in the
  // app before the press, so there is no "Edit" option to record.
  // The app's hourly look at the library found a change made outside it.
  library: {
    'Undo it': 'library-undo',
    'Keep it': 'library-keep',
  },
  publish: {
    'Approve and send': 'publish',
    'Send back': 'send-back',
    "Don't send": 'drop',
  },
};

// Only the Altiora commands that own these fields may put them on a mail. A
// lead's hand-written mail (`altiora board add mail`) can't.
export const ACTION_FIELDS = Object.keys(ACTIONS);

// A lead asking "make this standing?" puts the answer it means on the mail.
// Any option starting "Make it standing" saves it; the others answer just this once.
const STANDING = 'standing-answer';

export function actionKind(entry) {
  return ACTION_FIELDS.find(f => entry.fields[f] !== undefined) ?? (entry.fields[STANDING] !== undefined ? STANDING : null);
}

// The options as the app shows them: the mail's own list, or its proposed answer.
export function optionsOf(entry) {
  const list = [].concat(entry.fields.option ?? []);
  return list.length ? list : [entry.fields.proposed].filter(Boolean);
}

// Option number -> { text, action }. Throws when the number is not one of the
// mail's options, or the mail's option has no code (a hand-edited mail).
export function choose(entry, index) {
  const options = optionsOf(entry);
  const n = Number(index);
  if (!Number.isInteger(n) || n < 0 || n >= options.length) throw new Error(`option ${index} isn't one of this mail's ${options.length} options`);
  const text = options[n];
  const kind = actionKind(entry);
  if (!kind) return { text, action: 'answer' };
  if (kind === STANDING) return { text, action: /^make it standing/i.test(text) ? 'make-standing' : 'answer' };
  const action = ACTIONS[kind][text];
  if (!action) throw new Error(`"${text}" has no action on a ${kind} mail; it wasn't written by Altiora`);
  return { text, action };
}

export const isApproval = action => action === 'approve-build' || action === 'approve-later';

export function minutesFrom(action) {
  const m = String(action).match(/^more-time:(\d+)$/);
  return m ? Number(m[1]) : null;
}
