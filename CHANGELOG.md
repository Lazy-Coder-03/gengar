# Changelog

What the owner can do with Gengar, and what no longer goes wrong. Newest first. The number in brackets is the pull request.

## Unreleased

- When the answer to a change of the limit for all loops is lost, the page looks by itself and says `Saved.` once it sees that it was. Save and Cancel come into view as you open it (#636).
- Quiet hours are on the page, under Notifications at the foot of the reminders and the loops: see, change or turn off the hours in which loops tell you nothing. Reminders still come then (#637).

## 0.10.0 (2027-01-02)

- A reply that is cut off, such as by a restart, or that fails without telling its cost now counts in the month's credit with an estimate, at least 1 cent. The chat's cost then says `about` (#582).
- Loops are on the page: under Reminders and loops in the chat list you make a loop, see what it said and what it cost, answer a command that waits, and pause, change or delete it. A tap on a loop's notification opens the loop or its run (#628).
- A half-written loop or reminder waits for you while you look something up in a chat. Its button then says Go on with the new loop, the new reminder or Edit (#629).

## 0.9.1 (2027-01-01)

- When you go back to a chat by keyboard, what you type goes on after the message you had begun, not before its first word (#566).
- When this browser cannot reach its push service, Turn on notifications no longer makes the page say that your other device can be this one (#571).
- After Show reminder, or another link in a chat, Back and Back to chat lead to that link again, not to the end of the chat (#574).
- A reminder that was set beside text that is not yours asks you to check its words. Save changes in Edit now says that they are right, also without a change, and the line goes (#572).

## 0.9.0 (2027-01-01)

- On a phone, a tap on a notification no longer moves the button out of sight that leads back to a new reminder you were typing (#552).
- The example that shows after you turn on notifications goes away when you turn them off (#553).
- A device that you turned off from another one now says that the other is on, not that it can be this one (#556).
- When a reminder was due and no device could be told, every chat says so over the message box, with a button to the reminders. It also comes while you are writing, within a minute, and stays until you have dealt with the reminder (#564).
- Ask for a reminder in any chat, in plain words: once, or every day, week, month or year. Gengar sets, changes and deletes them when you ask, and the chat shows what was stored, with the day and the time, so you can see at once when it is wrong. When the chat also holds a file, code or other text that is not yours, a new reminder is marked so you can check it, and none is changed or deleted (#565).

## 0.8.0 (2027-01-01)

- Gengar can notify you of a reminder, also when it is closed. Turn it on at the foot of the Reminders page, on each device. Done and Snooze are on the notification where the browser has buttons there, and a tap opens the reminder. You can hide the words, so that a locked phone shows only that something was due. A lost phone can be turned off from any other browser. On an iPhone or iPad this works once Gengar is on the home screen (#547).
- After you turn on notifications, the device shows one at once, so you see how a reminder comes. A phone that no longer gets notifications, as after you turned it off from another device, says so at the top of the Reminders page (#549).

## 0.7.0 (2027-01-01)

- A new page, Reminders, in the chat list over Memories. Set a reminder for a day and a time, once or repeating. Change it, snooze it, mark it as done, pause or delete it, and bring a deleted one back for 7 days. Reminders show only on this page so far, with no notification on your phone yet (#534).
- When the first meeting did not open and you try again on a low window, its row stays where it is until the answer comes. Another tap no longer opens the archived chats (#522).

## 0.6.0 (2027-01-01)

- On the memory map a dot glides to its new place when its memory gets stronger or weaker, and the map moves more smoothly with many memories (#492).
- On the memory map the chosen dot stays in sight: when you turn the phone, when you pin its memory, on a page that is scrolled down, and where the name of a topic would cover it. Zooming out no longer jumps at the end, and on a phone held sideways the zoom buttons are there at once. When a pin fails after you went on to another memory, the strip under the map says so (#496).
- Something Gengar remembers, such as "you may do this without asking", no longer counts as your approval when a command is checked before it runs (#498).
- When Gengar tries to remember something that reads as a password, a code or another secret, the step in the chat no longer keeps a copy of it. For that, the details of such a step show what was remembered, and no longer what was asked for (#506).
- You can now have a first meeting with Gengar, in which it gets to know you. You start it at the foot of the chat list. Skip any question, leave when you like and carry on later on any device. At the end you choose what is saved, and you can run it again whenever you want (#511).
- The first meeting opens by itself, once, the first time you open Gengar and have not begun anything else. When you want none of it, open another chat, and it does not come back by itself (#512).

## 0.5.0 (2026-12-31)

- Move and zoom the memory map with your fingers, a mouse or the buttons under it. Whole map brings all of it back and lets the chosen memory go (#487).
- Export as md, on the memories page, saves all your memories as one zip of Markdown files, one for each topic, with the replaced ones if you want them (#485).
- When a correction could not be saved after a chat joined that memory into another one, you are told once, in the field that holds your text, and no longer a second time over the list (#488).
- When a pin finds that another device deleted the memory, its dot stays off the memory map, also when the map cannot load anew (#480).
- When the connection fails while you save a correction, and another device or a chat changed the same memory meanwhile, the page no longer says Corrected. It shows what the memory says now and keeps what you typed (#481).
- When you leave a memory while its correction is still being saved, and come back and press Correct, the page goes on to the new text once it is saved. It used to stay on the old one (#482).

## 0.4.0 (2026-12-31)

- When a command got no explanation, a reload of the page or a second tab no longer pays for another try. Only Ask again does. (#445)
- All memories have a page of their own, from Memories at the foot of the chat list. Each one shows where it came from and its history (#450).
- A field over the list of memories searches all of them and shows the 20 closest, the best first (#453).
- You can pin a memory, or remove its pin, in the list of memories and on its own page (#456).
- You can delete a memory for good on its page. Gengar asks first, shows what goes with it, and does not learn it again from the same message (#457).
- When a memory changed while you were asked about its delete, the question shows how it is now. After a lost answer the page looks once and says whether the memory is gone (#459).
- You can correct what Gengar remembers on the memory's page. The old text stays in its history (#460).
- What you typed in Correct is still there when you leave the page and come back. When the connection fails during the save, the page finds out whether it was saved (#463).
- A login that ends in the meantime no longer throws away a correction you are typing. The page says that the login has ended and waits for you (#464).
- Memories open as a map: you in the middle, each memory a dot that is closer, larger and brighter the stronger it is, with your topics around. Map and List switch between the two. A phone opens with the list from 51 memories on (#466).
- When the login ends over a correction you typed, the page says that logging in there drops it and how to keep it. The notice goes once the login is back (#467).
- Characters that show nothing, in the name of a file or in a step, are now seen as codes such as [U+200B] (#455).
- Tap a dot on the memory map to see which memory it is. A strip under the map shows it, with Previous, Next, Pin and Open (#474).

## 0.3.0 (2026-12-30)

- The chats and memories are saved every night, and once more before each new version. The newest 14 nights are kept, and one can be put back (#396).
- When the nightly backup has failed for two days, the chat list says so, with the day of the last good one (#398).
- The question before a delete says that older backups keep what is deleted for 14 nights or more (#403).
- A memory that you pin while the question about deleting its chat is open is no longer deleted unseen: you see the list again first (#405).
- Ask Gengar what you told it in a certain time, such as last March: it can look in its memory by day (#382).
- When Gengar saves a memory, the chat shows it in full in a line of its own, with what it took the place of. The line also says when the memory was undone, replaced or deleted since (#383).
- A menu or a delete question that opens before the chat list has loaded shows the chat's name as soon as it is there (#386).
- Undo on a memory's line also takes no press just after the result of an open step or an explanation has moved the line, so a tap meant for something else takes nothing back (#413).
- Such a menu also turns from Archive to Put back for an archived chat, such a question says which of two chats of one name it is about, and on a desktop the menu no longer moves when the name comes (#388).
- Take a memory back with Undo on its line in the chat. What it had taken the place of is then remembered again (#390).
- With the text of your browser set larger, a low, wide window keeps Send in view, and the chat list opens over the page once a column would take too much of it (#428).
- A chat with a long output of a terminal, pasted with its colour codes, opens quickly. A progress bar of a download could use up the memory of the page (#414).
- On a small phone with very large text, the notice of an archived chat gives up most of its room above the message box to the messages (#389).
- A chat title or a command explanation that is cut off counts against the month's credit too, with the most it can have cost (#393).
- A message finds more of the memories that belong to it, also in Hindi and Bengali written in Latin letters and with misspelled names. Everyday facts are still found rarely (#395).
- A message that could not be sent after you left its chat says so when you open that chat again (#420).
- When Gengar suggests to pin a memory, so that it never fades, the line of that memory asks you: Pin or Do not pin. A slip is put right with the one button that stays there until you leave the chat. A screen reader hears at the end of a reply what was saved (#399).
- Long lists, tables and documents in a reply keep their formatting: only a text that would really hold the page is shown plain (#404).
- A chat with a very long text in Bengali, Hindi, Arabic or another script beside Latin opens quickly. It could hold the page for seconds (#406).
- On a page left open past midnight, the chat list shows the day of yesterday's chats, not their time (#417).
- When several subagents worked side by side, their line and each of their rows say how many steps failed (#423).

## 0.2.0 (2026-12-29)

- Ask Gengar what it can do or what is new. It looks this up for the version that runs, and says what is not turned on (#301).
- In a chat that has read code, a card says that the chat is why a command cannot be always allowed. It said the command itself always asks (#331).
- A screen reader hears how archiving a chat ended, also when the chat list was closed before the answer (#336).
- The line of a subagent says when steps under it failed. In a line for many steps, the command you allowed is named as such (#337).
- Gengar remembers what is worth keeping of what you tell it, from all chats together, and uses it in every chat. The lasting facts became memories. A deleted chat takes its memories along (#364).
- Before a chat is deleted, the question lists the memories that go with it and those that stay, with the reason. Press Keep on each one you want to keep. If the memories have changed by the time you press Delete, nothing is deleted and you see the new list first (#377).

## 0.1.0 (2026-12-28)

Everything built so far. The server at home has it once it is updated; an entry marked with an issue needs a step of its own there first.

### Chat

- Chat with Gengar in the browser on the phone and the computer, behind your own login (#31, #42, #50).
- A reply appears while it is written, runs on while the page is closed, and can be stopped (#38, #46).
- Every message is saved, and a chat goes on where it stopped, also after a restart of the server (#32, #36, #54).
- Many chats, each named by a short title (#74, #131).
- `/` opens a list of commands: clear and compact a chat, show its context and cost, choose model and effort (#214, #216, #217, #218).
- Clear a chat to start afresh, or compact it to go on from a summary. The messages stay on the page (#65, #66, #216).
- Lines in a reply say in plain words what Gengar did. A press opens a step and shows what went in and what came out (#175, #176, #177).
- Take a message back into the box after a failed reply, change it and send it again (#233).
- Text that was not sent is kept for each chat. After a lost connection, pressing Send again does not store the message twice (#36, #51). With two new chats at once it still can, in rare cases (#49, #126).
- A reply too long to format shows as plain text and does not freeze the page (#169).

### Look

- The dark violet look on every screen (#122).
- Words flow at an even pace, the list glides along, and a sent message shows at once (#125, #127, #128).
- The text stays in place when the keyboard opens or the page changes its height (#189).

### Files

- Send up to 5 pictures, PDFs and text files with a message: chosen, pasted, or dropped on the page (#231, #280).
- Photos lose the place they were taken before they leave the device (#222).
- A sent picture opens over the whole page (#232).
- Files not sent yet stay in the message box when the page is loaded again (#221).

### Commands

- Gengar runs commands in a closed room of its own on the server: no network, no key, no sudo, and writing only in its work folder. Needs the update in #256 (#77, #96).
- A command that deletes, sends mail or touches a protected service waits for you. Its card shows the exact command, says in plain words what it does, and has Deny and Allow (#118, #157, #158, #164).
- A press on Allow counts only after the button has stood still for a moment, so a tap meant for something else allows nothing (#118, #190).
- Always allow a command you trust, and take it off the list again (#186, #193, #195).
- A strip leads to a command that waits further up in the chat (#188, #199).
- A command whose text holds hidden characters is refused (#163).

### Model and cost

- Choose Sonnet, Opus, Haiku or Fable and the effort for each message (#64, #211).
- See how full the context is, what the chat has cost, and how much of the month's credit is used (#210, #215).
- Gengar stops before a new reply once the month's credit is used up (#68).
- It asks before a change of model in a long chat, because the new model reads all of it again at full price (#213).

### Archive and delete

- Archive a chat with Undo, and put it back from the Archived view (#135, #137, #138, #140).
- Delete a chat for good, after a question that names it. What it cost still counts in the credit (#120, #151, #152).
- Another tab notices when a chat was deleted (#149).

### Reading code

- Gengar reads the GitHub repos of both accounts, and can change nothing there: files, search, branches, history, issues, pull requests and their reviews. Needs the setup in #293, with a login for each account (#272, #281, #283).
- In a chat that has read code every command waits for you, also one that is always allowed, until the chat is cleared. The card says why (#271, #292).
