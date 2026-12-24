// Games live in memory and are written to disk (one JSON file each) after every change.
import fs from 'node:fs';
import path from 'node:path';

const ABANDONED_MS = 30 * 24 * 3600 * 1000; // unjoined games are dropped after 30 days

export class Store {
  constructor(dir) {
    this.dir = path.join(dir, 'games');
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      const probe = path.join(this.dir, '.write-test');
      fs.writeFileSync(probe, 'ok');
      fs.unlinkSync(probe);
    } catch (e) {
      // Most often a bind-mounted ./data folder owned by root on a Linux host.
      console.error(`Cannot write saved games to ${this.dir} (${e.code}).`);
      console.error('The container runs as user 1000. On the host, run: sudo chown -R 1000:1000 ./data');
      process.exit(1);
    }
    this.games = new Map();
    for (const f of fs.readdirSync(this.dir)) {
      if (!f.endsWith('.json')) continue;
      const file = path.join(this.dir, f);
      try {
        const g = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (g.phase === 'waiting' && Date.now() - g.updated > ABANDONED_MS) fs.unlinkSync(file);
        else if (g.cpu && Date.now() - g.updated > 4 * ABANDONED_MS) fs.unlinkSync(file); // computer games idle for months
        else this.games.set(g.id, g);
      } catch (e) {
        console.error(`Skipping unreadable game file ${f}:`, e.message);
      }
    }
    console.log(`Loaded ${this.games.size} game(s) from ${this.dir}`);
  }

  get(id) {
    return this.games.get(id);
  }

  has(id) {
    return this.games.has(id);
  }

  delete(id) {
    this.games.delete(id);
    try { fs.unlinkSync(path.join(this.dir, `${id}.json`)); } catch {}
  }

  save(g) {
    g.updated = Date.now();
    this.games.set(g.id, g);
    const file = path.join(this.dir, `${g.id}.json`);
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(g));
    fs.renameSync(tmp, file); // atomic: a crash never leaves a half-written game
  }
}
