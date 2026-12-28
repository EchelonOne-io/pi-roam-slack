import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { type Ctx, defineFacet, epochNow, type PiRoamPrincipal, sleep } from "@earendil-works/pi-roam/v1";
import { admitOwner } from "@earendil-works/pi-roam/v1/server";
import { SlackInbox, type SlackMessageItem, type SlackStatus } from "./contract.ts";
import {
	compareSlackTs,
	fetchSlackInbox,
	isAllowedSlackUrl,
	markSlackChannelRead,
	testSlackAuth,
} from "./slack-api.ts";
import { parseReadWatermarks, SlackStore, serveSlackStore } from "./store.ts";

const execFileAsync = promisify(execFile);

async function openSlackUrlLocally(url: string, platform: NodeJS.Platform = process.platform): Promise<void> {
	if (!isAllowedSlackUrl(url)) {
		throw new Error(`Refusing to open non-Slack URL: ${url}`);
	}
	if (platform === "darwin") {
		await execFileAsync("open", [url]);
		return;
	}
	if (platform === "linux") {
		await execFileAsync("xdg-open", [url]);
		return;
	}
	if (platform === "win32") {
		await execFileAsync("cmd", ["/c", "start", "", url]);
		return;
	}
	throw new Error(`Unsupported platform for local launch: ${platform}`);
}

export default defineFacet((host) => {
	serveSlackStore(host);

	host.serve(
		SlackInbox,
		(_params, _principal, _admitted, self) => {
			const store = self.get(SlackStore, {});
			const busy = self.writable(false);
			const rawMessages = self.writable<SlackMessageItem[]>([]);
			const messages = self.derive([rawMessages], ([items]) => items);

			const status = self.derive(
				[store.record, busy, rawMessages],
				([rec, isBusy, items]): SlackStatus => ({
					configured: rec.token.length > 0,
					authMode: rec.authMode,
					teamId: rec.teamId,
					teamName: rec.teamName,
					userId: rec.userId,
					userName: rec.userName,
					lastSyncAt: rec.lastSyncAt,
					lastError: rec.lastError,
					busy: isBusy,
					unreadCount: rec.settings.muted ? 0 : items.filter((item) => item.unread).length,
				}),
			);

			const settings = self.derive([store.record], ([rec]) => rec.settings);

			const runRefresh = async (ctx: Ctx<PiRoamPrincipal>): Promise<SlackStatus> => {
				const rec = store.record.value;
				if (rec.token.length === 0) {
					rawMessages.set([]);
					return status.value;
				}
				if (busy.value) return status.value;
				busy.set(true);
				try {
					const watermarks = parseReadWatermarks(rec.readWatermarksJson);
					const items = await fetchSlackInbox(
						{ token: rec.token, cookie: rec.cookie },
						{
							teamId: rec.teamId,
							teamName: rec.teamName,
							userId: rec.userId,
							userName: rec.userName,
							authMode: rec.authMode === "session" ? "session" : "oauth",
						},
						rec.settings,
						watermarks,
						ctx.abortSignal,
					);
					rawMessages.set(items);
					await store.saveSync({ lastSyncAt: epochNow(), lastError: "" }, ctx);
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					await store.saveSync({ lastSyncAt: rec.lastSyncAt, lastError: message }, ctx);
				} finally {
					busy.set(false);
				}
				return status.value;
			};

			// Background polling loop tied to the remote object's live lifecycle.
			self.onLive((liveCtx) => {
				void (async () => {
					// Initial quick poll shortly after startup if configured.
					if (store.record.value.token.length > 0) {
						try {
							await runRefresh(liveCtx);
						} catch {
							// Error recorded in store.record.lastError.
						}
					}
					while (!liveCtx.abortSignal?.aborted) {
						const pollMs = Math.max(10, store.record.value.settings.pollSeconds) * 1000;
						try {
							await sleep(pollMs, liveCtx);
						} catch {
							break;
						}
						const rec = store.record.value;
						if (rec.token.length === 0 || rec.settings.muted || busy.value) continue;
						try {
							await runRefresh(liveCtx);
						} catch {
							// Error recorded in store.record.lastError.
						}
					}
				})();
			});

			return {
				status,
				settings,
				messages,
				configure: async ({ token, cookie }, ctx) => {
					const trimmedToken = token.trim();
					const trimmedCookie = cookie?.trim() ?? "";
					try {
						const identity = await testSlackAuth({ token: trimmedToken, cookie: trimmedCookie }, ctx.abortSignal);
						await store.saveAuth(
							{
								token: trimmedToken,
								cookie: trimmedCookie,
								authMode: identity.authMode,
								teamId: identity.teamId,
								teamName: identity.teamName,
								userId: identity.userId,
								userName: identity.userName,
							},
							ctx,
						);
						await runRefresh(ctx);
						return {
							ok: true,
							summary: `Connected as @${identity.userName} in ${identity.teamName}`,
							teamName: identity.teamName,
							userName: identity.userName,
						};
					} catch (error) {
						const message = error instanceof Error ? error.message : String(error);
						return {
							ok: false,
							summary: message,
							teamName: "",
							userName: "",
						};
					}
				},
				disconnect: async (_args, ctx) => {
					await store.clearAuth({}, ctx);
					rawMessages.set([]);
					return status.value;
				},
				updateSettings: async (patch, ctx) => {
					const next = await store.updateSettings(patch, ctx);
					if (store.record.value.token.length > 0) {
						void runRefresh(ctx);
					}
					return next;
				},
				refresh: (_args, ctx) => runRefresh(ctx),
				markRead: async ({ channelId, ts }, ctx) => {
					const rec = store.record.value;
					const watermarks = parseReadWatermarks(rec.readWatermarksJson);
					const existing = watermarks[channelId];
					if (existing === undefined || compareSlackTs(ts, existing) > 0) {
						watermarks[channelId] = ts;
						await store.saveWatermarks({ readWatermarksJson: JSON.stringify(watermarks) }, ctx);
					}
					// Update local message list immediately for snappy UI feedback.
					rawMessages.set(
						rawMessages.value.map((item) =>
							item.channelId === channelId && compareSlackTs(item.ts, ts) <= 0
								? { ...item, unread: false }
								: item,
						),
					);
					if (rec.token.length > 0) {
						await markSlackChannelRead({ token: rec.token, cookie: rec.cookie }, channelId, ts, ctx.abortSignal);
					}
					return status.value;
				},
				markAllRead: async (_args, ctx) => {
					const rec = store.record.value;
					const watermarks = parseReadWatermarks(rec.readWatermarksJson);
					const latestByChannel = new Map<string, string>();
					for (const item of rawMessages.value) {
						if (!item.unread) continue;
						const prev = latestByChannel.get(item.channelId);
						if (prev === undefined || compareSlackTs(item.ts, prev) > 0) {
							latestByChannel.set(item.channelId, item.ts);
						}
					}
					for (const [channelId, ts] of latestByChannel) {
						const prev = watermarks[channelId];
						if (prev === undefined || compareSlackTs(ts, prev) > 0) {
							watermarks[channelId] = ts;
						}
					}
					await store.saveWatermarks({ readWatermarksJson: JSON.stringify(watermarks) }, ctx);
					rawMessages.set(rawMessages.value.map((item) => ({ ...item, unread: false })));
					if (rec.token.length > 0 && latestByChannel.size > 0) {
						await Promise.all(
							[...latestByChannel.entries()].map(([channelId, ts]) =>
								markSlackChannelRead({ token: rec.token, cookie: rec.cookie }, channelId, ts, ctx.abortSignal),
							),
						);
					}
					return status.value;
				},
				openMessage: async ({ url }) => {
					const trimmed = url.trim();
					if (!isAllowedSlackUrl(trimmed)) {
						return { ok: false, error: "Invalid Slack URL." };
					}
					try {
						await openSlackUrlLocally(trimmed);
						return { ok: true };
					} catch (error) {
						const message = error instanceof Error ? error.message : String(error);
						return { ok: false, error: message };
					}
				},
			};
		},
		{ admit: admitOwner },
	);
});
