# Slack Notifications (`brandon.slack`)

Pi Roam plugin that shows unread Slack messages right next to your name in the top-right title bar, lets you preview messages in a popover, mark them as read, and click any message to open it directly in Slack.

## Features

- **Top-right badge next to your name**: Shows a Slack icon with a live unread count badge on every Pi Roam screen.
- **Message popover**: Click the badge to view unread DMs, group DMs, `@mentions`, and optional watched channels.
- **Click to open in Slack**: Clicking a message jumps straight to it in the Slack desktop app (`slack://channel?...`) or browser.
- **Mark as read**: Dismiss individual messages or mark all read (syncs `conversations.mark` when permitted and tracks local read watermarks).
- **Preferences → Slack**: Configure your Slack User OAuth token (`xoxp-…`) with a 1-click copyable App Manifest (or a `xoxc-…` session token + `d` cookie), choose filters, watched channels, and poll interval.
