// The Publisher's Nexus Mods side (The owner's pick, 2026-12-10: "official API
// plus paste"). Nexus's official API (v3) only takes a new version of a file
// that already exists on a mod page, with its changelog. A news post or an edit
// to a page's text has no API, so for those the Publisher hands the approved
// text to the owner: on his clipboard, with the page open, for him to paste. A
// new mod page is made by hand on the site.
//
// Either way it runs only on his Approve and send (lib/publish.js checks the
// board for his press first), and only with the text and the zip he saw: the
// zip's sha256 is part of what he approved.
//
// The API calls follow Nexus's own upload action
// (github.com/Nexus-Mods/upload-action, src/index.ts, read 2026-12-10):
//   POST /uploads/multipart {filename, size_bytes} -> part URLs, part size, complete URL
//   PUT each part to its URL, POST the parts list (XML) to the complete URL
//   POST /uploads/{id}/finalise, GET /uploads/{id} until state "available"
//   POST /mod-files/{file id}/versions, then POST /mods/{mod id}/changelogs
// The key goes in an "apikey" header. ALTIORA_NEXUS points the API elsewhere
// (the tests run a stand-in) and ALTIORA_HANDOFF swaps in a stand-in for the
// clipboard and browser.

import { createHash } from 'node:crypto';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { join, basename, isAbsolute } from 'node:path';
import { spawnSync } from 'node:child_process';
import { home } from './projects.js';

export const NEXUS_KINDS = ['nexus-file', 'nexus-page', 'nexus-news'];
// Posted by the Publisher itself, or handed to the owner to paste.
export const PASTE_KINDS = ['nexus-page', 'nexus-news'];
const CATEGORIES = ['main', 'optional', 'miscellaneous', 'update', 'old_version', 'archived'];
// The API's own limit on a file version's description.
export const MAX_DESCRIPTION = 255;

// "https://www.nexusmods.com/enshrouded/mods/123?tab=files" -> "nexusmods.com/enshrouded/mods/123".
export function pageKey(text) {
  const m = String(text ?? '').trim().toLowerCase()
    .replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/[?#].*$/, '').replace(/\/+$/, '')
    .match(/^nexusmods\.com\/([a-z0-9_-]+)\/mods\/(\d+)$/);
  return m ? `nexusmods.com/${m[1]}/mods/${m[2]}` : null;
}

export const pageUrl = key => `https://www.${key}`;
export const modId = key => key.split('/').at(-1);

const sha256 = path => createHash('sha256').update(readFileSync(path)).digest('hex');

// The Nexus fields of a draft, checked. `fields` are the draft's header lines;
// zip paths are taken from the mod folder.
export function nexusFields(kind, fields, mod) {
  const page = pageKey(fields.page);
  if (!page) throw new Error(`the draft's page should look like nexusmods.com/<game>/mods/<number>, not "${fields.page ?? ''}"`);
  if (kind !== 'nexus-file') return { page };
  for (const key of ['file', 'zip', 'version']) if (!fields[key]) throw new Error(`a nexus-file draft needs "${key}:"${key === 'file' ? ' (the number of the file on the page that gets the new version)' : ''}`);
  if (!/^\d+$/.test(fields.file)) throw new Error(`"file:" is the Nexus file's number, not "${fields.file}"`);
  const path = isAbsolute(fields.zip) ? fields.zip : join(mod, fields.zip);
  if (!existsSync(path)) throw new Error(`no zip at ${path}`);
  const category = fields.category ?? 'main';
  if (!CATEGORIES.includes(category)) throw new Error(`"category:" must be one of: ${CATEGORIES.join(', ')}`);
  const description = fields.description ?? '';
  if (description.length > MAX_DESCRIPTION) throw new Error(`"description:" is ${description.length} characters; Nexus takes ${MAX_DESCRIPTION} at most`);
  return {
    page,
    file: fields.file,
    zip: path,
    zipHash: sha256(path),
    version: fields.version,
    category,
    archive: fields.archive !== 'no',
    description,
  };
}

// The key, from NEXUSMODS_API_KEY or <home>\.altiora\nexus.key. Sessions are
// refused shell commands that name either (hooks/board-guard.js).
export function apiKey() {
  const env = process.env.NEXUSMODS_API_KEY?.trim();
  if (env) return env;
  const file = join(home(), '.altiora', 'nexus.key');
  const key = existsSync(file) ? readFileSync(file, 'utf8').trim() : '';
  if (key) return key;
  throw new Error(`no Nexus API key: paste it into ${file} (from your Nexus account settings, API keys)`);
}

const apiBase = () => process.env.ALTIORA_NEXUS ?? 'https://api.nexusmods.com/v3';

async function api(key, path, init = {}) {
  const res = await fetch(`${apiBase()}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', apikey: key, 'User-Agent': 'Altiora-Publisher', ...init.headers },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Nexus ${init.method ?? 'GET'} ${path}: ${res.status} ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : {};
}

// One approved new file version, with its changelog. Resolves to the page's
// files tab. The zip is checked against the hash he approved before anything goes.
export async function uploadVersion(sealed, { pollMs = 2000, tries = 60 } = {}) {
  const n = sealed.nexus;
  if (!existsSync(n.zip) || sha256(n.zip) !== n.zipHash) throw new Error(`${n.zip} changed after the owner approved it, so nothing was uploaded`);
  const key = apiKey();
  const size = statSync(n.zip).size;
  const { data: up } = await api(key, '/uploads/multipart', { method: 'POST', body: JSON.stringify({ filename: basename(n.zip), size_bytes: String(size) }) });

  const parts = [];
  const fh = await open(n.zip, 'r');
  try {
    for (const [i, url] of up.part_presigned_urls.entries()) {
      const buffer = Buffer.alloc(up.part_size_bytes);
      const { bytesRead } = await fh.read(buffer, 0, up.part_size_bytes, i * up.part_size_bytes);
      const res = await fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: buffer.subarray(0, bytesRead) });
      if (!res.ok) throw new Error(`Nexus upload, part ${i + 1}: ${res.status}`);
      const etag = res.headers.get('etag');
      if (!etag) throw new Error(`Nexus upload, part ${i + 1}: no ETag came back`);
      parts.push(`  <Part>\n    <PartNumber>${i + 1}</PartNumber>\n    <ETag>${etag.replace(/"/g, '')}</ETag>\n  </Part>`);
    }
  } finally {
    await fh.close();
  }
  const done = await fetch(up.complete_presigned_url, { method: 'POST', headers: { 'Content-Type': 'application/xml' }, body: `<CompleteMultipartUpload>\n${parts.join('\n')}\n</CompleteMultipartUpload>` });
  if (!done.ok) throw new Error(`Nexus upload, completing it: ${done.status}`);

  await api(key, `/uploads/${up.id}/finalise`, { method: 'POST' });
  let ready = false;
  for (let t = 0; t < tries && !ready; t++) {
    const { data } = await api(key, `/uploads/${up.id}`);
    ready = data.state === 'available';
    if (!ready) await new Promise(r => setTimeout(r, Math.min(pollMs * 1.5 ** t, 30000)));
  }
  if (!ready) throw new Error('Nexus took the zip but never said it was ready; nothing was added to the page');

  await api(key, `/mod-files/${n.file}/versions`, {
    method: 'POST',
    body: JSON.stringify({
      upload_id: up.id, name: sealed.title, version: n.version, file_category: n.category,
      archive_existing_file: n.archive, ...(n.description ? { description: n.description } : {}),
    }),
  });
  // The text after the draft's fields is the changelog.
  await api(key, `/mods/${modId(n.page)}/changelogs`, { method: 'POST', body: JSON.stringify({ version: n.version, changelog: sealed.body }) });
  return `${pageUrl(n.page)}?tab=files`;
}

// A post Nexus has no API for: the approved text goes on his clipboard and the
// page opens in his browser. He pastes and saves; nothing else is done for him.
export function handOver(sealed) {
  const url = pageUrl(sealed.nexus.page);
  const text = sealed.kind === 'nexus-news' ? `${sealed.title}\n\n${sealed.body}` : sealed.body;
  if (process.env.ALTIORA_HANDOFF) {
    const r = spawnSync(process.execPath, [process.env.ALTIORA_HANDOFF, url], { input: text, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`couldn't hand it over: ${r.stderr.trim()}`);
    return url;
  }
  if (process.platform !== 'win32') throw new Error('handing a post over needs Windows (clipboard and browser)');
  const clip = spawnSync('powershell.exe', ['-NoProfile', '-Command', '[Console]::InputEncoding = [Text.Encoding]::UTF8; Set-Clipboard -Value ([Console]::In.ReadToEnd())'], { input: text, encoding: 'utf8', windowsHide: true, timeout: 20000 });
  if (clip.status !== 0) throw new Error(`couldn't put the text on the clipboard: ${(clip.stderr || '').trim().split('\n')[0]}`);
  const browser = spawnSync('rundll32.exe', ['url.dll,FileProtocolHandler', url], { windowsHide: true, timeout: 20000 });
  if (browser.status !== 0) throw new Error(`the text is on your clipboard, but the page didn't open: ${url}`);
  return url;
}
