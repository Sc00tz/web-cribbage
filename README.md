# Cribbage

Two-player cribbage for your phones. You can leave a game at any point and pick it up later: the server keeps every game, so close the app mid-hand, come back hours later, and it's right where you left it.

## Run it

Every push to `main` is tested and built into a multi-arch image (amd64 and arm64) at `ghcr.io/sc00tz/web-cribbage`. Grab [docker-compose.yml](docker-compose.yml) on its own and run:

```sh
mkdir -p data && sudo chown -R 1000:1000 data   # the container runs as uid 1000
docker compose up -d
```

Open `http://<server-ip>:8121` on each phone. To update later, run `docker compose pull && docker compose up -d`. Tags: `latest` (main), `sha-abc1234` (each commit), and `1.2.3` / `1.2` when you push a `v1.2.3` git tag.

Everything lives in `./data`: games (`games/*.json`), accounts and lifetime stats (`users.json`), sign-in sessions, and the notification key (`vapid.json`). It all survives restarts and updates. To back up, copy that folder.

Settings (environment variables):

| Variable | Default | Purpose |
| --- | --- | --- |
| `CRIBBAGE_PORT` | `8121` | Host port (compose only) |
| `TRUST_PROXY` | off | Set to `true` behind a reverse proxy, so rate limits see real client IPs and the sign-in cookie is marked Secure |
| `MAX_GAMES` | `2000` | Cap on stored games |
| `SIGNUP_OPEN` | off | Let anyone make an account. Normally the first account is free and everyone after needs an invite |
| `VAPID_SUBJECT` | the site's address | Contact for push services, e.g. `mailto:you@example.com` |

To build from source instead, run `docker compose -f docker-compose.dev.yml up -d --build`.

## Accounts

The first person to open the app makes the first account. After that, accounts are invite-only. Send someone a game invite link, or make an account invite in **Settings → Invite someone**. Games belong to your account, so you can play from any phone or computer. Clearing the browser doesn't lose anything.

* **Another device:** on a signed-in device, open **Settings → Sign in another device** for a 6-digit code (it lasts 10 minutes). On the new device, choose **Use a code**. This is also the easy way to sign in the iPhone Home Screen app, which doesn't share Safari's sign-in.
* **Forgotten password:** run `docker exec cribbage node server/admin.js reset-password <username>` for a temporary one. Also available: `list` (accounts) and `invite` (an account invite link).
* **Games from before accounts** are added to your account automatically the first time you sign in on the browser that was playing them.

## Notifications

With **Settings → Notifications** on, you get a notification when it's your move, when someone starts a game with you, and when a game ends. You don't get one for moves you can already see. Turn it on separately on each device. Notifications need HTTPS (a reverse proxy is fine). On iPhone and iPad they only work in the Home Screen app (iOS 16.4 and later), not in a Safari tab. Messages are encrypted for each device and go only to the browser makers' push services (Apple, Google, Mozilla, Microsoft).

## Security

* Passwords are hashed with scrypt. Sign-in uses an HttpOnly, SameSite cookie, and the server stores only a hash of it. Sign-in, sign-up and device codes are rate limited.
* The API only accepts JSON bodies, which other websites can't send with your cookie. Each player only ever receives their own cards.
* There are rate limits on everything, with a much tighter one on looking up game codes without a token, so codes can't practically be guessed. Game creation is capped.
* Strict browser security headers (CSP, no framing, no referrer) and escaped output everywhere.
* The container runs as a non-root user with a read-only filesystem, all Linux capabilities dropped and no npm. The app has zero dependencies.
* The GitHub Actions are pinned to exact commits, and Dependabot keeps them and the base image current.

An invite link lets whoever opens it first join that game (making an account if they need one). Once both seats are filled, only those two accounts can see or play it. **Play <name>** on the home screen skips the link entirely.

## Playing

1. On the home screen, tap **Play Sarah** (anyone else with an account here), or **Invite someone with a link** and send the link. **Play the computer** has Easy, Normal and Hard.
2. The cut for deal happens on its own.
3. **Discard:** tap two cards, then **Send to crib**.
4. **Pegging:** tap a card to lift it, then tap it again to play. Cards that would go over 31 are dimmed. Go, 15s, 31s, pairs, runs and last card are all scored for you.
5. **The show:** both hands and the crib are counted and itemized on a sheet. The next hand is dealt right away, so whoever is faster never has to wait.
6. At 121, **Play again** starts a rematch in the same game link (the loser deals first). Match wins are tracked.

The green dot next to your opponent's name shows whether they have the game open right now. Otherwise it shows when they were last around.

In the game header:

* **😊** sends your opponent a reaction. It pops up on their screen right away, and it's saved in **Plays** if they were away. The same menu sets your status (🚑 *Called away*, ⏳ *Busy*, 😴 *Done for the night*), which your opponent sees on the board and the game list. It clears when you next play. On the home screen, tap your name to set it.
* **?** opens the scoring guide: every way to score, combinations worth knowing (double runs and so on), and example hands counted step by step.
* **☰** opens the menu:
  * **Hands:** every finished hand. Each shows the starter, the pegging play by play (each card, the count after it, and anything it scored), and both hands and the crib counted item by item.
  * **Plays:** the recent event log, with times.
  * **Scoring:** the same guide as **?**.
  * **Settings:** your name, large cards, sounds, table colour, card backs, notifications, devices, invites and password. Look settings follow your account to every device.

From the home screen, the menu also has **Stats**: your record against each opponent, with skunks and double skunks counted on their own (a skunk is still one game), plus your average hand, crib and pegging, nineteens, 29s, and your best hand and crib.

The layout adapts to the screen: one column on phones, and the board beside the table on tablets in landscape, computers, and phones turned sideways.

## Install as an app

* **iPhone:** in Safari, Share → *Add to Home Screen*.
* **Android:** in Chrome, ⋮ → *Install app* / *Add to Home screen*.

Full PWA features (offline app shell, Android install prompt) need HTTPS. Over plain `http://` on your LAN everything works. The app just isn't cached offline. To get HTTPS, put it behind any reverse proxy you already use (Caddy, Nginx Proxy Manager, Cloudflare Tunnel, Tailscale Serve). It needs no special configuration, just make sure the proxy doesn't buffer `text/event-stream` responses (live updates).

## Development

```sh
npm start         # runs on :8080, data in ./data
npm test          # scoring, full games, computer players, accounts, stats, push encryption (RFC 8291 test vector)
npm run icons     # regenerate PNG icons
npm run backs     # regenerate the card-back SVGs (public/backs/)
```

The board is `Images/cribbage.png`, served as the smaller `public/img/board.webp`. If you change the board art, re-export it with `cwebp -q 84 -resize 1640 0 Images/cribbage.png -o public/img/board.webp`. Peg positions are hole coordinates in the original 2870×917 image (see `holePos` in `public/app.js`), so a new layout needs those updated.

There are no dependencies. Here's where things are:

* `public/scoring.js`: the scoring rules, shared by server and browser.
* `server/cribbage.js`: the deck.
* `server/game.js`: the game state machine.
* `server/users.js`: accounts and sessions.
* `server/stats.js`: lifetime stats.
* `server/bot.js`: the computer player.
* `server/push.js`: Web Push, using only Node's built-in crypto.
* `server/index.js`: the HTTP API plus Server-Sent Events.
* `public/`: the client.
