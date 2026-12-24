# agent.md — using Ridventure from the terminal (`ridv`)

How a person or an AI agent adds, lists and splits expenses from a terminal with `ridv`, the zero-dependency
CLI in `bin/ridv.mjs`. The website doesn't advertise it; this file is the one place it's documented.
(Working on the code itself? See AGENTS.md.)

## Setup (once per computer)

```sh
npm link        # from this repo: puts `ridv` on your PATH (Node >= 24.2)
ridv login      # opens travel.ridventure.com/cli-login; sign in, click "Create a login code", paste it here
ridv whoami
```

`ridv` acts as the signed-in user under the same Firestore rules as the website. The session lives in
`~/.config/ridv/credentials.json` (owner-only). `ridv logout` removes it.

## Adding expenses for the user (ridv)

When the user says something like "add ₹450 lunch at Truffles yesterday on UPI", run:

```sh
ridv add 450 Lunch -m Truffles -d yesterday -p upi -c food
```

- `ridv add <amount> <title...> [-c category] [-m merchant] [-d date] [-p payment] [-n notes] [--json]`
  - amount: number, `₹` and commas allowed. date: `today` (default) | `yesterday` | `YYYY-MM-DD` | `DD-MM-YYYY`.
  - payment: Card (default) | Cash | UPI | Bank transfer | Other. category: name or unique prefix (default Other).
- `ridv categories` — run this first if the category is unclear; pick the closest, don't invent one.
- `ridv list [-l N] [--json]` — recent expenses + this month's total. `ridv delete <id>` — undo (20-char id from add/list).
- `ridv whoami` / `ridv login` / `ridv logout`. If a command says "Not logged in" or "session expired", tell the
  user to run `ridv login` themselves — it opens the signed-in web page, which shows a one-time code they paste into
  the terminal. Never try to complete it, and never ask for or handle that code.
- Relative dates ("last Tuesday") aren't parsed: convert to `YYYY-MM-DD` yourself using today's date.
- Don't guess the amount. If it's missing or ambiguous, ask. Echo back the `Added …` line so the user can check.
- Use `--json` when you need to chain commands (e.g. keep the id for a possible undo).

## Splitting group costs (ridv split)

"Split 1200 dinner with Bhavika and Ankit in Goa, I paid" →
`ridv split add 1200 Dinner -g goa -w "me,Bhavika,Ankit"` (paid-by defaults to the user; `--paid-by Ankit` otherwise).

- `ridv split groups` · `ridv split new <name> -w "A,B" [--currency INR]` · `ridv split balances -g <group>` ·
  `ridv split settle -g <group> --from A --to B [amount]` (amount defaults to the suggested settle-up).
- CLI splits are equal only; exact/percent splits are on the web (`/split`). `-w` lists everyone in the split
  (default: all members); "me" means the user. Groups/members match by name or unique prefix.
- v1 groups are owned by their creator; other members are name-only (no account). If the group has
  "add my share to Expenses" on (INR groups only), the user's share is also logged as a personal expense.
- Maths lives in `src/split.ts` (minor-unit rounding, balances, minimum-payments settle-up), shared by web + CLI.
  `ridv split balances` suggests the fewest payments that settle everyone.

## What `ridv` can't do

Trips are web only: they're end-to-end encrypted with a code kept in the browser, so the CLI can't read them.
