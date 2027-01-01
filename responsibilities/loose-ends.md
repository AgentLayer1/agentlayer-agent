---
title: Questions sessions left behind
category: planning
owns: A question a session ended on, and nobody answered, reaches the operator in the inbox, and their answer reaches the session.
status: proposed
handler: check
schedule: every 3h
schedule-text: Every three hours, for sessions quiet for three hours or more
done-when: Every Claude Code session of this home quiet for three hours to three days whose last word is a question has its card on the deck, the newest five at most.
engage: on-change
---
The heartbeat runs this check itself, with no agent and no model. It reads this home's Claude Code sessions of the last three days and keeps those whose last word, three hours ago or more, was a question to the operator, posting one card each, five at most. An answer goes to the session as the operator's own message: an open one takes it within seconds, a closed one opens again on it. Answering in the session itself retires the card at the next look. It never shows which sessions wait right now: the terminal does that.
