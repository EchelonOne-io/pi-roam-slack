import {
	arr,
	bool,
	EpochMs,
	int,
	lit,
	method,
	obj,
	opt,
	Server,
	type Static,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { slackPlugin } from "./plugin.ts";

export { messages } from "./messages.ts";

export const SlackSettings = obj({
	pollSeconds: int({ min: 10, max: 600 }),
	includeDms: bool(),
	includeMentions: bool(),
	watchedChannels: str({ max: 500 }),
	openInDesktopApp: bool(),
	muted: bool(),
});
export type SlackSettings = Static<typeof SlackSettings>;

export const DEFAULT_SLACK_SETTINGS: SlackSettings = {
	pollSeconds: 30,
	includeDms: true,
	includeMentions: true,
	watchedChannels: "",
	openInDesktopApp: true,
	muted: false,
};

export const PartialSlackSettings = obj({
	pollSeconds: opt(int({ min: 10, max: 600 })),
	includeDms: opt(bool()),
	includeMentions: opt(bool()),
	watchedChannels: opt(str({ max: 500 })),
	openInDesktopApp: opt(bool()),
	muted: opt(bool()),
});
export type PartialSlackSettings = Static<typeof PartialSlackSettings>;

export const SlackStatus = obj({
	configured: bool(),
	authMode: union([lit("oauth"), lit("session"), lit("")]),
	teamId: str(),
	teamName: str(),
	userId: str(),
	userName: str(),
	lastSyncAt: EpochMs,
	lastError: str(),
	busy: bool(),
	unreadCount: int({ min: 0 }),
});
export type SlackStatus = Static<typeof SlackStatus>;

export const SlackMessageItem = obj({
	id: str(),
	channelId: str(),
	channelName: str(),
	channelKind: union([lit("dm"), lit("mpim"), lit("channel")]),
	senderId: str(),
	senderName: str(),
	text: str(),
	ts: str(),
	sentAt: EpochMs,
	permalink: str(),
	desktopUrl: str(),
	unread: bool(),
	reason: union([lit("dm"), lit("mention"), lit("channel")]),
});
export type SlackMessageItem = Static<typeof SlackMessageItem>;

export const ConfigureSlackArgs = obj({
	token: str({ min: 1, max: 1000 }),
	cookie: opt(str({ max: 2000 })),
});
export type ConfigureSlackArgs = Static<typeof ConfigureSlackArgs>;

export const ConfigureSlackResult = obj({
	ok: bool(),
	summary: str(),
	teamName: str(),
	userName: str(),
});
export type ConfigureSlackResult = Static<typeof ConfigureSlackResult>;

export const MarkReadArgs = obj({
	channelId: str({ min: 1, max: 64 }),
	ts: str({ min: 1, max: 64 }),
});
export type MarkReadArgs = Static<typeof MarkReadArgs>;

export const OpenMessageArgs = obj({
	url: str({ min: 1, max: 2000 }),
});
export type OpenMessageArgs = Static<typeof OpenMessageArgs>;

export const OpenMessageResult = obj({
	ok: bool(),
	error: opt(str()),
});
export type OpenMessageResult = Static<typeof OpenMessageResult>;

export const SlackInbox = slackPlugin.remote("inbox", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: {
		status: SlackStatus,
		settings: SlackSettings,
		messages: arr(SlackMessageItem),
	},
	methods: {
		configure: method(ConfigureSlackArgs, ConfigureSlackResult),
		disconnect: method(obj({}), SlackStatus),
		updateSettings: method(PartialSlackSettings, SlackSettings),
		refresh: method(obj({}), SlackStatus),
		markRead: method(MarkReadArgs, SlackStatus),
		markAllRead: method(obj({}), SlackStatus),
		openMessage: method(OpenMessageArgs, OpenMessageResult),
	},
});
