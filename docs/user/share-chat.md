# Sharing prompts and chats

Choose **Share chat** from a thread’s menu or the command palette. You can share a live view, send a fixed copy, or pick out your prompts.

## Let someone follow a chat live

On the machine hosting the thread, connect to [Slop Connect](./remote-access.md) and turn on **Settings → Labs → Guest links**. Keep that machine online.

1. Choose **Share chat → Live link**.
2. Review the thread, including attachments and anything the agent printed.
3. Set **Expires in**. The default is **7 days**. Choose minutes, hours, or days for a duration from one minute to 30 days.
4. Select **Create live link**, then **Copy link**. On mobile, you can also use **Share** to send it through another app.

Anyone with the link can open it in a browser without an account. It starts at the first message. Readers can jump to the end to follow new messages, open attachments, and expand the work behind replies. This includes agent reasoning, command output, and subagent activity shown in this thread. Separate child threads stay private. Readers can’t send messages, approve actions, or control the agent.

The clock starts when you create the link. Opening it later doesn’t extend access. Go back to **Live link** to see when it expires, copy it again, or choose **Revoke link** to end access for everyone. To change the duration, revoke the link and create a new one. Archiving the thread also ends access. A reader can keep anything they already saved.

To let one person propose messages for your approval, use [Share with guest](./guest-links.md). You can keep a guest invitation and a live link active in the same thread and revoke them separately.

## Export a file

On mobile, select **Export file** first, then use the system share sheet to save or send the file. File exports work without Slop Connect.

- **My prompts** collects your text prompts in order. On desktop and web you can choose which prompts to copy or save and copy individual prompts. Guest messages, scheduled tasks, agent instructions, and attachment contents stay out.
- **Markdown** gives you a document with the conversation, proposed plans, and attachment names. Copy it or save it as a `.md` file.
- **HTML** (**Web page** on mobile) creates a read-only file that opens offline. It can include up to 32 MiB of local images, audio, and video. Files it couldn’t embed appear as labels. Turn off **Media** to leave all media out.

Markdown and HTML include subagent tasks, replies, and results recorded in this chat. In HTML, expand a subagent to read its work. Turn off **Subagents** to leave those sections out. Exports omit private reasoning, raw tool logs, and the contents of separate child threads.

## Share a fixed copy by link

With Guest links enabled and Slop Connect online, choose **Share chat → HTML** on web or desktop. Review the preview, set **Expires in** (one minute to 30 days, default **7 days**), and choose **Create link**. Readers can view the copy until it expires while the host is online and the thread is active. Later changes stay out of the copy.

Reopen **HTML** to copy or revoke the link. **Replace link** publishes an updated preview and invalidates the previous link. Expiring or revoking a link stops new downloads. Readers can keep a copy they’ve already opened or saved.
