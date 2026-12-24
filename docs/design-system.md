# Gengar — design system

The lasting record of how this product looks and behaves on screen. A run that touches a screen follows it and extends it; only a redesign replaces it. Keep it under 200 lines. A value written here is a choice the project made.

## Direction

- **Who and when:** one person, the owner, mostly on a phone and one-handed, between other things. They ask, pocket the phone, and come back to see whether it is done and what it said.
- **Feel:** still, awake. Nothing moves or calls for attention unless work is really running, and then it is plain at a glance.
- **Signature: the lamp on the ledge.** The message box is a dark, square-cornered ledge fixed to the bottom of every chat, the one heavy thing on a pale or near-black page. There is one amber light, and it is only ever in one place: on Send when a message is ready, then along the ledge's top edge while the reply runs, then out.
- **What it refuses:** any other product's brand, a mascot or ghost, sparkle marks, greetings and suggested prompts, gradients and glows as decoration, boxes inside boxes.

**Platform:** browser, phone first, installable to the home screen. Light and dark follow the device's setting; the page has no switch of its own.

**Category it started from:** work tools used all day. Changed:

| Part | Change | Reason |
|---|---|---|
| Palette | petrol neutrals and an amber lamp, light and dark equal, in place of a dark-first console with a green accent | the page follows the phone, and amber reads as a light left on |
| Type | the device's own faces, in place of a technical pairing | no font is loaded from another site, text shows at once, and it follows the phone's rendering |
| Space | 16 px text, 44 px targets, one 600 px reading column, in place of tight density | the main act is reading and typing on a phone |

Kept from it: the 1.2 scale, a 4 px base, soft radius, no shadows, quick feedback only.

Style: none

## Brief

Not asked: the design was made with nobody present. Fixed by `docs/design.md`: laid out like the Claude mobile app, one column, message box within thumb reach, side drawer that stays open on desktop, installable. Everything else: designer's choice.

## Type

- **Text and headings:** `system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans", sans-serif`. One family on purpose (`stock-display-face`): the identity is the ledge and the lamp, and hierarchy comes from size and weight.
- **Code only:** `ui-monospace, "Roboto Mono", Menlo, Consolas, "DejaVu Sans Mono", monospace`. Never for dates, labels or numbers.
- **Weights:** 400 text, 500 controls and the open chat, 700 headings and Send/Stop.
- Sizes in `rem`, so the browser's text size applies. Scale 1.2 from 16 px:

| Token | Size / line (px) | Weight | Use |
|---|---|---|---|
| `title` | 28 / 34 | 700 | page titles of later screens, such as settings |
| `lead` | 23 / 30 | 700 | the empty chat's sentence |
| `heading` | 19 / 26 | 700 | first and second level headings in a reply; the product name in the drawer |
| `body` | 16 / 24 | 400 | messages, controls, status and errors; the chat title and deeper reply headings at 700 |
| `code` | 14 / 20 | 400 | code blocks, commands, what a step was given and gave; inline code is 0.9em |
| `small` | 13 / 18 | 400 | dates only |

Text fields are never under 16 px, because iOS zooms into smaller ones. Curly quotes and the `…` character in copy; no em dashes. Dates and times through `Intl.DateTimeFormat` with the browser's language, tabular figures.

## Colour roles

CSS custom properties, `--color-<role>`. Ratios are WCAG 2.x, light then dark.

| Role | Light | Dark | Contrast |
|---|---|---|---|
| `page` | `#f4f8f9` | `#0d1518` | background |
| `surface` | `#e7eff2` | `#141f23` | drawer, code blocks, command boxes, the waiting strip, later panels |
| `selected` | `#d4e3e7` | `#1f2e33` | open chat, hover, quiet button, a decision button that cannot be pressed, skeleton |
| `line` | `#c9d5d8` | `#2d3b3f` | dividers and table lines, never a control's only boundary |
| `text` | `#122125` | `#e1e8e9` | page 15.5 / 14.9; surface 14.2 / 13.5; selected 12.6 / 11.3; sent 12.6 / 10.9 |
| `text-muted` | `#4a5d63` | `#a0b0b3` | page 6.5 / 8.2; surface 5.9 / 7.5; selected 5.2 / 6.3 |
| `link` | `#105a6f` | `#86cfdc` | page 7.2 / 10.5; surface 6.6 / 9.6; selected 5.9 / 8.0; also text buttons, the focus ring, and the fill of Allow under words in `page` (7.2 / 10.5, hovered 8.2 / 11.1, pressed 8.9 / 11.5) |
| `danger` | `#aa2a2c` | `#f5968f` | page 6.4 / 8.5; surface 5.9 / 7.7 |
| `sent` | `#c9e6ec` | `#17323a` | background of the owner's messages |
| `ledge` | `#083540` | `#082931` | background of the message box |
| `ledge-edge` | `#083540` | `#517c87` | the ledge's top edge, lamp out: page 12.3 / 4.0 |
| `ledge-text` | `#eef5f7` | `#e7eef0` | ledge 11.9 / 13.0; ledge-quiet 8.8 / 9.7 |
| `ledge-muted` | `#a6c0c7` | `#9cb6bd` | ledge 6.9 / 7.2; ledge-quiet 5.1 / 5.4 |
| `ledge-danger` | `#fdb1aa` | `#fba8a0` | ledge 7.6 / 8.2 |
| `ledge-quiet` | `#204a55` | `#1f3e47` | background of Stop and of Send while it cannot be pressed |
| `lamp` | `#f4be4f` | `#ecb84e` | ledge 7.7 / 8.4 |
| `on-lamp` | `#122125` | `#0b181c` | text on lamp 9.7 / 9.9 |
| `scrim` | `rgb(8 20 24 / 0.5)` | the same | behind the drawer on a phone |

- `lamp` means "ready to send" or "a reply is running", nothing else. It is never text and never used outside the ledge. A command card asks with words and its own buttons, not the lamp.
- `danger` always comes with the alert mark and a sentence, and only for what the owner has to deal with. A step that failed says so in `text-muted`: the agent often tries again by itself.

## Space and layout

- Spacing (px): 4, 8, 12, 16, 24, 32, 48. Inside a message 12; between a message and its reply 16; before the next message of the owner 32.
- Side padding 16. Touch targets at least 44 by 44.
- Reading column: 600 wide at most plus its padding, centred in the main pane. Title, messages and the ledge's contents share its left edge.
- One breakpoint, **900 px**: below it the drawer opens over the page; from it the drawer is a fixed 288 px column. Main pane = what is left.
- The page itself never scrolls. The message list and the drawer's list scroll on their own; code blocks and tables scroll sideways inside themselves.
- Room kept in the structure, not drawn on screen: search goes in the drawer under New chat, further settings at its foot beside Always allowed commands; pickers get a row in the ledge under the text; the sessions panel is a 360 px column on the right from 1280 px, and a sheet below that.

## Shape and depth

- Radius: 0 for the ledge and the drawer, 4 for inline code and skeletons, 8 for buttons, rows, sent messages and code blocks. No pills.
- Depth by surface colour only, in both themes. No shadows. The scrim is the one overlay.
- Borders: the ledge's 3 px top edge; 1 px `text-muted` around the New chat button and Deny, and above and below a command card; 1 px `line` in tables, over a marker, beside nested steps and an explanation, between the lines of a command, and over the foot of the drawer and of a command box.
- A command card is two rules and no fill, so the command box in it is the only box and the command gets the full column.
- Icons: only the chat list glyph and the alert mark, drawn as inline SVG with round 2 px strokes. Every other control is a word: what folds says Show or Hide. A later icon set needs its own decision.

## Motion

| Token | Value | Use |
|---|---|---|
| `instant` | 100 ms linear | hover and pressed colour |
| `feedback` | 180 ms `cubic-bezier(0.2, 0, 0, 1)` | the lamp moving, a notice growing or closing, a sent message arriving |
| `transition` | 280 ms `cubic-bezier(0.2, 0, 0, 1)` | the drawer in; a chat fading in |
| `exit` | 200 ms `cubic-bezier(0.4, 0, 1, 1)` | the drawer out |
| `lamp-run` | 2400 ms linear, repeating | the light travelling along the ledge while a reply runs |

- Only `transform` and `opacity` move, except the height of a notice, of opened steps and of an entry that is removed. A command never slides: its box opens at once.
- **The lamp:** a 3 px strip over the top edge, clipped to it. Base: `color-mix(in srgb, lamp 60%, ledge)`, 3.7 / 3.9 against the ledge. A band of full `lamp`, 40 % of the width, crosses left to right. Connection lost: the band stops and only the left third stays lit. It always shows a real state, never a guess.
- Streamed text appears as it comes, with no typing effect, cursor or fade.
- **Reduced motion:** the lamp is full `lamp`, still; the drawer and chats change by a 100 ms fade; a notice and a sent message appear at once. Skeletons never move in either setting.

## Components

Files are in `web/src/`, set by the plan. No component library.

- **Ledge** — message field, its notice and the Send/Stop button; holds the lamp.
- **Main button** — Send, Sending, Stop, Stopping, always 96 by 44 in the same place. Send is `lamp` when it can be pressed; every other state is `ledge-quiet`.
- **Sent message** — the owner's words as plain text on `sent`, to the right, at most 85 % wide.
- **Reply** — Markdown straight on the page at full column width, no bubble, no avatar, no name. A link whose text does not name its site is followed by the host, or by who gets the mail, in brackets in `text-muted`. A reply too complex to format shows as plain text under one sentence in `text-muted`.
- **Status line** — one sentence under a reply: working, stopped, failed, cut off, connection lost.
- **Notice** — why something did not happen, beside the control it concerns, with the alert mark. Used in place of toasts.
- **Chat list** — name, New chat, rows. One component, in a modal `<dialog>` below 900 px and in a column above.
- **Step line** — one line in plain words for neighbouring steps of the same kind, or for a run of more than three such lines; full width, 44 px, `text-muted`. Closed when the reply has ended.
- **Text block** — what a step was given or gave: `code` on `surface`, 12 lines, then Show all in place. Never scrolls inside the list.
- **Command box** — an exact command: left to right, every space and line break kept, lines wrapped, the wrapped rest set in by 2 characters, a `line` rule between two real lines. It says when more follows below.
- **Explanation** — what a small model says about a command: text only, with a `line` rule at its left side like a quotation, so it does not read as the page's own words. Under it, in `text-muted`, that it can be wrong.
- **Command card** — one command that waited, at the step that asked. Waiting, it asks; decided, it says what was decided and what came of it. The explanation stands above the command as plain text, always with the sentence that it can be wrong; a decided card folds it.
- **Decision buttons** — Deny at the left end, Allow at the right end, 104 by 48, never in each other's place. Allow is filled, Deny has a border. Nothing floats over them.
- **Waiting strip** — a `surface` row above the ledge while a command waits: Show waiting command, and Go to latest.
- **Marker** — a rule and one sentence where the chat was cleared or compacted.
- **Always allowed commands** — a view in the chat list's panel, opened from its foot.
- **Quiet button** — `selected` background, `text`, weight 500: Try again, Go to latest. On the ledge: `ledge-quiet`, `ledge-text`.

Every control: hover and pressed go one step up in background; focus-visible is a 2 px ring, 2 px away, `link` on the page and `ledge-text` on the ledge (the message field has its ring at its edge, 8 px from the text); a control that cannot be used keeps its text above 4.5:1.

**Deciding:** Allow can be pressed only once the whole command was shown, its explanation has come, and no reply runs. Deny waits for nothing. No press counts for 800 ms after a decision button appears, becomes pressable or moves by itself, and it looks not pressable then. A decision shows only once the server has it, and a lost answer is read back, never guessed. The agent's own note about a command is never on the card.

**Copy:** plain sentences: what happened, then what to do. Buttons name the act and keep that name throughout. The page calls things "chat", "message", "reply", "command" and "step", and says "cut off" and "taken back" for steps that did not end.

## Libraries

No component library. Replies are drawn by `react-markdown` with `remark-gfm`. Accepted libraries are listed in `.idleflow/conventions.md` "Stack decisions".

## Looks this project avoids

- Any product's own brand look, and the game character the working name comes from: the name changes before anything goes public.
- Bubbles, avatars and names on both sides: there are two voices, and position and background tell them apart.
- Toasts: a notice stays beside what it concerns until it is dealt with.
- A greeting or suggested prompts in an empty chat: they are read once and then pushed past every day.
