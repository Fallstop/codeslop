# Sharing prompts and chats

Open a thread's menu and choose **Share chat**. You can also find it in the command palette. Review the content before sending it. Messages, filenames, and media can contain sensitive information.

- **My prompts** collects the text you entered in order. On desktop and web, select the prompts you want, then copy or save them as a text file. Use the copy button beside a prompt to take just that one. Agent instructions, guest messages, scheduled tasks, and attachment contents stay out.
- **Markdown** gives you a document with the conversation, proposed plans, and attachment names. Save it as a `.md` file or copy it into an editor.
- **Read-only page** creates an HTML file that opens in a browser, even offline. It can include local images, audio, and video up to 32 MiB in total. The page labels files it couldn't embed. Turn off **Media** to leave all media out.

On mobile, use the system share sheet to send or save the file. File exports work without setting up a public link.

Markdown and read-only pages include subagent tasks, replies, and results recorded in this conversation. On the page, expand a subagent to read its work. Turn off **Subagents** to leave these sections out. Exports skip private reasoning, tool logs, and the contents of separate child threads.

## Share a read-only link

On web or desktop, connect the host to [Slop Connect](./remote-access.md) and enable **Settings → Labs → Guest links** on that machine. In **Share chat → Read-only page**, review the preview, choose **Create link**, and copy the link. Anyone with the link can read that copy for 24 hours while the host is online and the thread is active. They can't send messages or see later changes.

Reopen the same panel to copy or revoke the link. To share an updated preview, choose **Replace link**. This invalidates the old link. Revoking a link can't erase a copy someone already saved.

For live collaboration with a teammate, use [Share with guest](./guest-links.md).
