# Gengar — design system

The lasting record of how this product looks and behaves on screen. A run that touches a screen follows it and extends it; only a redesign replaces it. Keep it under 200 lines. A value written here is a choice the project made.

## Direction

- **Who and when:** one person, the owner, mostly on a phone and one-handed, between other things. They ask, pocket the phone, and come back to see whether it is done and what it said.
- **Feel:** dusky, quick. A dark room where something answers at once. Movement shows where a thing came from or that work is running, then stops.
- **Signature: the working line.** While Gengar works, three short violet strokes write themselves where the reply will stand, and a small red point runs ahead of them. The first real words take their place. The app icon is the same strokes and point, at rest.
- **What it refuses:** a ghost, a mascot, a face or any picture of the character; any other product's brand; sparkle marks; gradients; frosted panels; glow as decoration; greetings and suggested prompts; boxes inside boxes.

**Platform:** browser, phone first, installable to the home screen. One theme, dark, whatever the device's setting.

**Category it started from:** work tools used all day. Changed:

| Part | Change | Reason |
|---|---|---|
| Palette | near-black purple with one violet and one red point, in place of blue-grey with a green accent | the name's colours carry the name |
| Type | the device's own faces, in place of a technical pairing | no font is loaded from another site, text shows at once, and it follows the phone's rendering |
| Space | 16 px text, 44 px targets, one 600 px reading column, in place of tight density | the main act is reading and typing on a phone |
| Motion | messages, words and panels move, and opened parts fade in, in place of feedback only | a reply takes seconds to start, and the movement says that it comes and from where |

Kept from it: the 1.2 scale, a 4 px base, soft radius, no shadows.

Style: none

## Brief

Fixed by `docs/design.md`, "Look and movement" and "Chat": always dark, near-black purple page; violet for buttons, links and highlights; one small red accent, used sparingly, and red alone never means an error; a thinking animation from Send to the first word; words at a steady pace; messages, panels and steps move smoothly; no character art; nothing slides or loops with reduced motion. Laid out like the Claude mobile app: one column, message box within thumb reach, side drawer that stays open on desktop, installable. Everything else: designer's choice.

## Type

- **Text and headings:** `system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans", sans-serif`. One family on purpose (`stock-display-face`): the identity is the colour and the working line, and hierarchy comes from size and weight.
- **Code only:** `ui-monospace, "Roboto Mono", Menlo, Consolas, "DejaVu Sans Mono", monospace`. Never for dates, labels or numbers.
- **Weights:** 400 text, 500 controls and the open chat, 700 headings and Send/Stop.
- Sizes in `rem`, so the browser's text size applies. Scale 1.2 from 16 px:

| Token | Size / line (px) | Weight | Use |
|---|---|---|---|
| `title` | 28 / 34 | 700 | page titles of later screens, such as settings |
| `lead` | 23 / 30 | 700 | the empty chat's sentence |
| `heading` | 19 / 26 | 700 | first and second level headings in a reply; the product name in the drawer and the headings of the panel's views |
| `body` | 16 / 24 | 400 | messages, controls, status and errors; the chat title and deeper reply headings at 700 |
| `code` | 14 / 20 | 400 | code blocks, commands, what a step was given and gave; inline code is 0.9em |
| `small` | 13 / 18 | 400 | dates only |

Text fields are never under 16 px, because iOS zooms into smaller ones. Curly quotes and the `…` character in copy; no em dashes. Dates and times through `Intl.DateTimeFormat` with the browser's language, tabular figures. Tokens are short in a row of figures (`3.1k`, `84k`, `1.2M`) and written out to two digits in a sentence (`about 84,000`); dollars have two decimals, a whole credit none; a percent is whole. What is not known says so and is never zero.

## Colour roles

CSS custom properties, `--color-<role>`. Ratios are WCAG 2.x, against the background named. Text needs 4.5, the edge or fill a control is known by 3.

| Role | Value | Use and contrast |
|---|---|---|
| `page` | `#110c19` | the page; words on a `link` or `danger` fill |
| `surface` | `#1b1428` | drawer, message box, code blocks, command boxes, the waiting strip, later panels |
| `selected` | `#2a1f3d` | open chat, hover, quiet button, Stop, a button that cannot be pressed, skeleton, the room of a picture |
| `line` | `#3a2d52` | dividers and table lines, pressed quiet button; never a control's only boundary |
| `edge` | `#836fa6` | the border of the message box, New chat, Deny and Cancel, a command card, the command list, a dialog about a chat, and the line of a chosen option: page 4.4, surface 4.1, selected 3.5, `surface` under the scrim 4.5 |
| `sent` | `#3a295c` | background of the owner's messages |
| `text` | `#ece8f3` | page 16.0, surface 14.8, selected 12.8, line 10.4, sent 10.5 |
| `text-muted` | `#b3a8c6` | page 8.6, surface 7.9, selected 6.9, sent 5.7 |
| `link` | `#b896f4` | the violet. Page 8.0, surface 7.4, selected 6.4, sent 5.3, line 5.2. As a fill under words in `page`: 8.0, hovered 8.9 (85 % `link`, 15 % `text`), pressed 9.6 (75 %) |
| `danger` | `#f7c55c` | amber. Page 12.0, surface 11.1, selected 9.6. As a fill only for the button that deletes for good, under words in `page`: 12.0, hovered 12.5 (85 % `danger`, 15 % `text`), pressed 12.8 (75 %) |
| `point` | `#e8364e` | the red. Page 4.6; beside `link` 1.7, so it is never told from violet by colour alone but by its shape and its movement |
| `scrim` | `rgb(6 3 10 / 0.64)` | behind the drawer on a phone and behind a dialog about a chat, but for the chat menu from 900 px |

**Where violet is allowed** (`violet-accent`, fixed by `docs/design.md`), and nowhere else:

1. What can be pressed and is the way on: links, text buttons, Send when a message is ready, Allow, Always allow, and the act of a question that deletes nothing.
2. That work is running: the working line, and the message box's edge.
3. The keyboard's focus ring, except on the message field, and the same ring around the marked row of the command list.

Never on headings, borders at rest, icons, dates, Stop, Deny, quiet buttons or the open chat's row. On a page at rest with no link in it, the only violet in sight is the word New chat, or Back in a view of the chat list's panel.

**The red point is in two places:** the working line and the app icon. Never on a control, a count, a badge or text, and never at a failure: the line has gone before a reply's failure shows, and a lost connection takes the point away. A later screen does not add a third.

**Danger is amber,** so that it cannot be taken for the red point: the difference is ΔE2000 47, and for red-blind, green-blind and blue-blind eyes 36, 21 and 27, with amber at least 2.2 times as light. It always comes with the alert mark and a sentence, and only for what the owner has to deal with or cannot undo. A step that failed says so in `text-muted`: the agent often tries again by itself.

## Space and layout

- Spacing (px): 4, 8, 12, 16, 24, 32, 48. Inside a message 12; between a message and its reply 16; before the next message of the owner 32.
- Side padding 16. Touch targets at least 44 by 44.
- Reading column: 600 wide at most plus its padding, centred in the main pane. Title, replies, sent messages, what is in a card and the message box share its two edges. Only the frame of a command card stands 12 px outside them. The message box has the field at its full width, and under it one row of 44, or 48 where words break, with the model and effort of the next message, how full the context is, Files, and the main button. Chosen files stand above the words and scroll with them in the room the words have, so they make the box no higher than it may be. The row stands always: a choice that is out of sight would be sent unseen. It costs 38 px at rest, and the field is 104 px wider for it on a phone. Other figures and choices open from it and take no room.
- One breakpoint, **900 px**: below it the drawer opens over the page; from it the drawer is a fixed 288 px column. Main pane = what is left.
- The page itself never scrolls. The message list and the drawer's list scroll on their own; code blocks and tables scroll sideways inside themselves.
- Room kept in the structure, not drawn on screen: search goes in the drawer under New chat, further pages and settings at its foot beside Always allowed commands; the sessions panel is a 360 px column on the right from 1280 px, and a sheet below that.

## Shape and depth

- Radius: 0 for what is attached to the screen's edge (the drawer, the sheets on a phone), 4 for inline code, skeletons, pictures and the rows of the command list, 8 for buttons, rows, code blocks, command cards, the command list, questions and the chat menu from 900 px, 14 for the two boxes that hold the owner's words: the message box and a sent message. Send lies 6 px inside the message box, so 14 − 6 = 8. No pills.
- Depth by surface colour only. No shadows, no blur. The scrim is the one overlay.
- **One glow** (`neon-glow`), because it shows a state: around Send while a message is ready, `0 0 18px` of `link` at 45 %. Nothing else glows.
- Borders: 1 px `edge` around the message box, New chat, Deny, Cancel, a command card, the command list, a chosen option and a dialog about a chat (at the top only for a sheet); 1 px `line` in tables, over a marker, beside nested steps and an explanation, between the lines of a command, and over the foot of the chat list and of a command box.
- A command card is a closed frame and no fill, the one frame that holds a box: the command. It stands in the column's side padding, so the command gets the full column. 16 px lie above and below the card's contents, 12 px at their sides with the line, and 24 px between the card and its neighbours, also another card. A reply can draw no line in `edge` and nothing outside the column but the numbers of a list, a frame of characters in a code block lies on its fill, and text between two cards stands outside both. So text that imitates a card stands apart from a real one.
- Icons: only the chat list glyph and the alert mark, drawn as inline SVG with round 2 px strokes, and three filled dots of radius 1.75 in `text-muted` for the menu of one chat. Every other control is a word: what folds says Show or Hide. A later icon set needs its own decision.

## Motion

| Token | Value | Use |
|---|---|---|
| `instant` | 100 ms linear | hover and pressed colour |
| `feedback` | 180 ms `cubic-bezier(0.2, 0, 0, 1)` | Send lighting, the message box's edge, a notice growing or closing, a status line, a card, an explanation, an opened step line, the second step of Always allow, a question, the command list or a picture fading in, a row of a chosen file, an entry that is removed |
| `arrive` | 280 ms `cubic-bezier(0.05, 0.7, 0.1, 1)` | a sent message and the reply's first row |
| `transition` | 280 ms `cubic-bezier(0.2, 0, 0, 1)` | the drawer in, a chat fading in |
| `exit` | 200 ms `cubic-bezier(0.4, 0, 1, 1)` | the drawer out, a message taken back |
| `word` | 240 ms `cubic-bezier(0.2, 0, 0.4, 1)` | the words one drawing adds to a reply, fading in |
| `work` | 2000 ms linear, repeating | the working line, the only loop |

- Only `transform` and `opacity` move, except the height of a notice, of the row of a chosen file, of an entry that is removed and of a message taken back. In those the contents stand still and are uncovered.
- **Commands and cards never slide**, are never uncovered bit by bit on their own, and Deny and Allow never change place or size. A command's box opens at once, and a card fades in at its full height. A list that holds decision buttons never glides, whether they are in view or not: it places itself at once. A glide would carry Allow under a finger, and would look like the owner scrolling. An opened step line has its full height at once and fades in over `feedback`. It does not glide, and it closes at once.
- Movement never holds back a press: what arrives can be used from its first frame, but for the 800 ms rule of a decision and of the delete question, and the 400 ms after a dialog about a chat (`chat-dialog.tsx`) opens or closes, when a click and an Enter count nowhere, and the 400 ms after a control has taken another's place (`press-pause.ts`): Undo, what comes back after it, every row of a list from which a row or a failure has just left, Remove after any change of its view, Remove and Try again of a chosen file after a row has left, Edit and send again after its own press, and Show waiting command and Go to latest after Show waiting command has come or gone. One exception more, in an open question (`alertdialog`, `chat-dialog.tsx`): steady taps at one place that began before it opened press nothing there, as long as each comes less than 800 ms after the one before and less than 44 px from it. A tap after a longer pause or at another place counts, and so does a key.

**From Send to the reply.** The press takes the words out of the message box and puts them in the chat: they rise 24 px and fade in over `arrive`. The reply's row with the working line follows 80 ms later and rises 12 px. When the server accepts, nothing on the page moves. A message that was not sent fades out over `exit` and gives its room back meanwhile, so what is above follows without a jump, but at once in a list that holds decision buttons. Its words and files are back in the box at once, below a text that another tab wrote meanwhile. A chat that is gone is the exception: the words go with it, and a second line in `text-muted` under its sentence says so.

**The working line.** 70 by 24 px, so exactly one line of text, at the reply's left edge. Three strokes in `link`, 4 px high, ends rounded by 2, centred in the line, 16, 10 and 20 px long at 0, 24 and 42. One round point in `point`, 6 px across, always 2 px ahead of the stroke being written. One round of `work`:

| Part of 2000 ms | Strokes | Point (its left edge) |
|---|---|---|
| 0 to 18 % | first grows from its left end | 2 to 18 |
| 18 to 24 % | still | 18 to 26 |
| 24 to 36 % | second grows | 26 to 36 |
| 36 to 42 % | still | 36 to 44 |
| 42 to 62 % | third grows | 44 to 64 |
| 62 to 78 % | all still | rests at 64 |
| 78 to 90 % | all fade out | fades out |
| 90 to 100 % | none | fades in at 2 |

Each part eases with `cubic-bezier(0.3, 0, 0.3, 1)`, strokes by `scaleX`, the point by `translateX`. No glow.

- **It shows** from the press on Send until a word is on screen, not until one has come, again while a reply runs and ends in a card, or in a step line when no step runs or the newest running one is open, then until the text after it has a word on screen, or when only a step without a line of its own, under a subagent or a compaction, came after its text. It stands under the marker of a compaction that runs, as nothing else in the chat moves then.
- **Connection lost:** it stands still, also below words, with all three strokes whole in `text-muted` and no point, and a sentence under it says what is the matter.
- **Reduced motion:** it stands still, strokes in `link`, the point at 64, and **Working** in `text-muted` 12 px to its right. Without that setting the word is there for a screen reader only.
- With forced colours, strokes and point are `CanvasText`.

**Text flow.** What arrives is let out word by word and stays a little behind.

- Pace in characters a second: starts at 240, and goes towards what waits divided by 0.6 s, never under 120. It rises with a time constant of 250 ms and falls with one of 600 ms, so groups from the server do not show as a pulse. A steady stream is about 0.6 s behind. No character waits longer than 1 s: what would is let out at once.
- Only whole words (`Intl.Segmenter`, `word`), with the marks and blanks after them; marks that open a word, as in `**bold**`, come with that word. The last word waits until something follows it, at most 300 ms. A browser without `Intl.Segmenter` cuts after a blank.
- One drawing holds all words due. The next waits for the longer of 40 ms and twice the time the last one took, so a press is answered in between. This wait goes before the limits of 1 s, 500 ms and 300 ms.
- The words one drawing adds fade from 0 to 1 together, in their final place, over `word`. No movement, no cursor, no highlight.
- Bold, emphasis, strikethrough and inline code that are open at the end of what is shown are drawn closed, so no mark flashes and the words have their weight from the start. The address of a link waits until it is whole. Once the reply has ended, the text is drawn as it was written.
- When the reply ends by itself, the rest comes evenly within 500 ms. Stop, a failure, a lost connection and a hidden tab show all of it at once, with no fade. Status line, Send and Stop never wait for text.
- Text read from the server is whole at once, and so is a text that gets shorter or changes before its end.
- **Reduced motion:** the same pace, no fade.

**The list follows** (`message-list.tsx`) while it stands at its end, at most 64 px above it.

- New text, a sent message and Go to latest make it glide to the end: in each frame `1 - e^(-t / 80 ms)` of the way that is left, at least 1 px, until less than 1 px is left. It only ever goes down.
- At once: from more than one view away, in a hidden tab, with reduced motion, and while the list holds decision buttons. What makes the view smaller, such as a notice or the keyboard, also takes the text along at once.
- A wheel, a key or a pull at the scrollbar ends the glide. More than 64 px from the end the list then no longer follows.
- While a finger or a mouse button is down on the list, nothing moves it. When it comes up, the place decides: near the end the list goes on, further away or pulled up it stays. A chat that opens is placed at the owner's last message all the same.
- What the owner opens, by Show the whole command, Always allow this command, the Show of an explanation or of a step line, or Show all, grows where it stands. The list then no longer follows, also while a reply runs, until it is at its end again. Where it followed before, closing that part at its end lets it follow again. Contents that shrink by themselves never do. While a reply with step lines runs, the room that lines give back when they become one stays at the end until new content fills it, so the text above keeps its place. It outlasts the reply: after the reply's end a scroll gives back what of it is out of view. A sent message or a new width of the list takes all of it. It is never more than half a view. A scroll of the page itself, as to a notice, never makes the list follow. An explanation that arrives above the view takes the list along by its height, so the text on screen stands still, but not under a finger. A list that the strip or Show waiting command left where it stands, and that does not follow, keeps its place when the view grows, until the owner scrolls.

**Reduced motion** for the rest: messages, notices and opened parts appear at once, and a message taken back gives its room back at once; the drawer and chats change by a 100 ms fade; the list never glides. Skeletons never move in either setting.

## Components

Files are in `web/src/`. No component library.

- **Message box** (`ledge.tsx`; "the ledge" in older specs) — a `surface` box, radius 14, 1 px edge, in the reading column: its notice, the chosen files, the field, and the row with three controls and the main button. Its edge is `edge` at rest, `link` while a message is sent or a reply runs, and dashed `text-muted` when the connection is lost. With the focus in the field the ring is on the box and not on the field: 2 px over the edge, `link` while a message is sent or a reply runs, else `text-muted`, and dashed when the connection is lost. The controls are words of weight 500 in `text-muted` without a fill, such as `Sonnet, medium`, `42% full` and `Files`; the first two always tell of the next message and the last known use, `?% full` where no reply has told it, with “not known” in its accessible name. The first is on two lines whatever the choice where the box is under 26rem, both are on a page under 376 px, where each control has 4 px at its sides in place of 8. Files stands last before the main button and goes with it to a line of its own; a word, since it takes no more room than an icon's target. The box is never higher than 40 % of the visible page and 12 px, or 16 px where a control is on two lines, but for its notice, or two lines of text. With chosen files, they and the words scroll as one, with a 1 px `line` at the edge beyond which more lies; without them the field scrolls itself. Where the page is lower than 24rem and the box 34rem wide, all of it stands in one row. **Main button** — Send, Sending, Stop, Stopping, always 96 by 44 in the same place, at the right end of the row; when large text leaves no room beside the controls, on a line under them. Send is filled `link` when it can be pressed; every other state is `selected`. **Chosen files** — a row of at least 48 for each, 4 apart: the name, cut in the middle so that its ending shows, never inside a code or among letters written from right to left, under it how the file stands in words and a percent, never a bar; at the right a picture's own small drawing, 40 square, and Remove as a word without a fill. A failure stands in its row, with the alert mark. A press on Send while a file is not there sends nothing and says why. Uploading is told in words only: violet movement means that Gengar works.
- **Command list** (opened by `/` as the first character) — over the message box, 4 px above it and as wide, moving nothing: rows of at least 44, the command in `code`, its words in `text-muted`. One row is always marked, by `selected` and the ring. A command that cannot be done now keeps its row and its words, and its press tells why in the notice. Nothing is animated but its fade in.
- **Sheets of the message box** — Model and effort, Context and cost: the chat menu's sheet and motion, from 900 px a panel 24rem wide above its control. Options share a row, at least 44 by 48; the chosen one has the `selected` fill, a 1 px `edge` line and weight 500, and a press chooses and closes. Figures are rows with the name at the left in `text-muted` and the value at the right: no bars, rings or tiles.
- **Sent message** — on `sent`, to the right, at most 85 % wide: pictures, other files, then the owner's words as plain text. It stands in the chat from the press on Send. One picture has a room of 240 by 180, several have squares of 116 in two columns, fixed before they are drawn, and each stands whole in its room, never cropped. A press opens a picture over the whole page on `page`, with its name, Save and Close under it; another file is a row with Save in `link`, `selected` under it for hover and press, as `line` cannot be seen on `sent`. Looking never saves, as that would leave copies of private pictures on the device.
- **Reply** (`reply.tsx`) — Markdown straight on the page at full column width, no bubble, no avatar, no name. It is cut where a step of the agent's own began: a step line stands there, or the card of the command that the step asked for, or the marker of a compaction. Only text that nothing follows flows, and a new cut never makes words on screen flow again. A closed run of lines stands 4 px from the text above and below, 12 px above a heading, and 24 px from a card. A waiting command that did not load is told at the end of the last reply, with Try again. A link whose text does not name its site is followed by the host, or by who gets the mail, in brackets in `text-muted`. A text too long or too complex to format shows as plain text under one sentence in `text-muted`. Texts of one reply that each take over a quarter of the limit are added up, and so are, against twice the limit, those that take over a thirtieth, tables included. From the one that goes over, each such text is plain, and none above it changes. Marks stacked on a letter are cut 4 px above and below the text, so they never cover a card; at the sides 16 px are left for the numbers of a list.
- **Working line** (`working-line.tsx`) — see Motion. **Status line** — one sentence under a reply: stopped, failed, cut off, connection lost. Under the last reply, when it failed or was cut off, the quiet button Edit and send again puts the message and its files back in the box.
- **Notice** — why something did not happen, beside the control it concerns, with the alert mark. A plain one tells how the chat stands, such as archived, in `text` without the mark; a button whose act is under way says so after 200 ms. One whose result is not there yet, such as **Archiving**, grows only then, that word in `text-muted` where the result will stand. Used in place of toasts.
- **Chat menu** (`chat-menu.tsx`) — the three dots after the title and at the end of each row of the chat list, and their dialog: the chat's name on up to four lines, Close, Archive or Put back, and Delete, in `text`, under a `line` with 12 px above and below, so that a thumb which slips from one meets no other. A sheet at the bottom edge below 900 px; from there 240 wide at its button, without a scrim; where a low window has no room above or below the button, at the foot of the window, over the button. **Delete question** (`delete-question.tsx`) — what cannot be taken back is asked once: an `alertdialog` in the middle of the screen at every width, at most 400 wide, that names the chat, what goes and what stays, with the alert mark. A chat that began with files alone is named by its start, `Chat from 24 Dec, 09:05`, and the question asks `Delete the chat from 24 December, 09:05?`, without quotation marks and without the sentence on its start. Where another listed chat, archived or not, has the same name, or one that differs only in blanks, invisible characters or letter case, a sentence directly under the name says when this one was started, with date and time. Only its middle band scrolls, at least two rows of 44 px high; where even that does not fit, the question scrolls, and its name, with that sentence, stays while its other sentences are in view. A sentence that is no longer so while it is open keeps its room, unseen. Keep has the focus and stands at the left end, Delete at the right end, 104 by 48, filled `danger` once it can be pressed; a failure stands under them and is brought into view. **Question** — the same place and shape without the alert mark, for an act that costs money or cannot be taken back but deletes nothing: clear, compact, another model in a long chat. The safe button has the focus at the left end, the act is filled `link` at the right end, both at least 104 by 48; it closes with the press, and the message box tells a failure.
- **Chat list** — name, New chat, rows, and at the foot the row buttons Archived and Always allowed commands. The two touch, at least 44 px high each, and wrap. Each puts its view, under Back and a heading, in the same panel, at once; Archived has the archived rows, each with its menu. A row has its date at the right, but for one named by its start (`Chat from 24 Dec, 09:05`), whose time the date would cut off. A failure in a row that a view hides waits until the row is seen. A row that leaves either list closes by its height over `feedback` and takes no press. One component, in a modal `<dialog>` below 900 px and in a column above.
- **Undo row** (`chat-list-rows.tsx`) — what can be taken back happens without a question, with Undo in its place, and no clock runs: a row of the chat list says Archived, or under Archived Put back, and the name in `text-muted`, the word giving way to the name where both do not fit, and to a name made from the start as soon as that has less than 8rem, with a quiet button, until the owner does something elsewhere or leaves that view. A failure stands under its row.
- **Step line** (`step-line.tsx`, `step-lines.ts`, `step-words.ts`) — one line in plain words for neighbouring steps of the same kind, or for a run of more than three such lines; full width, at least 44 px, no background, `body` in `text-muted`, wrapping but never between a number and its word, a tool's name in `code`. A character of the agent's that turns the writing direction, and a name or subject with nothing to see in it, are drawn as codes such as `[U+202E]` (`shown-characters.ts`). Lines of one run touch. The words are clipped at their own box, a subject in them at its own too, and the button around them is not, so its ring shows. A line is a button with **Show** or **Hide** at its right in `link`, weight 500, and is not announced. One step opens its details (`step-details.tsx`), several open one such button each: the subject in `code`, and the state of a step that is not done under it. In a line that stands for a whole run each row says its kind and state in words, such as Changed a file or A read failed, with the subject under it, and the words alone where the subject would only repeat the kind or the tool's name. The last row stands 12 px and details 24 px from what follows. The parts of details stand 12 px apart with no box around them: a sentence on how the step ended, the explanation of a command, the input under its label, a command's note under The agent’s own note in `code`, a subagent's steps under Its steps, the result under Result; labels, sentences and the note in `text-muted`. Its steps are lines by these same rules, set in by 12 px beside a 1 px `line`, twice at most: deeper ones are not set in further. Only the press that opens a command asks for its explanation, once, since the first request for a text can be paid; a line or row that is only shown never does. Ask again gives the focus to the step's Hide. A press on a line ends its run, so later steps stand below it in lines of their own. A card ends the run, also one asked for under a subagent, which stands after the subagent's line. Under the last line of a running reply stands one **live row**, as high as the working line and 4 px under that line, as the text that follows: the subject of the newest running step in `code` (a bare noun of the page in `body`), cut with `…`, or the working line when no step runs or its details are open. It goes when a card or the reply's end follows. When text follows, the working line stands there until its first word shows.
- **Text block** (`text-block.tsx`) — what a step was given or gave: `code` on `surface`, text only, the first 12 lines and at most 600 characters, then Show all in place, and Show less at the foot of the view. It says Loading while the rest is read from the server, and a failed read has a notice under it. Never scrolls inside the list.
- **Command box** — an exact command: left to right, every space and line break kept, lines wrapped, the wrapped rest set in by 2 characters, a `line` rule between two real lines. Marks stacked on a letter never leave their real line, and within it plain ASCII lies on top of them. It says when more follows below. On `surface` it takes `page` as its background, and so does the fill behind the plain text (`--command-box-fill`).
- **Explanation** — what a small model says about a command: text only, with a `line` rule at its left side like a quotation, so it does not read as the page's own words. Under it, in `text-muted`, that it can be wrong.
- **Command card** (`command-card.tsx`, `decided-command.tsx`) — one command that waited, at the step that asked. Waiting, it asks, and says which one it is when several wait. A command of more than 12 lines has its number of lines directly above the buttons, and one of more than 500 characters its number of characters, in `text-muted`, cut or whole. Characters are code points: a blank counts, an emoji made of several counts more than one, and a line break is none. One that can never be allowed says so in place of the buttons, and gives no reason why it waits. Decided, it says what was decided and what came of it. The explanation stands above the command as plain text, always with the sentence that it can be wrong; a decided card folds it. The decided card takes over the focus of the waiting one, without a scroll. A notice that comes fades in and is brought into view at once, its start where it is higher than the view, and buttons that this moves wait 800 ms again.
- **Decision buttons** — Deny at the left end, Allow at the right end, 104 by 48, never in each other's place. Allow is filled `link`, Deny has an `edge` border. Neither glows. Nothing floats over them but the command list, which the owner opens. **Always allow** takes two presses: a text button under them puts the consequence in their place, at least as high as they were, and below it the same decision buttons with other words: Cancel, and Always allow, as wide as its words. So within the card the second row stands below the first press; where a scroll brings it there, the 800 ms protect. The step is brought into view once, with 12 px under it. Why Always allow has to wait stands in the row these buttons always keep, where the text button stood under Deny and Allow. That button is there only while Allow can be pressed. In its place the card says that a command like this always asks, or that the owner always allows it now, also when it gets on the list while the step is open, which then closes. On a narrow card the text button's words take two lines, so at normal text size it shares no place with the step's Always allow, or only its right edge where the letters of the device are wide. A press on Always allow that does not count starts its 800 ms anew, as it begins and as it ends, so steady taps never do it. Escape cancels at once. The focus goes to Cancel with the press, and back to the text button.
- **Waiting strip** (`waiting-strip.tsx`) — a `surface` row above the message box while a command waits that can be decided: Show waiting command at the left, Go to latest at the right, 12 px at the sides of their words, wrapping. The room of Go to latest is kept while it is hidden, so scrolling never changes the strip's height. It comes and goes at once with the first and last such card: a list that follows keeps its last line in view, any other does not move. Neither button takes a press for 400 ms after Show waiting command has come or gone. Show waiting command puts the next card, the one that waits after the card shown last, also when that one has been decided since, else the first, 16 px under the list's top, at once, and gives it the focus with its ring, which is drawn on the card's own frame. Where the area of the list is lower than 12rem, as over a keyboard with large text, there is no strip: the list keeps its height and Go to latest floats over it. At the end of the list, Show waiting command floats there instead, never both, while no card that waits is in sight: a card is in sight while any part of it from the top of its frame to the bottom of its decision buttons is. The messages have room at their end for it, 12 px more than two lines of its words need, whether it shows or not. That room comes and goes only with the low view and the last such card, and moves the list no more than the strip does.
- **Marker** (`marker.tsx`) — where the chat was cleared or compacted: a 1 px `line` rule across the column, 32 px under what is above it, and 8 px under the rule one sentence in `text-muted`, with 16 px below it inside a reply; at the end of a message the next one brings the room. Not a message: no name and no heading.
- **Always allowed commands** — a view in the chat list's panel, opened from its foot: newest first, 24 px apart, each a command box cut after 3 lines, when it was added, and Remove, which asks nothing because it is the safe way round. Back and the heading stay while the list scrolls. An entry goes at once. After a lost answer its sentence says that the command may already be removed, the list is read once, and the entries stay when that read fails, unless it took the place of a read still under way. A later read that still has the entry makes it “Not removed. Press Remove to try again.” Any other list that did not load shows no older one. A list that was empty says nothing while it is read again.
- **Quiet button** — `selected` background, `text`, weight 500: Try again, Go to latest, a notice's action.

Every control: hover and pressed go one step up in background (none, `selected`, `line`), and a link in a reply has `selected` for both; focus-visible is a 2 px ring in `link`, 2 px away, but for the message field, and inside the line Explanation and Always allow this command on a card, whose rings would lie on the frame, and but for a card, whose ring lies on its own frame; a control that cannot be used keeps its text above 4.5:1. An edge or fill known only by colour also has a word: Send, Stop, Deny, Allow, Delete.

**Deciding:** Allow, and Always allow in its step, can be pressed only once the whole command was shown, its explanation has come, no reply runs and no other decision is on its way. The row under the buttons says what it waits for, but on a card whose own decision is on its way only the button does. Deny and Cancel wait for nothing. No press counts for 800 ms after a decision button appears, becomes pressable or moves by itself, and it looks not pressable then. Text that flows in above a card and moves it starts the 800 ms again, and so does the end of a slide that carried it. So does what uncovers the button: the page is shown again, the window gets the focus, a dialog or the command list closes, the foot of the list goes down from over a part of it, as when the strip goes or the message box gets lower, or Go to latest goes away from over it, at once and again when it has faded out. A button that was in full sight all along keeps its time, and so does one that the owner scrolls into sight. A key on a decision button that is out of sight only scrolls to it, and the 800 ms of both buttons start then. A decision shows only once the server has it, and a lost answer is read back, never guessed. The agent's own note about a command is never on the card.

**Copy:** plain sentences: what happened, then what to do. Buttons name the act and keep that name throughout. The page calls things "chat", "message", "reply", "file", "picture", "command" and "step", and says "cut off" and "taken back" for steps that did not end.

## Libraries

No component or animation library. Replies are drawn by `react-markdown` with `remark-gfm`. Accepted libraries are listed in `.idleflow/conventions.md` "Stack decisions".

## Looks this project avoids

- The game character the working name comes from, in any form, and any product's own brand look: the name changes before anything goes public.
- The generated look that violet on black invites: gradient text or fills, a halo behind content, frosted cards, violet on headings and borders. Violet keeps to its three uses.
- Bubbles, avatars and names on both sides: there are two voices, and position and background tell them apart.
- Three bouncing dots, spinners and shimmering text: the working line is the one sign of work.
- Toasts: a notice stays beside what it concerns until it is dealt with.
- A greeting or suggested prompts in an empty chat: they are read once and then pushed past every day.
