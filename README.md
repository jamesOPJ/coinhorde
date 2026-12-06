# Coinhorde — every coin is a soldier

A real-time 2D battle game where any coin can join your army. When a battle starts,
both armies' coin prices are locked from CoinGecko, and the price decides how each
soldier fights:

- **Pricey coin → big, slow hits that knock enemies back.** With BTC at $43,000 a Bitcoin knight swings for 101 every 2.8 s.
- **Cheap coin → rapid light hits and faster feet.** With BONK at $0.0000017 a BONK knight jabs for 23 every 0.65 s.

The soldier *is* the coin: its CoinGecko logo is the body, the class adds a helmet and sword,
a bow, a wizard hat, stone armor or wings, and pricier coins are drawn bigger.
Every coin gives the same damage per second, so no price is simply better. Heavy hits
punch through armor and push enemies back; light hits waste nothing on small enemies and
their soldiers move faster. Picking which coin goes with which class is the game
(bot-vs-bot runs in `test/triangle.mjs`, about 50 games per pairing: no price band wins more than 67%, and
the winning band depends on the army: pricey coins win mixed armies (67%), mid-price coins win tank armies (63%),
cheap and mid-price coins win rush armies (55–61%)). Each card in an army must be
different; the same class with two different coins is allowed (a heavy and a rapid knight).

**Play: https://coinhorde.xyz** (phone or desktop; cups need Phantom set to Solana Devnet)

| Title (phone) | Daily boss (phone) | Boss raid (desktop) |
|---|---|---|
| <img src="docs/boss-title-phone.png" width="220"> | <img src="docs/boss-page-phone-en.png" width="220"> | <img src="docs/boss-raid-desktop.png" width="420"> |

The red dashed ring is where the boss will slam next; the side panels show each coin's locked price and damage.

**Why:** a long-tail coin's community has little to do together besides watching the chart. Coinhorde gives
any of CoinGecko's 21,000+ coins (nearly 7,000 of them Solana tokens) an army the day it lists, and gives the coin's team
a cheap way to reward holders: card games like Gib.meme sell packs and quest boards like Galxe pay for clicks;
here a coin's team only puts up a prize and a flat fee, holders play free, and there is no card art, mint or listing deal.

Built for **Long Tail: a Coingecko API Hackathon on Solana** (Consumer Apps track).
Everything in this repo was built from 1 Dec 2026.

## Play

1. Open the game and press **BATTLE** (you play against the computer with a ready-made army).
   Both armies and their locked prices are shown; press **READY** when you have looked, then a 3-second countdown starts.
2. Tap a card, then tap your half of the field. Energy refills every 2.5 s (twice as fast in the last minute).
3. Knock down the enemy castle, or have more castle HP when the 3 minutes run out.
4. Wipe out a whole enemy squad and you **capture** a one-use copy of their card.

**Daily boss:** every day the coin at the top of CoinGecko's Trending list becomes the raid boss
(stablecoins, wrapped copies and the last 7 days' bosses are skipped), its price locked for the whole day.
The same price rule shapes the boss: a pricey boss slams every ~9 s over a wide area, throws soldiers back and
shrugs off the lightest hits; a cheap boss slams small every ~4 s and floods the field with minions. It speeds up
at 2/3 and 1/3 HP. Your score is the damage you deal in 3 minutes (a kill adds the seconds left × 100); retreat
any time and the damage still counts. The day's board shows the players (wallet sign-in), the **coin armies**
(which coins dealt the most damage today, everyone's raids count) and yesterday's champion. Which army works best
changes with the boss: in bot runs (30 raids per army, `test/raidbot.mjs`) cheap armies deal 36–41% more than pricey
ones against a BONK boss, while against a BTC boss pricey armies deal 60% more unless the army has a golem (then
both do about the same). Armies with a golem deal the most against every boss.

**Something to chase:** the computer has three levels (Rookie, Veteran, Ace; the Ace thinks faster and refills
energy 1.25x) and follows you: two wins in a row bring the next level, two losses ease it back. In bot runs
a player-like bot beats the Rookie 90%, the Veteran 48% and the Ace 10% of the time.
Raids give medals (bronze at 30% of the boss's HP, silver at 60%, gold for the kill), tell you what share of today's
raids you beat and your personal best (kept on the device, so no wallet is needed), and every result screen names your
MVP card: which coin and class did the most damage. Three daily missions (the same for everyone, new each UTC day)
build a streak, and any result can be shared as a picture card to X, Telegram, LINE, Threads or the phone's share sheet.

**My Army** lets you pick a class and a coin for each of your 4 cards: popular coins,
a search over every coin CoinGecko lists, or the coins in your own Solana wallet.

**Duel a friend** creates a room link; both players can use any coin.

**Cups** (sponsored tournaments, on Solana devnet in this build):
1. A coin's team hosts a cup: the prize (in their own token) is locked in the `coinwar_cup` program and a flat service fee goes to the game's treasury.
2. To join you need at least $1 of that coin in your Solana wallet, and at least one card of that coin in your army.
   That card deploys once per $1 you hold (up to 30); your other cards are unlimited. Nothing is moved or spent, the wallet is only read.
3. Win vs a player = 3 points, vs the bot = 1 point (you play the bot if nobody else is queuing for 15 s).
4. When the cup ends the game server, as the cup's referee, writes the top 3 on chain; winners claim 50% / 30% / 20% straight from the program with their wallet.
5. The hackathon build uses test tokens that stand in for BONK, WIF and POPCAT, priced from the real coins on CoinGecko. The in-game faucet gives $25 of test tokens and a little devnet SOL, so anyone can try the whole loop for free.

The interface is in Traditional Chinese or English (follows the browser, switch on the title screen).

## How Coingecko API is used

| What | Endpoint | Where it shows |
|---|---|---|
| Daily boss: the top Trending coin, once a day | `/search/trending` + `/coins/markets` | Title screen, Daily Boss page, raid |
| Coin search (name, ticker or Solana mint) | `/search`, `/coins/list?include_platform=true` | My Army → Search |
| Price lock for both armies, one batched call per battle | `/coins/markets?ids=…` | Countdown screen, every card |
| Coin logos and symbols on every soldier and card | `/coins/markets` (`image`) | Battlefield, cards |
| Wallet coins priced in USD | `/coins/markets` + Solana mint → coin id map | My Army → My Wallet |
| Tokenized stocks and gold as soldiers (SPYx, XAUT) | `/coins/markets` | Popular list |

The key stays on the server (`server/prices.mjs`); the browser never sees it. Calls are
spaced, cached and held to a daily budget (300 calls a day on the free Demo plan, which allows 10,000 a month);
past the budget the server answers from cache instead of calling. Prices shown with
"Data by CoinGecko API" attribution (the hackathon's wording; tap it to open coingecko.com/en/api) on the title, army, cups, boss and battle screens and the desktop side panels.

## How Solana is used

- **Sign in with a Solana wallet** (Phantom): the player signs a one-line message; the server
  verifies the ed25519 signature (`/api/auth`). No transaction, no funds moved.
- **Your wallet decides your strength in cups**: the server reads the wallet's token balance of the cup coin,
  prices it with CoinGecko and turns every $1 into one deploy of that coin's card.
- **Cups run on a Solana program** (`onchain/programs/coinwar-cup`, program id `2T7BudvNDBhV2CiZCkaPCRB6ZDB15wytXWvheTuWJjZQ`):
  prize escrow, service fee to the treasury, referee-only settlement after the end time, winner-only claims, sponsor refunds
  if the referee never settles. The game builds the transactions and the player signs them in Phantom.
  Deployed on devnet and wired into the game (Cups screen: host, join, claim). The program supports SPL and
  Token-2022 prizes; 21 tests, each of 20 safety checks proven necessary by removing it (`onchain/README.md`).
- **Fair cup scoring** (server): a game under 60 s scores nobody, a win against the same wallet scores once per
  6 hours, wins against the bot score at most 10 a day, and a wallet can play one cup game at a time.

## Fair play

The server runs the battle; browsers only send "deploy card X at (x, y)". Each finished
battle is saved as a replay (locked prices + every input). **Verify replay** on the result
screen downloads it and re-runs the whole battle in your browser with the same simulation
code (`server/sim.mjs`), so anyone can re-check that the result follows from the recorded moves and locked prices.

## Run it yourself

Requires Node 18+.

```bash
git clone https://github.com/jamesOPJ/coinhorde.git && cd coinhorde
npm install
cp .env.example .env      # add your CoinGecko key (optional: keyless works for search + prices)
npm start                 # http://localhost:5053
npm test                  # simulation tests, then API tests against its own temporary server (keyless)
```

The headless browser checks in `test/*.cjs` need Puppeteer (`npm i -D puppeteer`), e.g. `node test/fullmatch.cjs http://localhost:5053`.

Battles, armies, search and rooms work locally without any key. Cups need the devnet program's referee and
faucet keys, which are not in the repo, so try cups on https://coinhorde.xyz (Phantom set to Devnet; the
in-game faucet gives test tokens and a little devnet SOL).

`.env` names:

| Name | Needed | What |
|---|---|---|
| `COINGECKO_API_KEY` | optional | Demo or Pro key. Without it the keyless public API is used (slower). |
| `COINGECKO_PLAN` | optional | `pro` or `demo`; detected automatically. |
| `SOLANA_RPC` | optional | Solana mainnet RPC URL for reading wallets (defaults to the public endpoint). |
| `CG_DAILY_CAP` | optional | CoinGecko calls per day before the server answers from cache (default 300 on Demo). |
| `PORT` | optional | Default 5053. |

## Code map

- `server/sim.mjs` — deterministic battle simulation, shared by server and browser
- `server/prices.mjs` — CoinGecko and Solana data layer (key stays here)
- `server/index.mjs` — HTTP API, wallet sign-in, WebSocket matches, replays
- `server/bot.mjs` — the computer opponent (sends the same inputs a player can)
- `public/js/` — the 2D game client (canvas, pixel art, sound)
- `test/` — simulation determinism and balance, server API, headless browser checks

## Roadmap

- Cups on mainnet with real coins (holdings read from mainnet; the program is cluster-agnostic).
- Official units: a coin's team can give its soldier a custom look (looks only, never stats).

## Credits

Code under the MIT License (`LICENSE`). Sound effects and map tiles by [Kenney](https://kenney.nl) (CC0). Display font Lilita One (SIL Open Font License). Market data by [CoinGecko](https://www.coingecko.com/en/api).
