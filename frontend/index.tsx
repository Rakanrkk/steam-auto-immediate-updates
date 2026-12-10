import { ButtonItem, definePlugin, Field, ToggleField } from 'millennium';
import { useEffect, useState } from 'react';

declare const SteamClient: {
	User: {
		RegisterForLoginStateChange(cb: (accountName: string, state: number) => void): { unregister(): void };
		RegisterForCurrentUserChanges(cb: (user: { strSteamID?: string }) => void): void;
	};
	InstallFolder: {
		GetInstallFolders(): Promise<Array<{ vecApps: Array<{ nAppID: number }> }>>;
		RegisterForInstallFolderChanges(cb: () => void): { unregister(): void };
	};
	Apps: {
		RegisterForAppDetails(
			appid: number,
			cb: (details: {
				unAppID: number;
				strDisplayName?: string;
				bHasAnyLocalContent?: boolean;
				bIsThirdPartyUpdater?: boolean;
				eAutoUpdateValue?: number;
			}) => void
		): { unregister(): void };
		SetAppAutoUpdateBehavior(appid: number, behavior: number): void;
	};
};

interface PluginConfig {
	enabled: boolean;
	overrideSteamDecide: boolean;
}

interface ScanStatus {
	scanning: boolean;
	totalApps: number;
	updatedCount: number;
	lastRun: string;
	lastError?: string;
}

const isZh = typeof navigator !== 'undefined' && navigator.language?.toLowerCase().startsWith('zh');

const t = isZh
	? {
			waitingLogin: '等待账号登录',
			waitingLoginHint: '等待账号登录（登录后将自动扫描）',
			scanning: '正在扫描已安装游戏…',
			scanError: (msg: string) => `扫描出错：${msg}`,
			scanSummary: (total: number, updated: number, lastRun: string) =>
				`已扫描 ${total} 项，本次切换 ${updated} 项（上次：${lastRun}）`,
			enableLabel: '启用自动设为立即下载更新',
			enableDesc:
				'在 Steam 登录后及安装新游戏时，自动将“使用全局设置”的游戏切换为“立即下载更新”（保留“仅启动时更新”的例外）。',
			overrideLabel: '同时覆盖“由 Steam 决定”',
			overrideDesc:
				'开启后，除“使用全局设置”外，还会把单游戏手动设为“由 Steam 决定何时更新”的游戏一并切换为“立即下载更新”。',
			scanBtnLabel: '立即全库扫描一次',
			scanBtnBusy: '扫描中…',
			scanBtnIdle: '立即扫描',
			statusLabel: '状态',
		}
	: {
			waitingLogin: 'Waiting for login',
			waitingLoginHint: 'Waiting for account login (will scan automatically)',
			scanning: 'Scanning installed apps…',
			scanError: (msg: string) => `Scan error: ${msg}`,
			scanSummary: (total: number, updated: number, lastRun: string) =>
				`Scanned ${total} apps, switched ${updated} (last: ${lastRun})`,
			enableLabel: 'Auto-set Immediately download updates',
			enableDesc:
				'After login and when new games are installed, switches apps using the global setting to Immediately download updates (preserves "Only update on launch").',
			overrideLabel: 'Also override "Let Steam decide"',
			overrideDesc:
				'When enabled, also switches apps manually set to "Let Steam decide when to update" to Immediately download updates.',
			scanBtnLabel: 'Scan library now',
			scanBtnBusy: 'Scanning…',
			scanBtnIdle: 'Scan now',
			statusLabel: 'Status',
		};

const STORAGE_KEY = 'auto_immediate_updates_v1';

function loadConfig(): PluginConfig {
	try {
		const raw = localStorage.getItem(STORAGE_KEY);
		if (raw) {
			const parsed = JSON.parse(raw);
			return {
				enabled: parsed.enabled !== false,
				overrideSteamDecide: Boolean(parsed.overrideSteamDecide),
			};
		}
	} catch {
		// ignore
	}
	return { enabled: true, overrideSteamDecide: false };
}

function saveConfig(cfg: PluginConfig) {
	try {
		localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
	} catch {
		// ignore
	}
}

let isLoggedIn = false;
let debounceTimer: number | undefined;
let currentConfig: PluginConfig = loadConfig();
let currentStatus: ScanStatus = {
	scanning: false,
	totalApps: 0,
	updatedCount: 0,
	lastRun: t.waitingLogin,
};
const statusListeners = new Set<(s: ScanStatus) => void>();

function setStatus(next: ScanStatus) {
	currentStatus = next;
	statusListeners.forEach((fn) => fn(next));
}

function scheduleScan(delayMs = 2000) {
	if (!isLoggedIn || !currentConfig.enabled) return;
	if (debounceTimer !== undefined) window.clearTimeout(debounceTimer);
	debounceTimer = window.setTimeout(() => {
		scanAllInstalledApps();
	}, delayMs);
}

function enforceApp(appid: number, cfg: PluginConfig): Promise<boolean> {
	return new Promise((resolve) => {
		let settled = false;
		let handle: { unregister(): void } | undefined;

		const timer = window.setTimeout(() => {
			if (!settled) {
				settled = true;
				try {
					handle?.unregister();
				} catch {
					// ignore
				}
				resolve(false);
			}
		}, 5000);

		try {
			handle = SteamClient.Apps.RegisterForAppDetails(appid, (details) => {
				if (settled || !details) return;
				settled = true;
				window.clearTimeout(timer);
				try {
					handle?.unregister();
				} catch {
					// ignore
				}

				if (!details.bHasAnyLocalContent || details.bIsThirdPartyUpdater) {
					resolve(false);
					return;
				}

				const val = details.eAutoUpdateValue;
				const shouldUpdate = val === 0 || (cfg.overrideSteamDecide && val === 3);
				if (shouldUpdate) {
					SteamClient.Apps.SetAppAutoUpdateBehavior(appid, 2);
					resolve(true);
				} else {
					resolve(false);
				}
			});
		} catch {
			if (!settled) {
				settled = true;
				window.clearTimeout(timer);
				resolve(false);
			}
		}
	});
}

async function scanAllInstalledApps(): Promise<void> {
	if (!isLoggedIn) {
		setStatus({ ...currentStatus, scanning: false, lastRun: t.waitingLogin });
		return;
	}
	if (!currentConfig.enabled || currentStatus.scanning) return;

	setStatus({ ...currentStatus, scanning: true, lastError: undefined });
	try {
		const folders = await SteamClient.InstallFolder.GetInstallFolders();
		const appIds = new Set<number>();
		for (const folder of folders || []) {
			for (const app of folder.vecApps || []) {
				if (typeof app?.nAppID === 'number' && app.nAppID > 0) {
					appIds.add(app.nAppID);
				}
			}
		}

		const list = Array.from(appIds);
		let updated = 0;
		const concurrency = 8;

		for (let i = 0; i < list.length; i += concurrency) {
			const batch = list.slice(i, i + concurrency);
			const results = await Promise.all(batch.map((id) => enforceApp(id, currentConfig)));
			for (const changed of results) {
				if (changed) updated++;
			}
		}

		const now = new Date().toLocaleTimeString();
		console.log(`[auto-immediate-updates] Scanned ${list.length} apps, switched ${updated} to immediate update.`);
		setStatus({
			scanning: false,
			totalApps: list.length,
			updatedCount: updated,
			lastRun: now,
		});
	} catch (err) {
		const msg = err instanceof Error ? err.message : String(err);
		console.error('[auto-immediate-updates] Scan failed:', msg);
		setStatus({
			...currentStatus,
			scanning: false,
			lastError: msg,
		});
	}
}

async function waitForSteamClientReady(timeoutMs = 30000, isDisposed?: () => boolean): Promise<boolean> {
	const start = Date.now();
	while (Date.now() - start < timeoutMs) {
		if (isDisposed?.()) return false;
		if (
			typeof SteamClient !== 'undefined' &&
			SteamClient?.User?.RegisterForLoginStateChange &&
			SteamClient?.User?.RegisterForCurrentUserChanges &&
			SteamClient?.InstallFolder?.GetInstallFolders &&
			SteamClient?.Apps?.RegisterForAppDetails &&
			SteamClient?.Apps?.SetAppAutoUpdateBehavior
		) {
			return true;
		}
		await new Promise((r) => setTimeout(r, 500));
	}
	return false;
}

function initializePlugin(): () => void {
	let disposed = false;
	let loginHandle: { unregister(): void } | undefined;
	let folderHandle: { unregister(): void } | undefined;

	waitForSteamClientReady(30000, () => disposed).then((ready) => {
		if (!ready || disposed) {
			if (!disposed) {
				console.warn('[auto-immediate-updates] SteamClient APIs did not become ready in time.');
			}
			return;
		}

		loginHandle = SteamClient.User.RegisterForLoginStateChange((_accountName, state) => {
			if (disposed) return;
			const logged = state === 7;
			isLoggedIn = logged;
			if (logged) {
				scheduleScan(2000);
			}
		});

		SteamClient.User.RegisterForCurrentUserChanges((user) => {
			if (disposed) return;
			const logged = Boolean(user?.strSteamID && user.strSteamID !== '0');
			if (logged && !isLoggedIn) {
				isLoggedIn = true;
				scheduleScan(2000);
			} else if (!logged) {
				isLoggedIn = false;
			}
		});

		folderHandle = SteamClient.InstallFolder.RegisterForInstallFolderChanges(() => {
			if (disposed) return;
			if (isLoggedIn && currentConfig.enabled) {
				scheduleScan(2000);
			}
		});
	});

	return () => {
		disposed = true;
		if (debounceTimer !== undefined) {
			window.clearTimeout(debounceTimer);
			debounceTimer = undefined;
		}
		try {
			loginHandle?.unregister();
		} catch {
			// ignore
		}
		try {
			folderHandle?.unregister();
		} catch {
			// ignore
		}
	};
}

const PluginIcon = () => (
	<svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true">
		<path d="M8 1a.75.75 0 0 1 .75.75v6.69l2.22-2.22a.75.75 0 1 1 1.06 1.06l-3.5 3.5a.75.75 0 0 1-1.06 0l-3.5-3.5a.75.75 0 0 1 1.06-1.06l2.22 2.22V1.75A.75.75 0 0 1 8 1Zm-5.25 11.5a.75.75 0 0 1 .75-.75h9a.75.75 0 0 1 0 1.5h-9a.75.75 0 0 1-.75-.75Z" />
	</svg>
);

const SettingsContent = () => {
	const [cfg, setCfg] = useState<PluginConfig>(currentConfig);
	const [status, setLocalStatus] = useState<ScanStatus>(currentStatus);

	useEffect(() => {
		const listener = (s: ScanStatus) => setLocalStatus(s);
		statusListeners.add(listener);
		return () => {
			statusListeners.delete(listener);
		};
	}, []);

	const updateCfg = (patch: Partial<PluginConfig>) => {
		const next = { ...cfg, ...patch };
		currentConfig = next;
		saveConfig(next);
		setCfg(next);
	};

	const statusText = status.scanning
		? t.scanning
		: status.lastError
			? t.scanError(status.lastError)
			: !isLoggedIn && status.lastRun === t.waitingLogin
				? t.waitingLoginHint
				: t.scanSummary(status.totalApps, status.updatedCount, status.lastRun);

	return (
		<>
			<ToggleField
				label={t.enableLabel}
				description={t.enableDesc}
				checked={cfg.enabled}
				onChange={(val) => {
					updateCfg({ enabled: val });
					if (val && isLoggedIn) scanAllInstalledApps();
				}}
			/>
			<ToggleField
				label={t.overrideLabel}
				description={t.overrideDesc}
				checked={cfg.overrideSteamDecide}
				onChange={(val) => updateCfg({ overrideSteamDecide: val })}
			/>
			<ButtonItem
				label={t.scanBtnLabel}
				description={statusText}
				disabled={status.scanning}
				onClick={() => scanAllInstalledApps()}
			>
				{status.scanning ? t.scanBtnBusy : t.scanBtnIdle}
			</ButtonItem>
			<Field label={t.statusLabel} description={statusText} />
		</>
	);
};

export default definePlugin(() => {
	const onDismount = initializePlugin();

	return {
		title: 'Auto Immediate Updates',
		icon: <PluginIcon />,
		content: <SettingsContent />,
		onDismount,
	};
});
