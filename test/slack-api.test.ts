import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	buildSlackDesktopUrl,
	buildSlackWebUrl,
	compareSlackTs,
	detectAuthMode,
	formatSlackText,
	isAllowedSlackUrl,
	isMessageUnread,
	normalizeCookieHeader,
	parseSlackTimestampMs,
	parseWatchedChannels,
} from "../slack-api.ts";

describe("slack-api helpers", () => {
	it("formats Slack mrkdwn mentions, channels, links, and entities", () => {
		const users = new Map([["U123", "Sarah"]]);
		const formatted = formatSlackText(
			"Hey <@U123>, check <#C999|deployments> &amp; <https://example.com/pr/1|PR #1> <!here>",
			(id) => users.get(id),
		);
		assert.equal(formatted, "Hey @Sarah, check #deployments & PR #1 @here");
	});

	it("builds desktop and web Slack deep links", () => {
		assert.equal(
			buildSlackDesktopUrl("T123", "C456", "1700000000.000100"),
			"slack://channel?team=T123&id=C456&message=1700000000.000100",
		);
		assert.equal(
			buildSlackWebUrl("T123", "C456", "1700000000.000100"),
			"https://app.slack.com/client/T123/C456/thread/C456-1700000000.000100",
		);
	});

	it("detects auth mode and normalizes session cookies", () => {
		assert.equal(detectAuthMode("xoxp-123"), "oauth");
		assert.equal(detectAuthMode("xoxc-456"), "session");
		assert.equal(normalizeCookieHeader("xoxd-abc"), "d=xoxd-abc");
		assert.equal(normalizeCookieHeader("d=xoxd-abc"), "d=xoxd-abc");
		assert.equal(normalizeCookieHeader("   "), undefined);
	});

	it("computes unread status from Slack last_read and local watermarks", () => {
		const now = 1_700_000_500_000;
		assert.equal(isMessageUnread("1700000100.000000", "1700000050.000000", undefined, now), true);
		assert.equal(isMessageUnread("1700000050.000000", "1700000050.000000", undefined, now), false);
		assert.equal(isMessageUnread("1700000100.000000", "1700000050.000000", "1700000100.000000", now), false);
		assert.equal(compareSlackTs("1700000100.000200", "1700000100.000100") > 0, true);
		assert.equal(parseSlackTimestampMs("1700000000.500"), 1_700_000_000_500);
	});

	it("parses comma and newline separated watched channels", () => {
		assert.deepEqual(parseWatchedChannels("#eng-alerts, general\n#Deploy"), ["eng-alerts", "general", "deploy"]);
	});

	it("validates allowed Slack deep links and web URLs", () => {
		assert.equal(isAllowedSlackUrl("slack://channel?team=T123&id=C456&message=1700000000.000100"), true);
		assert.equal(isAllowedSlackUrl("https://app.slack.com/client/T123/C456"), true);
		assert.equal(isAllowedSlackUrl("https://myteam.slack.com/archives/C456/p1700000000000100"), true);
		assert.equal(isAllowedSlackUrl("https://evil.example.com/archives/C456"), false);
		assert.equal(isAllowedSlackUrl("javascript:alert(1)"), false);
		assert.equal(isAllowedSlackUrl("file:///etc/passwd"), false);
	});
});
