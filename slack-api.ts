import type { EpochMs } from "@earendil-works/pi-roam/v1";
import type { SlackMessageItem, SlackSettings } from "./contract.ts";

export interface SlackCredentials {
	readonly token: string;
	readonly cookie?: string;
}

export interface SlackIdentity {
	readonly teamId: string;
	readonly teamName: string;
	readonly userId: string;
	readonly userName: string;
	readonly authMode: "oauth" | "session";
}

/** Ready-to-paste Slack App Manifest for 1-minute personal app creation. */
export const SLACK_APP_MANIFEST_JSON = JSON.stringify(
	{
		display_information: {
			name: "Pi Roam Notifications",
			description: "Unread Slack message notifications inside Pi Roam",
		},
		oauth_config: {
			scopes: {
				user: [
					"channels:history",
					"channels:read",
					"channels:write",
					"groups:history",
					"groups:read",
					"groups:write",
					"im:history",
					"im:read",
					"im:write",
					"mpim:history",
					"mpim:read",
					"mpim:write",
					"search:read",
					"users:read",
				],
			},
		},
		settings: {
			org_deploy_enabled: false,
			socket_mode_enabled: false,
			token_rotation_enabled: false,
		},
	},
	null,
	2,
);

const SLACK_API_BASE = "https://slack.com/api";
const MAX_MESSAGES = 40;
const FALLBACK_UNREAD_WINDOW_MS = 12 * 60 * 60 * 1000;
const USER_CACHE_TTL_MS = 15 * 60 * 1000;

interface CachedUser {
	readonly name: string;
	readonly fetchedAt: number;
}

const userCache = new Map<string, CachedUser>();

export function detectAuthMode(token: string): "oauth" | "session" {
	return token.trim().startsWith("xoxc-") ? "session" : "oauth";
}

export function normalizeCookieHeader(rawCookie: string | undefined): string | undefined {
	if (rawCookie === undefined) return undefined;
	const trimmed = rawCookie.trim();
	if (trimmed.length === 0) return undefined;
	if (trimmed.includes("=")) return trimmed;
	return `d=${trimmed}`;
}

export function parseSlackTimestampMs(ts: string): EpochMs {
	const seconds = Number.parseFloat(ts);
	if (!Number.isFinite(seconds) || seconds <= 0) return 0 as EpochMs;
	return Math.floor(seconds * 1000) as EpochMs;
}

export function compareSlackTs(a: string, b: string): number {
	const na = Number.parseFloat(a);
	const nb = Number.parseFloat(b);
	if (!Number.isFinite(na) && !Number.isFinite(nb)) return 0;
	if (!Number.isFinite(na)) return -1;
	if (!Number.isFinite(nb)) return 1;
	return na - nb;
}

export function buildSlackDesktopUrl(teamId: string, channelId: string, ts?: string): string {
	const params = new URLSearchParams({ team: teamId, id: channelId });
	if (ts !== undefined && ts.length > 0) params.set("message", ts);
	return `slack://channel?${params.toString()}`;
}

export function buildSlackWebUrl(teamId: string, channelId: string, ts?: string): string {
	const base = `https://app.slack.com/client/${encodeURIComponent(teamId)}/${encodeURIComponent(channelId)}`;
	if (ts === undefined || ts.length === 0) return base;
	return `${base}/thread/${encodeURIComponent(channelId)}-${encodeURIComponent(ts)}`;
}

/** Validates that a URL is a safe Slack deep link (`slack://...`) or Slack web permalink (`https://*.slack.com/...`). */
export function isAllowedSlackUrl(rawUrl: string): boolean {
	const trimmed = rawUrl.trim();
	if (trimmed.length === 0 || /[\r\n\0]/.test(trimmed)) return false;
	try {
		const parsed = new URL(trimmed);
		if (parsed.protocol === "slack:") return true;
		if (parsed.protocol === "https:") {
			const host = parsed.hostname.toLowerCase();
			return host === "slack.com" || host.endsWith(".slack.com");
		}
		return false;
	} catch {
		return false;
	}
}

/** Converts Slack mrkdwn tokens into readable plain text for compact notification previews. */
export function formatSlackText(raw: string, resolveUserName: (userId: string) => string | undefined): string {
	if (!raw) return "";
	let text = raw;
	// User mentions: <@U123|label> or <@U123>
	text = text.replace(/<@([A-Z0-9]+)(?:\|([^>]+))?>/g, (_m, id: string, label?: string) => {
		const resolved = label || resolveUserName(id) || id;
		return `@${resolved}`;
	});
	// Channel mentions: <#C123|general> or <#C123>
	text = text.replace(/<#([A-Z0-9]+)(?:\|([^>]+))?>/g, (_m, id: string, label?: string) => `#${label || id}`);
	// Special broadcast mentions: <!here>, <!channel>, <!everyone>, <!subteam^S123|@team>
	text = text.replace(/<!subteam\^[A-Z0-9]+\|([^>]+)>/g, "$1");
	text = text.replace(/<!(here|channel|everyone)(?:\|[^>]+)?>/g, "@$1");
	// Links: <https://...|label> or <https://...>
	text = text.replace(/<(https?:\/\/[^|>]+)\|([^>]+)>/g, "$2");
	text = text.replace(/<(https?:\/\/[^>]+)>/g, "$1");
	// Mailto links: <mailto:a@b.com|a@b.com>
	text = text.replace(/<mailto:[^|>]+(?:\|([^>]+))?>/g, (_m, label?: string) => label ?? "");
	// HTML entities
	text = text.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
	// Collapse excessive whitespace
	return text.replace(/\s+/g, " ").trim();
}

export function parseWatchedChannels(raw: string): string[] {
	return raw
		.split(/[,\n]/)
		.map((part) => part.trim().replace(/^#/, "").toLowerCase())
		.filter((part) => part.length > 0);
}

interface SlackApiResponse {
	readonly ok?: boolean;
	readonly error?: string;
	readonly [key: string]: unknown;
}

async function slackApiCall<T extends SlackApiResponse>(
	creds: SlackCredentials,
	methodName: string,
	params?: Record<string, string>,
	signal?: AbortSignal,
): Promise<T> {
	const headers: Record<string, string> = {
		Authorization: `Bearer ${creds.token.trim()}`,
		"Content-Type": "application/x-www-form-urlencoded; charset=utf-8",
	};
	const cookie = normalizeCookieHeader(creds.cookie);
	if (cookie !== undefined) headers.Cookie = cookie;

	const body = params === undefined ? undefined : new URLSearchParams(params).toString();
	const init: RequestInit = {
		method: "POST",
		headers,
		...(body !== undefined ? { body } : {}),
		...(signal !== undefined ? { signal } : {}),
	};
	const res = await fetch(`${SLACK_API_BASE}/${methodName}`, init);
	if (!res.ok) {
		throw new Error(`Slack HTTP ${res.status} on ${methodName}`);
	}
	const data = (await res.json()) as T;
	if (!data.ok) {
		throw new Error(`Slack ${methodName} failed: ${data.error ?? "unknown_error"}`);
	}
	return data;
}

export async function testSlackAuth(creds: SlackCredentials, signal?: AbortSignal): Promise<SlackIdentity> {
	const token = creds.token.trim();
	if (token.length === 0) throw new Error("Slack token cannot be empty.");
	const data = await slackApiCall<
		SlackApiResponse & {
			readonly team_id?: string;
			readonly team?: string;
			readonly user_id?: string;
			readonly user?: string;
		}
	>(creds, "auth.test", undefined, signal);
	if (!data.team_id || !data.user_id) {
		throw new Error("Slack auth.test returned incomplete workspace identity.");
	}
	return {
		teamId: data.team_id,
		teamName: data.team ?? data.team_id,
		userId: data.user_id,
		userName: data.user ?? data.user_id,
		authMode: detectAuthMode(token),
	};
}

export async function markSlackChannelRead(
	creds: SlackCredentials,
	channelId: string,
	ts: string,
	signal?: AbortSignal,
): Promise<boolean> {
	try {
		await slackApiCall(creds, "conversations.mark", { channel: channelId, ts }, signal);
		return true;
	} catch {
		// Gracefully fall back to local watermark when write scope is not granted.
		return false;
	}
}

async function resolveUserDisplayName(
	creds: SlackCredentials,
	teamId: string,
	userId: string,
	signal?: AbortSignal,
): Promise<string | undefined> {
	if (!userId) return undefined;
	const cacheKey = `${teamId}:${userId}`;
	const cached = userCache.get(cacheKey);
	if (cached !== undefined && Date.now() - cached.fetchedAt < USER_CACHE_TTL_MS) {
		return cached.name;
	}
	try {
		const res = await slackApiCall<
			SlackApiResponse & {
				readonly user?: {
					readonly real_name?: string;
					readonly name?: string;
					readonly profile?: {
						readonly display_name?: string;
						readonly real_name?: string;
					};
				};
			}
		>(creds, "users.info", { user: userId }, signal);
		const name =
			res.user?.profile?.display_name ||
			res.user?.profile?.real_name ||
			res.user?.real_name ||
			res.user?.name ||
			userId;
		userCache.set(cacheKey, { name, fetchedAt: Date.now() });
		return name;
	} catch {
		return undefined;
	}
}

interface SearchMatch {
	readonly ts?: string;
	readonly text?: string;
	readonly user?: string;
	readonly username?: string;
	readonly permalink?: string;
	readonly channel?: {
		readonly id?: string;
		readonly name?: string;
		readonly is_im?: boolean;
		readonly is_mpim?: boolean;
		readonly is_private?: boolean;
	};
}

interface SearchResponse extends SlackApiResponse {
	readonly messages?: {
		readonly matches?: readonly SearchMatch[];
	};
}

interface ConversationInfo {
	readonly id: string;
	readonly name?: string;
	readonly is_im?: boolean;
	readonly is_mpim?: boolean;
	readonly user?: string;
	readonly last_read?: string;
}

interface ConversationInfoResponse extends SlackApiResponse {
	readonly channel?: ConversationInfo;
}

interface ConversationsListResponse extends SlackApiResponse {
	readonly channels?: readonly ConversationInfo[];
}

interface HistoryMessage {
	readonly ts?: string;
	readonly text?: string;
	readonly user?: string;
	readonly subtype?: string;
	readonly bot_id?: string;
}

interface HistoryResponse extends SlackApiResponse {
	readonly messages?: readonly HistoryMessage[];
}

interface RawCandidate {
	readonly channelId: string;
	readonly channelName: string;
	readonly channelKind: "dm" | "mpim" | "channel";
	readonly senderId: string;
	readonly senderFallbackName: string;
	readonly rawText: string;
	readonly ts: string;
	readonly permalink: string;
	readonly reason: "dm" | "mention" | "channel";
}

const REASON_PRIORITY: Record<RawCandidate["reason"], number> = {
	dm: 3,
	mention: 2,
	channel: 1,
};

export function isMessageUnread(
	ts: string,
	slackLastRead: string | undefined,
	localWatermark: string | undefined,
	nowMs: number,
): boolean {
	if (localWatermark !== undefined && compareSlackTs(ts, localWatermark) <= 0) {
		return false;
	}
	if (slackLastRead !== undefined && slackLastRead.length > 0) {
		return compareSlackTs(ts, slackLastRead) > 0;
	}
	const sentAt = parseSlackTimestampMs(ts);
	return sentAt > 0 && nowMs - sentAt <= FALLBACK_UNREAD_WINDOW_MS;
}

export async function fetchSlackInbox(
	creds: SlackCredentials,
	identity: SlackIdentity,
	settings: SlackSettings,
	readWatermarks: Record<string, string>,
	signal?: AbortSignal,
): Promise<SlackMessageItem[]> {
	const candidates = new Map<string, RawCandidate>();

	const addCandidate = (candidate: RawCandidate): void => {
		if (!candidate.channelId || !candidate.ts) return;
		// Never notify the user about their own messages.
		if (candidate.senderId === identity.userId) return;
		const key = `${candidate.channelId}:${candidate.ts}`;
		const existing = candidates.get(key);
		if (existing === undefined || REASON_PRIORITY[candidate.reason] > REASON_PRIORITY[existing.reason]) {
			candidates.set(key, candidate);
		}
	};

	const searchTasks: Promise<void>[] = [];

	if (settings.includeDms) {
		searchTasks.push(
			slackApiCall<SearchResponse>(
				creds,
				"search.messages",
				{ query: "is:dm", sort: "timestamp", sort_dir: "desc", count: "25" },
				signal,
			)
				.then((res) => {
					for (const match of res.messages?.matches ?? []) {
						const channelId = match.channel?.id ?? "";
						const ts = match.ts ?? "";
						if (!channelId || !ts) continue;
						const isMpim = match.channel?.is_mpim === true;
						addCandidate({
							channelId,
							channelName: match.channel?.name ?? "",
							channelKind: isMpim ? "mpim" : "dm",
							senderId: match.user ?? "",
							senderFallbackName: match.username ?? "",
							rawText: match.text ?? "",
							ts,
							permalink: match.permalink ?? buildSlackWebUrl(identity.teamId, channelId, ts),
							reason: "dm",
						});
					}
				})
				.catch(() => {
					// If search:read is not granted, watched channels or conversations fallback can still run.
				}),
		);
	}

	if (settings.includeMentions) {
		searchTasks.push(
			slackApiCall<SearchResponse>(
				creds,
				"search.messages",
				{ query: `<@${identity.userId}>`, sort: "timestamp", sort_dir: "desc", count: "25" },
				signal,
			)
				.then((res) => {
					for (const match of res.messages?.matches ?? []) {
						const channelId = match.channel?.id ?? "";
						const ts = match.ts ?? "";
						if (!channelId || !ts) continue;
						const channelKind = match.channel?.is_im ? "dm" : match.channel?.is_mpim ? "mpim" : "channel";
						addCandidate({
							channelId,
							channelName: match.channel?.name ?? channelId,
							channelKind,
							senderId: match.user ?? "",
							senderFallbackName: match.username ?? "",
							rawText: match.text ?? "",
							ts,
							permalink: match.permalink ?? buildSlackWebUrl(identity.teamId, channelId, ts),
							reason: channelKind === "channel" ? "mention" : "dm",
						});
					}
				})
				.catch(() => {
					// Ignore if search:read is unavailable.
				}),
		);
	}

	await Promise.all(searchTasks);

	// Watched channels (optional comma-separated channel names or IDs)
	const watched = parseWatchedChannels(settings.watchedChannels);
	if (watched.length > 0) {
		try {
			const listRes = await slackApiCall<ConversationsListResponse>(
				creds,
				"users.conversations",
				{ types: "public_channel,private_channel", exclude_archived: "true", limit: "200" },
				signal,
			);
			const watchedSet = new Set(watched);
			const matchedChannels = (listRes.channels ?? []).filter((ch) => {
				const byName = ch.name !== undefined && watchedSet.has(ch.name.toLowerCase());
				const byId = watchedSet.has(ch.id.toLowerCase());
				return byName || byId;
			});

			await Promise.all(
				matchedChannels.slice(0, 10).map(async (ch) => {
					try {
						const hist = await slackApiCall<HistoryResponse>(
							creds,
							"conversations.history",
							{ channel: ch.id, limit: "8" },
							signal,
						);
						for (const msg of hist.messages ?? []) {
							if (!msg.ts || !msg.user || msg.subtype === "channel_join" || msg.subtype === "channel_leave") {
								continue;
							}
							addCandidate({
								channelId: ch.id,
								channelName: ch.name ?? ch.id,
								channelKind: "channel",
								senderId: msg.user,
								senderFallbackName: "",
								rawText: msg.text ?? "",
								ts: msg.ts,
								permalink: buildSlackWebUrl(identity.teamId, ch.id, msg.ts),
								reason: "channel",
							});
						}
					} catch {
						// Ignore channel history errors for individual channels.
					}
				}),
			);
		} catch {
			// Ignore if channel list scopes are missing.
		}
	}

	// Fetch conversations.info for unique channels (capped at 15 most active) to get exact last_read timestamps.
	const uniqueChannelIds = [...new Set([...candidates.values()].map((c) => c.channelId))].slice(0, 15);
	const channelInfoMap = new Map<string, ConversationInfo>();
	await Promise.all(
		uniqueChannelIds.map(async (channelId) => {
			try {
				const info = await slackApiCall<ConversationInfoResponse>(
					creds,
					"conversations.info",
					{ channel: channelId },
					signal,
				);
				if (info.channel !== undefined) {
					channelInfoMap.set(channelId, info.channel);
				}
			} catch {
				// Graceful fallback when channel info scope isn't granted.
			}
		}),
	);

	// Resolve sender display names and any mentioned user IDs in message texts.
	const userIdsToResolve = new Set<string>();
	for (const candidate of candidates.values()) {
		if (candidate.senderId) userIdsToResolve.add(candidate.senderId);
		const mentionMatches = candidate.rawText.matchAll(/<@([A-Z0-9]+)(?:\|[^>]+)?>/g);
		for (const m of mentionMatches) {
			if (m[1]) userIdsToResolve.add(m[1]);
		}
	}

	const resolvedNames = new Map<string, string>();
	await Promise.all(
		[...userIdsToResolve].slice(0, 30).map(async (uid) => {
			const name = await resolveUserDisplayName(creds, identity.teamId, uid, signal);
			if (name !== undefined) resolvedNames.set(uid, name);
		}),
	);

	const nowMs = Date.now();
	const items: SlackMessageItem[] = [];

	for (const candidate of candidates.values()) {
		const info = channelInfoMap.get(candidate.channelId);
		const unread = isMessageUnread(candidate.ts, info?.last_read, readWatermarks[candidate.channelId], nowMs);
		const senderName =
			resolvedNames.get(candidate.senderId) || candidate.senderFallbackName || candidate.senderId || "Slack user";
		const channelName =
			candidate.channelKind === "dm" ? senderName : info?.name || candidate.channelName || candidate.channelId;
		const text = formatSlackText(candidate.rawText, (uid) => resolvedNames.get(uid));

		items.push({
			id: `${candidate.channelId}:${candidate.ts}`,
			channelId: candidate.channelId,
			channelName,
			channelKind: candidate.channelKind,
			senderId: candidate.senderId,
			senderName,
			text: text || "(attachment or message)",
			ts: candidate.ts,
			sentAt: parseSlackTimestampMs(candidate.ts),
			permalink: candidate.permalink,
			desktopUrl: buildSlackDesktopUrl(identity.teamId, candidate.channelId, candidate.ts),
			unread,
			reason: candidate.reason,
		});
	}

	items.sort((a, b) => {
		if (a.unread !== b.unread) return a.unread ? -1 : 1;
		return b.sentAt - a.sentAt;
	});

	return items.slice(0, MAX_MESSAGES);
}
