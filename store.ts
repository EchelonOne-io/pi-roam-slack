import {
	EpochMs,
	type FacetHost,
	lit,
	method,
	obj,
	type PiRoamPrincipal,
	type Static,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { DEFAULT_SLACK_SETTINGS, PartialSlackSettings, SlackSettings } from "./contract.ts";
import { slackPlugin } from "./plugin.ts";

/** Persisted server-only Slack record (tokens and cookies are never sent to the browser). */
export const SlackRecord = obj({
	token: str(),
	cookie: str(),
	authMode: union([lit("oauth"), lit("session"), lit("")]),
	teamId: str(),
	teamName: str(),
	userId: str(),
	userName: str(),
	settings: SlackSettings,
	readWatermarksJson: str(),
	lastSyncAt: EpochMs,
	lastError: str(),
});
export type SlackRecord = Static<typeof SlackRecord>;

export const INITIAL_SLACK_RECORD: SlackRecord = {
	token: "",
	cookie: "",
	authMode: "",
	teamId: "",
	teamName: "",
	userId: "",
	userName: "",
	settings: DEFAULT_SLACK_SETTINGS,
	readWatermarksJson: "{}",
	lastSyncAt: 0 as EpochMs,
	lastError: "",
};

const SlackRecordDoc = slackPlugin.document("record", {
	schema: SlackRecord,
	version: 1,
	persist: true,
	initial: () => INITIAL_SLACK_RECORD,
	checkpointWhen: () => true,
});

export function parseReadWatermarks(raw: string): Record<string, string> {
	try {
		const parsed = JSON.parse(raw);
		if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return {};
		const out: Record<string, string> = {};
		for (const [k, v] of Object.entries(parsed)) {
			if (typeof v === "string") out[k] = v;
		}
		return out;
	} catch {
		return {};
	}
}

const SaveAuthArgs = obj({
	token: str(),
	cookie: str(),
	authMode: union([lit("oauth"), lit("session"), lit("")]),
	teamId: str(),
	teamName: str(),
	userId: str(),
	userName: str(),
});

const SaveSyncArgs = obj({
	lastSyncAt: EpochMs,
	lastError: str(),
});

const SaveWatermarksArgs = obj({
	readWatermarksJson: str(),
});

export const SlackStore = slackPlugin.local("store", {
	version: 1,
	params: {},
	members: {
		record: SlackRecord,
		saveAuth: method(SaveAuthArgs, SlackRecord),
		clearAuth: method(obj({}), SlackRecord),
		updateSettings: method(PartialSlackSettings, SlackSettings),
		saveSync: method(SaveSyncArgs, SlackRecord),
		saveWatermarks: method(SaveWatermarksArgs, SlackRecord),
	},
});

export function serveSlackStore(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(SlackStore, (_params, self) => {
		const record = self.document(SlackRecordDoc);
		return {
			record,
			saveAuth: (next, ctx) =>
				self.tx(async (tx) => {
					const draft = await tx.draft(record);
					draft.token = next.token;
					draft.cookie = next.cookie;
					draft.authMode = next.authMode;
					draft.teamId = next.teamId;
					draft.teamName = next.teamName;
					draft.userId = next.userId;
					draft.userName = next.userName;
					draft.lastError = "";
					return { ...draft };
				}, ctx),
			clearAuth: (_args, ctx) =>
				self.tx(async (tx) => {
					const draft = await tx.draft(record);
					draft.token = "";
					draft.cookie = "";
					draft.authMode = "";
					draft.teamId = "";
					draft.teamName = "";
					draft.userId = "";
					draft.userName = "";
					draft.lastSyncAt = 0 as EpochMs;
					draft.lastError = "";
					draft.readWatermarksJson = "{}";
					return { ...draft };
				}, ctx),
			updateSettings: (patch, ctx) =>
				self.tx(async (tx) => {
					const draft = await tx.draft(record);
					const next: SlackSettings = {
						...draft.settings,
						...(patch.pollSeconds !== undefined ? { pollSeconds: patch.pollSeconds } : {}),
						...(patch.includeDms !== undefined ? { includeDms: patch.includeDms } : {}),
						...(patch.includeMentions !== undefined ? { includeMentions: patch.includeMentions } : {}),
						...(patch.watchedChannels !== undefined ? { watchedChannels: patch.watchedChannels } : {}),
						...(patch.openInDesktopApp !== undefined ? { openInDesktopApp: patch.openInDesktopApp } : {}),
						...(patch.muted !== undefined ? { muted: patch.muted } : {}),
					};
					draft.settings = next;
					return next;
				}, ctx),
			saveSync: (next, ctx) =>
				self.tx(async (tx) => {
					const draft = await tx.draft(record);
					draft.lastSyncAt = next.lastSyncAt;
					draft.lastError = next.lastError;
					return { ...draft };
				}, ctx),
			saveWatermarks: ({ readWatermarksJson }, ctx) =>
				self.tx(async (tx) => {
					const draft = await tx.draft(record);
					draft.readWatermarksJson = readWatermarksJson;
					return { ...draft };
				}, ctx),
		};
	});
}
