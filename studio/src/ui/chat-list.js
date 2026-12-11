/**
 * The Chats list: the chats with something said first, newest first as given, then the bots nobody has written to
 * yet, folded under one line. A crew of twenty where three chats are in use showed seventeen rows of "Nothing said
 * yet" between them. With nothing said anywhere the bots are all listed: there is nothing to fold them under.
 * `row` makes one row's HTML; this file only makes HTML, so a test can read it.
 */
export function chatList(chats, row) {
  const list = Array.isArray(chats) ? chats : []
  const said = list.filter((c) => c?.lastMessage)
  const quiet = list.filter((c) => !c?.lastMessage)
  if (!said.length || !quiet.length) return list.map(row).join('')
  return `${said.map(row).join('')}<details class="chat-rest"><summary>${quiet.length} more you have not written to</summary>${quiet.map(row).join('')}</details>`
}
