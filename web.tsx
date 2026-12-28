import { Button, ButtonLink, Heading, Popover, Strong, Text } from "@earendil-works/elanor-react";
import { type Context, defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import {
	ChatBubbleIcon,
	CheckIcon,
	Components,
	componentOf,
	ErrorLine,
	OpenInNewIcon,
	pageHold,
	RefreshIcon,
	RowList,
	SettingsIcon,
	SwitchRow,
	useAction,
	useHeld,
	useMessages,
	usePopup,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import {
	MeModalRoute,
	TitleBarItem,
	TitleBarView,
	type TitleBarViewProps,
} from "@earendil-works/pi-roam/v1/web/chrome";
import { useModalRouteHref } from "@earendil-works/pi-roam/v1/web/kit";
import { type PreferenceSectionProps, preferenceSection } from "@earendil-works/pi-roam/v1/web/preferences";
import { Fragment, type MouseEvent, useCallback, useEffect, useMemo, useState } from "react";
import { SlackInbox, type SlackMessageItem } from "./contract.ts";
import { messages } from "./messages.ts";
import styles from "./slack.module.css";
import { SLACK_APP_MANIFEST_JSON } from "./slack-api.ts";

const INBOX_PARAMS = {} as const;
const INBOX_READ = ["status", "settings", "messages"] as const;
const SLACK_ITEM_ID = "brandon.slack.inbox";
const POLL_OPTIONS = [15, 30, 60, 120] as const;

/** Crisp Slack hash icon using currentColor so it adapts to every Pi Roam theme. */
function SlackHashIcon({ className }: { readonly className?: string }) {
	return (
		<svg
			aria-hidden="true"
			className={className ?? styles.slackIcon}
			fill="none"
			stroke="currentColor"
			strokeLinecap="round"
			strokeLinejoin="round"
			strokeWidth="1.9"
			viewBox="0 0 20 20"
		>
			<path d="M7.5 3.5L5.5 16.5" />
			<path d="M14.5 3.5L12.5 16.5" />
			<path d="M3.5 7.5H16.5" />
			<path d="M3.5 12.5H16.5" />
		</svg>
	);
}

function formatRelativeTime(ms: number): string {
	if (!ms) return "";
	const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
	if (diffSec < 60) return "now";
	const diffMin = Math.floor(diffSec / 60);
	if (diffMin < 60) return `${diffMin}m`;
	const diffHr = Math.floor(diffMin / 60);
	if (diffHr < 24) return `${diffHr}h`;
	const diffDay = Math.floor(diffHr / 24);
	return `${diffDay}d`;
}

function SlackMessageRow({
	item,
	openInDesktopApp,
	onOpen,
	onMarkRead,
}: {
	readonly item: SlackMessageItem;
	readonly openInDesktopApp: boolean;
	readonly onOpen: (item: SlackMessageItem) => void;
	readonly onMarkRead: (item: SlackMessageItem) => void;
}) {
	const { t } = useMessages(messages);
	const href = openInDesktopApp ? item.desktopUrl : item.permalink;
	const channelLabel =
		item.channelKind === "dm"
			? t("dmLabel")
			: item.channelKind === "mpim"
				? t("groupDmLabel")
				: `#${item.channelName}`;

	const handleRowClick = (event: MouseEvent<HTMLAnchorElement>) => {
		if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
			return;
		}
		event.preventDefault();
		onOpen(item);
	};

	const handleMarkClick = (event: MouseEvent<HTMLButtonElement>) => {
		event.preventDefault();
		event.stopPropagation();
		onMarkRead(item);
	};

	return (
		<div className={item.unread ? `${styles.messageRow} ${styles.messageRowUnread}` : styles.messageRow}>
			<a
				className={styles.messageLink}
				href={href}
				onClick={handleRowClick}
				rel="noreferrer"
				target={openInDesktopApp ? undefined : "_blank"}
				title={t("openInSlack")}
			>
				<div className={styles.messageMeta}>
					{item.unread ? <span className={styles.unreadDot} /> : null}
					<span className={styles.sender}>{item.senderName}</span>
					<span className={styles.channelPill}>{channelLabel}</span>
					{item.reason === "mention" ? <span className={styles.mentionPill}>{t("mentionBadge")}</span> : null}
					<span className={styles.time}>{formatRelativeTime(item.sentAt)}</span>
				</div>
				<div className={styles.preview}>{item.text}</div>
			</a>
			<div className={styles.rowActions}>
				{item.unread ? (
					<button
						aria-label={t("markRead")}
						className={styles.iconAction}
						onClick={handleMarkClick}
						title={t("markRead")}
						type="button"
					>
						<CheckIcon />
					</button>
				) : null}
			</div>
		</div>
	);
}

function SlackTitleBarHold() {
	const { t } = useMessages(messages);
	const hold = useHeld(SlackInbox, INBOX_PARAMS, INBOX_READ);
	const popup = usePopup();
	const modalHref = useModalRouteHref();
	const settingsHref = modalHref(MeModalRoute, ["slack"]);
	const [filter, setFilter] = useState<"unread" | "all">("unread");
	const refreshAction = useAction();
	const markAction = useAction();
	const openAction = useAction();

	const status = hold.kind === "ready" ? hold.held.data.status : undefined;
	const settings = hold.kind === "ready" ? hold.held.data.settings : undefined;
	const allMessages = hold.kind === "ready" ? hold.held.data.messages : [];

	const unreadCount = status?.unreadCount ?? 0;
	const configured = status?.configured ?? false;
	const muted = settings?.muted ?? false;

	const visibleMessages = useMemo(
		() => (filter === "unread" ? allMessages.filter((m) => m.unread) : allMessages),
		[allMessages, filter],
	);

	// Auto-switch to "Recent" tab when opening the popover with 0 unread messages but recent history exists.
	useEffect(() => {
		if (popup.open && configured && unreadCount === 0 && allMessages.length > 0) {
			setFilter("all");
		} else if (popup.open && unreadCount > 0) {
			setFilter("unread");
		}
	}, [popup.open, configured, unreadCount, allMessages.length]);

	const handleRefresh = useCallback(
		async (ctx: Context) => {
			if (hold.kind !== "ready") return;
			await hold.held.plain.refresh({}, ctx);
		},
		[hold],
	);

	const handleMarkRead = useCallback(
		(item: SlackMessageItem) => {
			if (hold.kind !== "ready" || !item.unread) return;
			markAction.run((ctx) => hold.held.plain.markRead({ channelId: item.channelId, ts: item.ts }, ctx));
		},
		[hold, markAction],
	);

	const handleOpenMessage = useCallback(
		(item: SlackMessageItem) => {
			if (hold.kind !== "ready") return;
			const openInDesktop = settings?.openInDesktopApp ?? true;
			if (item.unread) handleMarkRead(item);
			popup.onOpenChange(false);

			if (openInDesktop) {
				openAction.run(async (ctx) => {
					const res = await hold.held.plain.openMessage({ url: item.desktopUrl }, ctx);
					if (!res.ok) {
						window.open(item.permalink, "_blank", "noopener,noreferrer");
					}
				});
			} else {
				window.open(item.permalink, "_blank", "noopener,noreferrer");
			}
		},
		[hold, settings?.openInDesktopApp, handleMarkRead, popup, openAction],
	);

	const handleMarkAllRead = useCallback(() => {
		if (hold.kind !== "ready") return;
		markAction.run((ctx) => hold.held.plain.markAllRead({}, ctx));
	}, [hold, markAction]);

	const handleToggleMute = useCallback(() => {
		if (hold.kind !== "ready" || settings === undefined) return;
		markAction.run((ctx) => hold.held.plain.updateSettings({ muted: !settings.muted }, ctx));
	}, [hold, settings, markAction]);

	const triggerClasses = [
		styles.trigger,
		unreadCount > 0 ? styles.triggerHasUnread : "",
		muted ? styles.triggerMuted : "",
	]
		.filter(Boolean)
		.join(" ");

	const triggerLabel = configured ? t("triggerLabel", unreadCount) : t("triggerUnconfigured");

	return (
		<TitleBarItem id={SLACK_ITEM_ID}>
			<Popover.Root {...popup}>
				<Popover.Trigger
					render={
						<button aria-label={triggerLabel} className={triggerClasses} title={triggerLabel} type="button" />
					}
				>
					<SlackHashIcon />
					{unreadCount > 0 ? (
						<span className={styles.badge}>{unreadCount > 99 ? "99+" : unreadCount}</span>
					) : !configured ? (
						<span className={styles.unconfiguredDot} />
					) : null}
				</Popover.Trigger>
				<Popover.Portal>
					<Popover.Positioner align="end" sideOffset={6}>
						<Popover.Popup aria-label={t("popoverTitle")} className={styles.popover}>
							<div className={styles.popoverHeader}>
								<div className={styles.popoverTitleGroup}>
									<SlackHashIcon />
									<span className={styles.popoverTitle}>{t("popoverTitle")}</span>
									{status?.teamName ? <span className={styles.workspaceTag}>{status.teamName}</span> : null}
								</div>
								<div className={styles.headerActions}>
									{configured ? (
										<button
											aria-label={t("refresh")}
											className={styles.iconAction}
											disabled={status?.busy || refreshAction.pending}
											onClick={() => refreshAction.run(handleRefresh)}
											title={status?.busy ? t("refreshing") : t("refresh")}
											type="button"
										>
											<RefreshIcon />
										</button>
									) : null}
									<a
										aria-label={t("openSettings")}
										className={styles.iconAction}
										href={settingsHref}
										onClick={() => popup.onOpenChange(false)}
										title={t("openSettings")}
									>
										<SettingsIcon />
									</a>
								</div>
							</div>

							{status?.lastError ? <div className={styles.errorBanner}>{status.lastError}</div> : null}

							{!configured ? (
								<div className={styles.emptyState}>
									<Strong>{t("notConnectedTitle")}</Strong>
									<Text>{t("notConnectedBody")}</Text>
									<ButtonLink
										density="compact"
										hierarchy="primary"
										href={settingsHref}
										onClick={() => popup.onOpenChange(false)}
									>
										{t("connectButton")}
									</ButtonLink>
								</div>
							) : (
								<>
									<div className={styles.filterBar}>
										<div className={styles.filterTabs}>
											<button
												className={
													filter === "unread"
														? `${styles.filterTab} ${styles.filterTabActive}`
														: styles.filterTab
												}
												onClick={() => setFilter("unread")}
												type="button"
											>
												{t("filterUnread", unreadCount)}
											</button>
											<button
												className={
													filter === "all"
														? `${styles.filterTab} ${styles.filterTabActive}`
														: styles.filterTab
												}
												onClick={() => setFilter("all")}
												type="button"
											>
												{t("filterAll")}
											</button>
										</div>
										{unreadCount > 0 ? (
											<button className={styles.markAllBtn} onClick={handleMarkAllRead} type="button">
												{t("markAllRead")}
											</button>
										) : null}
									</div>

									<div className={styles.list}>
										{visibleMessages.length === 0 ? (
											<div className={styles.emptyState}>
												<Text>{filter === "unread" ? t("emptyUnread") : t("emptyRecent")}</Text>
											</div>
										) : (
											visibleMessages.map((item) => (
												<SlackMessageRow
													item={item}
													key={item.id}
													onMarkRead={handleMarkRead}
													onOpen={handleOpenMessage}
													openInDesktopApp={settings?.openInDesktopApp ?? true}
												/>
											))
										)}
									</div>

									<div className={styles.popoverFooter}>
										<span>
											{status?.lastSyncAt
												? t("lastChecked", formatRelativeTime(status.lastSyncAt))
												: t("refreshing")}
										</span>
										<button className={styles.markAllBtn} onClick={handleToggleMute} type="button">
											{muted ? `${t("mutedBadge")} · Unmute` : "Mute"}
										</button>
									</div>
								</>
							)}
						</Popover.Popup>
					</Popover.Positioner>
				</Popover.Portal>
			</Popover.Root>
		</TitleBarItem>
	);
}

/** Places Slack and any `*.top-right` plugin items immediately to the left of the user's name in the top-right bar. */
function SlackTitleBarView(model: TitleBarViewProps) {
	const { BuiltIn } = model;
	const isTopRight = (id: string | undefined) => id === SLACK_ITEM_ID || (id?.endsWith(".top-right") ?? false);
	const topRightItems = model.items.filter((item) => isTopRight(item.id));
	if (topRightItems.length === 0) return <BuiltIn {...model} />;
	const topRightSet = new Set(topRightItems);
	const remaining = model.items.filter((item) => !topRightSet.has(item));
	return (
		<BuiltIn
			{...model}
			account={
				<>
					{topRightItems.map((item) => (
						<Fragment key={item.id ?? ""}>{item.node}</Fragment>
					))}
					{model.account}
				</>
			}
			items={remaining}
		/>
	);
}

function SlackSettingsSection(_props: PreferenceSectionProps) {
	const { t } = useMessages(messages);
	const hold = useHeld(SlackInbox, INBOX_PARAMS, INBOX_READ);
	const connectAction = useAction();
	const settingAction = useAction();
	const [tokenInput, setTokenInput] = useState("");
	const [cookieInput, setCookieInput] = useState("");
	const [watchedDraft, setWatchedDraft] = useState<string | null>(null);
	const [feedback, setFeedback] = useState<{ readonly ok: boolean; readonly text: string } | null>(null);
	const [copied, setCopied] = useState(false);

	const status = hold.kind === "ready" ? hold.held.data.status : undefined;
	const settings = hold.kind === "ready" ? hold.held.data.settings : undefined;

	const currentWatched = watchedDraft ?? settings?.watchedChannels ?? "";

	const handleConnect = useCallback(
		async (ctx: Context) => {
			if (hold.kind !== "ready") return;
			const res = await hold.held.plain.configure(
				{
					token: tokenInput.trim(),
					...(cookieInput.trim().length > 0 ? { cookie: cookieInput.trim() } : {}),
				},
				ctx,
			);
			setFeedback({ ok: res.ok, text: res.summary });
			if (res.ok) {
				setTokenInput("");
				setCookieInput("");
			}
		},
		[hold, tokenInput, cookieInput],
	);

	const handleDisconnect = useCallback(
		async (ctx: Context) => {
			if (hold.kind !== "ready") return;
			await hold.held.plain.disconnect({}, ctx);
			setFeedback({ ok: true, text: t("disconnected") });
		},
		[hold, t],
	);

	const handleCopyManifest = useCallback(async () => {
		try {
			await navigator.clipboard.writeText(SLACK_APP_MANIFEST_JSON);
			setCopied(true);
			setTimeout(() => setCopied(false), 2000);
		} catch {
			// Ignore clipboard failures in restricted environments.
		}
	}, []);

	if (hold.kind !== "ready" || status === undefined || settings === undefined) {
		return <Text>Loading Slack settings…</Text>;
	}

	return (
		<div className={styles.settingsRoot}>
			<div className={styles.group}>
				<Heading level={3}>Connection</Heading>
				<RowList>
					<ValueRow
						label="Status"
						value={status.configured ? t("connectedAs", status.userName, status.teamName) : t("disconnected")}
					/>
					{status.configured ? (
						<ValueRow
							label="Auth mode"
							value={status.authMode === "session" ? "Session token (xoxc)" : "User OAuth token (xoxp)"}
						/>
					) : null}
					{status.lastSyncAt > 0 ? (
						<ValueRow label="Last checked" value={new Date(status.lastSyncAt).toLocaleTimeString()} />
					) : null}
				</RowList>
				<ErrorLine text={status.lastError || undefined} />
				{status.configured ? (
					<div className={styles.actions}>
						<Button
							density="compact"
							disabled={status.busy || connectAction.pending}
							hierarchy="secondary"
							onClick={() => connectAction.run((ctx) => hold.held.plain.refresh({}, ctx))}
						>
							{status.busy ? t("refreshing") : t("refresh")}
						</Button>
						<Button
							density="compact"
							disabled={connectAction.pending}
							hierarchy="tertiary"
							onClick={() => connectAction.run(handleDisconnect)}
						>
							{t("disconnect")}
						</Button>
					</div>
				) : null}
			</div>

			<div className={styles.group}>
				<Heading level={3}>{status.configured ? "Replace Slack Token" : "Connect Slack"}</Heading>
				<div className={styles.infoBox}>
					<Strong>Quickest setup (1 minute — Slack App OAuth Token)</Strong>
					<ol className={styles.steps}>
						<li>Click “Copy App Manifest” below, then click “Create Slack App”.</li>
						<li>Choose “From a manifest”, pick your workspace, paste the JSON, and click Create.</li>
						<li>Click “Install to Workspace”, then copy the User OAuth Token (starts with xoxp-).</li>
					</ol>
					<div className={styles.actions}>
						<Button density="compact" hierarchy="secondary" onClick={() => void handleCopyManifest()}>
							{copied ? t("copiedManifest") : t("copyManifest")}
						</Button>
						<ButtonLink
							density="compact"
							hierarchy="tertiary"
							href="https://api.slack.com/apps?new_app=1"
							iconEnd={<OpenInNewIcon />}
							rel="noreferrer"
							target="_blank"
						>
							{t("openSlackApps")}
						</ButtonLink>
					</div>
				</div>

				<div className={styles.field}>
					<label className={styles.fieldLabel} htmlFor="slack-token-input">
						{t("tokenLabel")}
					</label>
					<input
						autoComplete="off"
						className={styles.input}
						id="slack-token-input"
						onChange={(e) => setTokenInput(e.target.value)}
						placeholder={t("tokenPlaceholder")}
						type="password"
						value={tokenInput}
					/>
				</div>

				{tokenInput.trim().startsWith("xoxc-") || cookieInput.length > 0 ? (
					<div className={styles.field}>
						<label className={styles.fieldLabel} htmlFor="slack-cookie-input">
							{t("cookieLabel")}
						</label>
						<input
							autoComplete="off"
							className={styles.input}
							id="slack-cookie-input"
							onChange={(e) => setCookieInput(e.target.value)}
							placeholder={t("cookiePlaceholder")}
							type="password"
							value={cookieInput}
						/>
					</div>
				) : null}

				<div className={styles.actions}>
					<Button
						density="compact"
						disabled={tokenInput.trim().length === 0 || connectAction.pending}
						hierarchy="primary"
						onClick={() => connectAction.run(handleConnect)}
					>
						{t("saveToken")}
					</Button>
					{feedback ? (
						<span className={feedback.ok ? styles.statusOk : styles.statusErr}>{feedback.text}</span>
					) : null}
				</div>
			</div>

			<div className={styles.group}>
				<Heading level={3}>Notifications & Filters</Heading>
				<RowList>
					<SwitchRow
						checked={settings.includeDms}
						label={t("includeDmsLabel")}
						onChange={(checked) =>
							settingAction.run((ctx) => hold.held.plain.updateSettings({ includeDms: checked }, ctx))
						}
					/>
					<SwitchRow
						checked={settings.includeMentions}
						label={t("includeMentionsLabel")}
						onChange={(checked) =>
							settingAction.run((ctx) => hold.held.plain.updateSettings({ includeMentions: checked }, ctx))
						}
					/>
					<SwitchRow
						checked={settings.openInDesktopApp}
						label={t("openInDesktopLabel")}
						onChange={(checked) =>
							settingAction.run((ctx) => hold.held.plain.updateSettings({ openInDesktopApp: checked }, ctx))
						}
					/>
					<SwitchRow
						checked={settings.muted}
						label={t("mutedLabel")}
						onChange={(checked) =>
							settingAction.run((ctx) => hold.held.plain.updateSettings({ muted: checked }, ctx))
						}
					/>
				</RowList>

				<div className={styles.field}>
					<label className={styles.fieldLabel} htmlFor="slack-watched-channels">
						{t("watchedChannelsLabel")}
					</label>
					<div className={styles.actions}>
						<input
							className={styles.input}
							id="slack-watched-channels"
							onChange={(e) => setWatchedDraft(e.target.value)}
							placeholder={t("watchedChannelsPlaceholder")}
							style={{ flex: "1 1 220px" }}
							type="text"
							value={currentWatched}
						/>
						<Button
							density="compact"
							disabled={watchedDraft === null || settingAction.pending}
							hierarchy="secondary"
							onClick={() => {
								const next = currentWatched.trim();
								setWatchedDraft(null);
								settingAction.run((ctx) => hold.held.plain.updateSettings({ watchedChannels: next }, ctx));
							}}
						>
							{t("saveFilters")}
						</Button>
					</div>
				</div>

				<div className={styles.field}>
					<span className={styles.fieldLabel}>{t("pollIntervalLabel")}</span>
					<div className={styles.intervalRow}>
						{POLL_OPTIONS.map((sec) => (
							<Button
								density="compact"
								hierarchy={settings.pollSeconds === sec ? "primary" : "secondary"}
								key={sec}
								onClick={() =>
									settingAction.run((ctx) => hold.held.plain.updateSettings({ pollSeconds: sec }, ctx))
								}
							>
								{sec < 60 ? `${sec}s` : `${sec / 60}m`}
							</Button>
						))}
					</div>
				</div>
			</div>
		</div>
	);
}

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	pageHold(self, SlackTitleBarHold);
	self.contribute(Components, [componentOf(TitleBarView, SlackTitleBarView, { replaces: true })]);
	preferenceSection(self, {
		name: "slack",
		title: messages.message("sectionTitle"),
		icon: ChatBubbleIcon,
		component: SlackSettingsSection,
	});
});
