# Web — what an AI app knows about the operator

For ChatGPT, Claude, Gemini, Perplexity or any AI app the operator used on the web or in its desktop app. The app writes out what it knows, the operator pastes it here, and the compile files it. Setup's Step 5e runs steps 1–3 and stages the reply instead of capturing it; everything else runs as written.

## 1. Which apps

Ask which they've used (`AskUserQuestion`, multi-select, under Claude Code; a numbered list elsewhere): **ChatGPT**, **Claude**, **Gemini**, **Perplexity**, and Other for any other app. None means stop.

## 2. The prompt, one app at a time

Read `<plugin root>/skills/move-in/references/quick-prompt.md` and show it in one fenced `text` block, so the host's copy button takes it whole. Then, in two lines:

> Open <App> on your computer, start a **new chat** outside any Project (inside one it only sees that Project), paste this and send it. When it replies, copy the reply and paste it here, or say `skip`.

## 3. The reply

When the reply is pasted:

- **Check it landed whole.** It should cover the prompt's list. If the app said it left something out, or a section is missing, say which in one line and offer: *"Ask it: Add what you know about <the missing part>."* Its follow-up can be pasted here too.
- **Save it.** `capture` with `text` set to the reply as pasted and `title` set to `What <App> knows about me`. The capture scrubs secrets and writes it to the inbox.

Then the next app, from step 2.

## 4. The deeper pass (ChatGPT and Claude, paid plans)

The prompt brings what the app remembers. On a paid plan that can search past chats, the full brief also brings decisions, people, workstreams and the documents made together, each with the chat it came from, as a zip. Offer it in one line, once, after the last app:

> Want the deeper pass later? Attach this brief in a new chat: `<plugin root>/skills/move-in/references/history-brief.md`. It packs a zip of notes. Drop the zip in here and I'll file it. The steps, with each app's settings: https://agentlayer.one/docs/getting-started/bring-your-history#the-full-way

When a zip is handed over (now or in a later session): copy it as it is into `knowledge/raw/inbox/` (don't unzip it; the compile does), leaving the original where it was.

## 5. File it

Run the `knowledge-compile` skill. Then close as the skill's rules say: a table of what the brain learned and where it lives, and any conflicts between apps, both versions kept.
