# ChessProj

A chess site for two people. Send a friend a link, pick a game from the lobby, or get paired with
whoever is around. Nobody needs an account.

## Features

- **Three ways to play:** view the lobby, create a lobby with an invite link, or auto join.
- **Every rule of chess**, checked on the server: castling, en passant, promotion, checkmate,
  stalemate, dead positions, threefold and fivefold repetition, the fifty-move and seventy-five-move
  rules, draw offers, and draw claims (also with the move you are about to play).
- **Fair clocks:** bullet, blitz, rapid or your own time with increment. Time is kept on the server,
  and running out is a draw when the opponent could not possibly checkmate.
- **Reconnecting:** close the tab or lose the signal, come back, and carry on. Others can watch.
- **Copy the game** as PGN, FEN or a plain list of moves, and paste PGN or FEN into the analysis board.
- **Your own look and feel:** board colors, piece sets, page themes, sounds, premoves, move
  confirmation, zen mode and more.
- **Optional accounts** that keep finished games and settings. There is no email, so a forgotten
  password can't be reset. Guests' recent games stay in their browser.

## Run it

You need Node.js 22.19 or newer (check with `node -v`).

```
npm install
npm run dev
```

Open the address it prints, usually http://localhost:8787. To play both sides yourself, open the
invite link in a private window: that counts as a second player.

## Test

```
npm test
```

The browser tests in `test/app` also need Playwright with Chromium (`npm install -g playwright`, then
`playwright install chromium`). Without it they are skipped.

## Put it online

The site runs on Cloudflare's free plan.

```
npx wrangler login
npm run deploy
```

The first command opens your browser to sign in to Cloudflare. The second prints the site's public
address. Run it again to publish changes; players, games and accounts are kept.

## How it is built

Plain JavaScript, HTML and CSS with no build step, on Cloudflare Workers and Durable Objects.

```
public/                 everything the browser loads
  js/app.js             routes and header
  js/views/             start page, game, analysis, history, account
  js/ui/                small shared helpers
  js/board.js           the board
  js/settings.js        settings, and settings-panel.js for their screen
  js/shared/            the rules of chess, used by the browser and the server
  pieces/               piece sets
src/                    the server: routing, lobby, games, accounts
test/                   tests
docs/ARCHITECTURE.md    how the parts talk to each other
```
