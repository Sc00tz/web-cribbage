# Cribbage

Two-player cribbage for your phones. You can leave a game at any point and pick it up later: the server keeps every game, so close the app mid-hand, come back hours later, and it's right where you left it.

## Run it

Every push to `main` is tested and built into a multi-arch image (amd64 and arm64) at `ghcr.io/sc00tz/web-cribbage`. Grab [docker-compose.yml](docker-compose.yml) on its own and run:

```sh
mkdir -p data && sudo chown -R 1000:1000 data   # the container runs as uid 1000
docker compose up -d
```

Open `http://<server-ip>:8121` on each phone. To update later, run `docker compose pull && docker compose up -d`. Tags: `latest` (main), `sha-abc1234` (each commit), and `1.2.3` / `1.2` when you push a `v1.2.3` git tag.

Saved games live in `./data/games/*.json`. They survive restarts and updates. To back up, copy that folder.

Settings (environment variables):

| Variable | Default | Purpose |
| --- | --- | --- |
| `CRIBBAGE_PORT` | `8121` | Host port (compose only) |
| `TRUST_PROXY` | off | Set to `true` behind a reverse proxy so rate limits see real client IPs |
| `MAX_GAMES` | `2000` | Cap on stored games |

To build from source instead, run `docker compose -f docker-compose.dev.yml up -d --build`.

## Security

* Each player gets a random secret token, kept on their phone. Every move requires it, and each phone only ever receives its own cards.
* There are rate limits on everything, with a much tighter one on looking up game codes without a token, so codes can't practically be guessed. Game creation is capped.
* Strict browser security headers (CSP, no framing, no referrer) and escaped output everywhere.
* The container runs as a non-root user with a read-only filesystem, all Linux capabilities dropped and no npm. The app has zero dependencies.
* The GitHub Actions are pinned to exact commits, and Dependabot keeps them and the base image current.

Anyone with a game's link can join it until the second seat is taken. After that, only the two players' phones can see or play it. Treat the link like an invite.

## Playing

1. Enter your name and tap **Start a new game**. Tap **Share link** and send it to your opponent.
2. They open the link, enter their name, and the cut for deal happens on its own.
3. **Discard:** tap two cards, then **Send to crib**.
4. **Pegging:** tap a card to lift it, then tap it again to play. Cards that would go over 31 are dimmed. Go, 15s, 31s, pairs, runs and last card are all scored for you.
5. **The show:** both hands and the crib are counted and itemized on a sheet. The next hand is dealt right away, so whoever is faster never has to wait.
6. At 121, **Play again** starts a rematch in the same game link (the loser deals first). Match wins are tracked.

The green dot next to your opponent's name shows whether they have the game open right now.

In the game header:

* **😊** sends your opponent a reaction. It pops up on their screen right away, and it's saved in **Plays** if they were away.
* **?** opens the scoring guide: every way to score, combinations worth knowing (double runs and so on), and example hands counted step by step.
* **☰** opens the menu:
  * **Hands:** every finished hand. Each shows the starter, the pegging play by play (each card, the count after it, and anything it scored), and both hands and the crib counted item by item.
  * **Plays:** the recent event log, with times.
  * **Scoring:** the same guide as **?**.
  * **Card backs:** pick a design. Each phone chooses its own.

The scoring guide and card backs are also on the home screen.

## Install as an app

* **iPhone:** in Safari, Share → *Add to Home Screen*.
* **Android:** in Chrome, ⋮ → *Install app* / *Add to Home screen*.

Full PWA features (offline app shell, Android install prompt) need HTTPS. Over plain `http://` on your LAN everything works. The app just isn't cached offline. To get HTTPS, put it behind any reverse proxy you already use (Caddy, Nginx Proxy Manager, Cloudflare Tunnel, Tailscale Serve). It needs no special configuration, just make sure the proxy doesn't buffer `text/event-stream` responses (live updates).

## Development

```sh
npm start         # runs on :8080, data in ./data
npm test          # scoring tests + 300 random full games
npm run icons     # regenerate PNG icons
npm run backs     # regenerate the card-back SVGs (public/backs/)
```

The board is `Images/cribbage.png`, served as the smaller `public/img/board.webp`. If you change the board art, re-export it with `cwebp -q 84 -resize 1640 0 Images/cribbage.png -o public/img/board.webp`. Peg positions are hole coordinates in the original 2870×917 image (see `holePos` in `public/app.js`), so a new layout needs those updated.

There are no dependencies. `public/scoring.js` has the scoring rules (shared by server and browser), `server/cribbage.js` the deck, `server/game.js` the game state machine, `server/index.js` the HTTP API plus Server-Sent Events, and `public/` the client.
