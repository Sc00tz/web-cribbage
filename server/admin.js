// Account admin from the command line, for when someone forgets their password:
//   docker exec cribbage node server/admin.js list
//   docker exec cribbage node server/admin.js reset-password <username>
//   docker exec cribbage node server/admin.js invite
// It asks the running server (on localhost inside the container, with the key in data/admin.key)
// so nothing needs restarting.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const DATA = process.env.DATA_DIR || path.join(ROOT, 'data');
const PORT = Number(process.env.PORT) || 8080;
const [cmd, arg] = process.argv.slice(2);

if (!['list', 'reset-password', 'invite'].includes(cmd) || (cmd === 'reset-password' && !arg)) {
  console.log('Usage: node server/admin.js list | reset-password <username> | invite');
  process.exit(1);
}
const key = fs.readFileSync(path.join(DATA, 'admin.key'), 'utf8').trim();
const res = await fetch(`http://127.0.0.1:${PORT}/admin`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-admin-key': key },
  body: JSON.stringify({ cmd, username: arg }),
});
const out = await res.json();
if (!res.ok) { console.error(out.error); process.exit(1); }
if (cmd === 'list') for (const u of out.users) console.log(`${u.username.padEnd(24)} ${u.name.padEnd(20)} last seen ${new Date(u.seen).toLocaleString()}`);
if (cmd === 'reset-password') console.log(`New password for ${out.username}: ${out.password}\nThey're signed out everywhere; they can change it in Settings.`);
if (cmd === 'invite') console.log(`Invite link (good for 14 days): /i/${out.code}`);
