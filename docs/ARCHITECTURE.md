# How the parts fit together

Plain JavaScript ES modules, no framework and no build step. Runs on Cloudflare
Workers + SQLite Durable Objects, free plan. Static files are served from `public/`.

```
public/index.html            app shell
public/js/app.js             router, header, session
public/js/api.js             REST and WebSocket client
public/js/views/*.js         home, game, analysis, history, account
public/js/board.js           board component (input, animation, premoves)
public/js/settings.js        settings store   public/js/settings-panel.js  its UI
public/js/sound.js           synthesized sounds
public/js/shared/chess.js    rules engine, used by browser AND server
public/pieces/<set>/{w,b}{K,Q,R,B,N,P}.svg   (classic uses its original PNG names)
src/worker.js                routing and identity
src/lobby.js                 LobbyDO, one instance: open public lobbies, auto join
src/game.js                  GameDO, one per game: seats, moves, clocks, result
src/accounts.js              AccountsDO, one instance: users, sessions, settings, games
```

## Rules engine: `public/js/shared/chess.js`

No DOM, no imports outside `shared/`. Squares are `"e4"`, colors `"w"`/`"b"`, types `p n b r q k`.

```js
START_FEN
class Chess {
  constructor(fen = START_FEN)      // throws Error with a readable message if invalid
  turn                              // getter
  halfmoveClock                     // getter
  fen()
  get(square)                       // {type,color} | null
  kingSquare(color)
  moves({square} = {})              // legal Move[]; promotions give 4 entries
  move({from,to,promotion} | san)   // Move, or null if illegal. Missing promotion = null
  undo()                            // Move | null
  history()                         // Move[]
  inCheck()  isCheckmate()  isStalemate()  isDeadPosition()
  repetitionCount()                 // of the current position, FIDE 9.2.3 (en passant and castling rights)
  status()                          // {over:false} | {over:true,result:'1-0'|'0-1'|'1/2-1/2',reason}
                                    // automatic endings only: checkmate, stalemate, dead-position,
                                    // fivefold, seventy-five
  claimableDraw(move?)              // null | 'threefold' | 'fifty'. With {from,to,promotion}: whether
                                    // that intended move would allow the claim (FIDE 9.2.1 / 9.3.1)
  canPossiblyMate(color)            // FIDE 6.9: could color mate by ANY series of legal moves
  pgn(headers = {})                 // seven tag roster, result, SetUp/FEN if custom start, wrapped
  static fromPgn(text)              // {game, headers, result}; throws readable Error.
                                    // Accepts comments, variations (skipped), NAGs, clocks
}
Move = {from,to,color,piece,captured?,promotion?,san,uci,flags:{castle?:'k'|'q',enPassant?,double?},fenAfter}
```

## Identity

- Every visitor gets an HttpOnly `gid` cookie (random secret). Guest player id = `g_` + a hash of it.
- Signed-up users also have an HttpOnly `sid` session cookie. Player id = `u_` + user id.
- The worker resolves identity and passes it to Durable Objects in `X-Player-*` headers,
  always overwriting anything the client sent. Mutating REST calls and WebSocket upgrades check `Origin`.

## REST (JSON; errors are `{error:{code,message}}` with a 4xx status)

```
GET  /api/me                   -> {id,name,kind:'guest'|'user'}   sets gid when missing
PUT  /api/me {name}            guests only, 1-20 chars
POST /api/auth/signup|login {username,password} -> me      POST /api/auth/logout -> me (guest)
GET|PUT /api/settings          users only; JSON object up to 8 KB
GET  /api/games?before=<ms>    users only -> {games:[Summary],stats:{win,loss,draw},next}
GET  /api/lobbies              -> {lobbies:[Lobby]}
WS   /api/lobbies/ws           sends {t:'lobbies',lobbies} on connect and on each change
POST /api/lobbies {base,inc,color:'w'|'b'|'random',visibility:'public'|'private'} -> {gameId}
POST /api/lobbies/auto {base?,inc?} -> {gameId,created}   omitted time = any; default when creating 10+0
POST /api/games/:id/join       -> {gameId}   409 'taken' | 410 'gone'
POST /api/games/:id/cancel     host only, while waiting
GET  /api/games/:id            -> State
WS   /api/games/:id/ws
Lobby   = {gameId,host:{name,kind},base,inc,color,createdAt}
Summary = {id,white,black,color,result,outcome:'win'|'loss'|'draw',reason,base,inc,endedAt,pgn}
```
`base` is seconds (15..10800), `inc` is seconds (0..180).
Auto join takes the oldest matching open lobby that is not yours, else reuses your own
waiting public one, else creates one. It must be race-safe: a seat is only ever given once, by GameDO.
A public game whose host has no open game socket for 30 s leaves the lobby until the host is back.
Its invite link keeps working. Every waiting game expires after 24 h.

## Game socket

Client: `{t:'move',from,to,promotion?,ply,claimDraw?}` (`ply` = moves already played; stale = error),
`{t:'resign'} {t:'abort'} {t:'offerDraw'} {t:'acceptDraw'} {t:'declineDraw'} {t:'claimDraw'} {t:'rematch'}`,
and the literal text `ping`, answered `pong` (hibernation auto-response).

Server: `{t:'error',code,message}` to the sender, and a full State on connect and on every change:

```
State = {t:'state', id, status:'waiting'|'active'|'over'|'cancelled', visibility, base, inc,
  host:{id,name}, hostColor, players:{w:Player|null,b:Player|null}, you:'w'|'b'|null,
  moves:[{from,to,promotion?,san,clock}],   // clock = mover's ms left after the move
  fen, turn, clocks:{w,b}, running, serverNow, firstMoveDeadline,
  drawOffer:null|'w'|'b', claimable:null|'threefold'|'fifty',
  result, reason, rematch:{w:bool,b:bool}, rematchId, createdAt, startedAt, endedAt}
Player = {id,name,kind,connected}
```

Rules the server enforces:
- The server's clock is the only clock, in ms. It starts for Black after White's first move. Increment
  is added after each move from Black's first and White's second onward.
- White has 30 s for the first move, else the game is aborted. Either player may abort until both have moved.
  Aborted: `result:'*'`, `reason:'aborted'`, not saved.
- Flag fall uses a Durable Object alarm and is also checked on every message. The opponent wins
  (`timeout`) unless `canPossiblyMate(opponent)` is false: then a draw (`timeout-no-mate`).
- Draw offers stand until declined or the opponent moves (9.1). `agreement` needs both to have moved.
  At most one offer per player per own move. Claims are verified at once; a wrong claim is an error.
- Other reasons: `resignation`, `threefold`, `fifty`, plus those from `status()`.
- A rematch swaps colors, and starts when both asked. Everyone with the link who isn't seated spectates.
- State survives hibernation and restart: everything is in SQLite storage.
- Finished games are saved to AccountsDO for signed-up players, retried until they succeed, idempotent.

## Browser module contracts

```js
// board.js  (legality comes from shared/chess.js)
new Board(el, {onMove({from,to,promotion}), onIllegal?})
board.setPosition(fen, {lastMove?:{from,to}, animate=true, sound=false})
board.setOrientation('w'|'b')
board.setPlayable('w'|'b'|'both'|null)  // whose pieces the user may move; null = view only
board.clearPremoves()  board.cancelPending()  board.destroy()
// The board owns click and drag, touch, keyboard, legal-move dots, the promotion picker, auto-queen,
// move confirmation, right-click arrows and highlights, and a premove queue. When setPosition makes
// it the user's turn, it plays the next premove through onMove if legal, else clears the queue.
// onMove is a request: the board shows it optimistically; the next setPosition is the truth.

// settings.js
DEFAULTS, getSettings(), updateSettings(patch), replaceSettings(all), resetSettings(),
subscribe(fn) -> unsubscribe     // localStorage backed, unknown/invalid values fall back to defaults
// settings-panel.js
renderSettingsPanel(container) -> cleanup     // includes a live preview board
// sound.js
playSound('move'|'capture'|'castle'|'check'|'promote'|'gameStart'|'gameEnd'|'lowTime'|'illegal'|'notify')
```

CSS custom properties shared by all styles live in `public/css/app.css` (`:root`): `--bg --panel --panel-2
--text --muted --accent --accent-text --danger --radius --font`. `public/css/board.css` styles everything
that begins with `.cb-` (board) and `.sp-` (settings panel).
