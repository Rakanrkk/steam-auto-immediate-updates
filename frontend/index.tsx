import { pluginConfig, ButtonItem, definePlugin, Field, ToggleField } from 'millennium';
import { useEffect, useState } from 'react';

declare const SteamClient: {
	User: {
		RegisterForLoginStateChange(cb: (accountName: string, state: number) => void): { unregister(): void };
		RegisterForCurrentUserChanges(cb: (user: { strSteamID?: string }) => void): Subscription;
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
	restoring?: boolean;
	empty?: boolean;
	totalApps: number;
	updatedCount: number;
	processed: number;
	failed: number;
	lastRun: string;
	lastError?: string;
}

const isZh = typeof navigator !== 'undefined' && navigator.language?.toLowerCase().startsWith('zh');

const t = isZh
	? {
			idle: '等待扫描',
			empty: '当前账号没有恢复记录，自动扫描设置未变。',
			failed: (n: number) => `，${n} 项读取或写入失败，请重试`,
			waitingLogin: '等待账号登录',
			waitingLoginHint: '等待账号登录（登录后将自动扫描）',
			scanning: '正在扫描已安装游戏…',
			scanError: (msg: string) => `出错：${msg}`,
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
			restore: '恢复之前的设置',
			restoreHint: '有记录时关闭自动扫描，恢复当前账号下由插件改为立即下载且仍保持该设置的已安装游戏。',
			restoring: '正在恢复…',
			restored: (count: number) => `已恢复 ${count} 项，自动扫描已关闭`,
		}
	: {
			idle: 'Waiting for scan',
			empty: 'No saved policies for this account. Automatic scans are unchanged.',
			failed: (n: number) => `. Could not read or update ${n} apps. Please retry.`,
			waitingLogin: 'Waiting for login',
			waitingLoginHint: 'Waiting for account login (will scan automatically)',
			scanning: 'Scanning installed apps…',
			scanError: (msg: string) => `Error: ${msg}`,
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
			restore: 'Restore previous settings',
			restoreHint:
				'If history exists, turns off automatic scans and restores installed games still set to immediate updates by this plugin for this account.',
			restoring: 'Restoring…',
			restored: (count: number) => `Restored ${count} apps. Automatic scans are off.`,
		};

const STORAGE_KEY = 'auto_immediate_updates_v1';
type Originals = Record<string, 0 | 3>;
type Subscription = { unregister(): void };

let currentConfig: PluginConfig = { enabled: false, overrideSteamDecide: false };
let ready = false;
let saving = false;
let account = '';
let generation = 0;
let debounceTimer: number | undefined;
let currentStatus: ScanStatus = {
	scanning: false,
	totalApps: 0,
	updatedCount: 0,
	processed: 0,
	failed: 0,
	lastRun: t.waitingLogin,
};
const statusListeners = new Set<(s: ScanStatus) => void>();

function setStatus(patch: Partial<ScanStatus>) {
	currentStatus = { ...currentStatus, ...patch };
	statusListeners.forEach((fn) => fn(currentStatus));
}

async function saveConfig(next: PluginConfig) {
	await pluginConfig.set('settings', JSON.stringify(next));
	currentConfig = next;
}

async function loadConfig() {
	const raw = (await pluginConfig.getAll<Record<string, string>>())?.settings;
	if (raw != null) {
		const parsed = JSON.parse(raw);
		if (typeof parsed.enabled !== 'boolean' || typeof parsed.overrideSteamDecide !== 'boolean') {
			throw new Error('Invalid plugin settings');
		}
		currentConfig = parsed;
		return;
	}
	let legacy;
	try {
		legacy = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
	} catch {
		legacy = {};
	}
	await saveConfig({ enabled: legacy?.enabled !== false, overrideSteamDecide: legacy?.overrideSteamDecide === true });
}

function scheduleScan(delayMs = 2000) {
	if (!account || !ready || !currentConfig.enabled) return;
	if (debounceTimer !== undefined) window.clearTimeout(debounceTimer);
	debounceTimer = window.setTimeout(() => {
		debounceTimer = undefined;
		if (saving || currentStatus.scanning) scheduleScan();
		else run();
	}, delayMs);
}

function unsubscribe(handle?: Subscription) {
	try {
		handle?.unregister();
	} catch (err) {
		console.warn('[auto-immediate-updates] Unregister failed', err);
	}
}

// A null result means read failure. Undefined means the app is intentionally excluded.
const pending = new Set<() => void>();

function readBehavior(id: number): Promise<number | undefined | null> {
	return new Promise((resolve) => {
		let handle: Subscription | undefined;
		const finish = (value: number | undefined | null) => {
			if (!pending.delete(cancel)) return;
			window.clearTimeout(timer);
			unsubscribe(handle);
			resolve(value);
		};
		const cancel = () => finish(null);
		pending.add(cancel);
		const timer = window.setTimeout(cancel, 5000);
		try {
			handle = SteamClient.Apps.RegisterForAppDetails(id, (details) => {
				if (!details || (details.unAppID && details.unAppID !== id)) return;
				finish(
					details.bHasAnyLocalContent && !details.bIsThirdPartyUpdater ? (details.eAutoUpdateValue ?? null) : undefined
				);
			});
			// Steam can deliver a cached value before returning the handle.
			if (!pending.has(cancel)) unsubscribe(handle);
		} catch {
			cancel();
		}
	});
}

async function run(restore = false) {
	if (!ready || saving || currentStatus.scanning || !account || (!restore && !currentConfig.enabled)) return;
	const session = generation;
	const key = 'originals_' + account;
	setStatus({
		scanning: true,
		restoring: restore,
		empty: false,
		processed: 0,
		totalApps: 0,
		updatedCount: 0,
		failed: 0,
		lastError: undefined,
	});
	try {
		const raw = (await pluginConfig.getAll<Record<string, string>>())?.[key];
		const originals: Originals = JSON.parse(raw ?? '{}');
		if (
			!originals ||
			typeof originals !== 'object' ||
			Array.isArray(originals) ||
			Object.entries(originals).some(([k, v]) => !/^[1-9]\d*$/.test(k) || (v !== 0 && v !== 3))
		) {
			throw new Error('Invalid restore history');
		}
		if (session !== generation) return;
		if (restore && !Object.keys(originals).length) {
			setStatus({ empty: true });
			return;
		}
		if (restore && currentConfig.enabled) {
			saving = true;
			try {
				await saveConfig({ ...currentConfig, enabled: false });
			} finally {
				saving = false;
				setStatus({});
			}
		}
		if (session !== generation) return;
		const folders = await SteamClient.InstallFolder.GetInstallFolders();
		const installed = new Set<number>();
		for (const folder of folders || []) {
			for (const { nAppID } of folder.vecApps || []) {
				if (Number.isSafeInteger(nAppID) && nAppID > 0 && (!restore || nAppID in originals)) installed.add(nAppID);
			}
		}

		const ids = Array.from(installed);
		if (generation !== session) return;
		setStatus({ totalApps: ids.length });
		let updated = 0;
		let failed = 0;
		for (let i = 0; i < ids.length; i += 8) {
			if (generation !== session) return;
			const batch = ids.slice(i, i + 8);
			const values = await Promise.all(batch.map(readBehavior));
			if (generation !== session) return;
			const changes = new Map<number, number>();
			let dirty = false;
			batch.forEach((id, index) => {
				const value = values[index];
				if (value === null) {
					failed++;
				} else if (value === 2) {
					if (restore) changes.set(id, originals[id]);
				} else if (!restore && (value === 0 || (value === 3 && currentConfig.overrideSteamDecide))) {
					originals[id] = value;
					changes.set(id, 2);
					dirty = true;
				} else if ((value === 0 || value === 1 || value === 3) && id in originals) {
					// The user has since chosen a different policy.
					delete originals[id];
					dirty = true;
				}
			});

			// Persist the batch before changing Steam. Keep failed or unreadable entries for retry.
			if (!restore && dirty) await pluginConfig.set(key, JSON.stringify(originals));
			for (const [id, value] of changes) {
				if (generation !== session) return;
				try {
					await SteamClient.Apps.SetAppAutoUpdateBehavior(id, value);
				} catch (err) {
					console.warn('[auto-immediate-updates] Failed to update', id, err);
					failed++;
					continue;
				}
				if (generation !== session) return;
				if (restore) {
					delete originals[id];
					dirty = true;
				}
				updated++;
			}
			if (restore && dirty) await pluginConfig.set(key, JSON.stringify(originals));
			if (generation !== session) return;
			setStatus({ processed: i + batch.length, updatedCount: updated, failed });
		}
		if (generation === session)
			setStatus({ totalApps: ids.length, updatedCount: updated, lastRun: new Date().toLocaleTimeString() });
	} catch (err) {
		if (generation === session) setStatus({ lastError: String(err) });
	} finally {
		if (generation === session) setStatus({ scanning: false });
	}
}

function changeAccount(id: string) {
	if (account === id) return;
	account = id;
	generation++;
	pending.forEach((cancel) => cancel());
	if (debounceTimer !== undefined) window.clearTimeout(debounceTimer);
	debounceTimer = undefined;
	setStatus({
		scanning: false,
		restoring: false,
		failed: 0,
		empty: false,
		lastRun: t.waitingLogin,
		lastError: undefined,
	});
	scheduleScan();
}

async function waitForSteamClientReady(timeoutMs = 30000, isDisposed?: () => boolean): Promise<boolean> {
	const start = Date.now();
	while (Date.now() - start < timeoutMs) {
		if (isDisposed?.()) return false;
		if (
			typeof SteamClient !== 'undefined' &&
			typeof SteamClient?.User?.RegisterForLoginStateChange === 'function' &&
			typeof SteamClient?.User?.RegisterForCurrentUserChanges === 'function' &&
			typeof SteamClient?.InstallFolder?.GetInstallFolders === 'function' &&
			typeof SteamClient?.InstallFolder?.RegisterForInstallFolderChanges === 'function' &&
			typeof SteamClient?.Apps?.RegisterForAppDetails === 'function' &&
			typeof SteamClient?.Apps?.SetAppAutoUpdateBehavior === 'function'
		) {
			return true;
		}
		await new Promise((r) => setTimeout(r, 500));
	}
	return false;
}

function initializePlugin(): () => void {
	let disposed = false;
	const handles: Subscription[] = [];
	async function init() {
		await loadConfig();
		if (disposed) return;
		if (!(await waitForSteamClientReady(30000, () => disposed))) throw new Error('SteamClient unavailable');
		if (disposed) return;
		handles.push(
			SteamClient.User.RegisterForLoginStateChange((_name, state) => {
				if (disposed) return;
				if (state === 7) scheduleScan();
				else changeAccount('');
			})
		);
		handles.push(
			SteamClient.User.RegisterForCurrentUserChanges((user) => {
				if (!disposed) changeAccount(user?.strSteamID && user.strSteamID !== '0' ? user.strSteamID : '');
			})
		);
		handles.push(
			SteamClient.InstallFolder.RegisterForInstallFolderChanges(() => {
				if (!disposed) scheduleScan();
			})
		);
		ready = true;
		setStatus({});
		scheduleScan();
	}
	init().catch((err) => {
		handles.splice(0).forEach(unsubscribe);
		if (!disposed) {
			changeAccount('');
			setStatus({ lastError: String(err) });
		}
	});
	return () => {
		disposed = true;
		ready = false;
		changeAccount('');
		handles.forEach(unsubscribe);
	};
}

const PluginIcon = () => (
	<svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true">
		<path d="M8 1a.75.75 0 0 1 .75.75v6.69l2.22-2.22a.75.75 0 1 1 1.06 1.06l-3.5 3.5a.75.75 0 0 1-1.06 0l-3.5-3.5a.75.75 0 0 1 1.06-1.06l2.22 2.22V1.75A.75.75 0 0 1 8 1Zm-5.25 11.5a.75.75 0 0 1 .75-.75h9a.75.75 0 0 1 0 1.5h-9a.75.75 0 0 1-.75-.75Z" />
	</svg>
);

const SettingsContent = () => {
	const cfg = currentConfig;
	const [status, setLocalStatus] = useState<ScanStatus>(currentStatus);

	useEffect(() => {
		const listener = (s: ScanStatus) => setLocalStatus(s);
		statusListeners.add(listener);
		listener(currentStatus);
		return () => {
			statusListeners.delete(listener);
		};
	}, []);

	const busy = !ready || saving || status.scanning;
	const updateCfg = async (patch: Partial<PluginConfig>) => {
		if (!ready || saving || currentStatus.scanning) return;
		saving = true;
		setStatus({ lastError: undefined, restoring: false, empty: false, failed: 0, lastRun: t.waitingLogin });
		try {
			await saveConfig({ ...currentConfig, ...patch });
			if (patch.enabled && ready) scheduleScan(0);
		} catch (err) {
			setStatus({ lastError: String(err) });
		} finally {
			saving = false;
			setStatus({});
		}
	};

	const summary = status.scanning
		? (status.restoring ? t.restoring : t.scanning) +
			(status.totalApps ? ` ${status.processed}/${status.totalApps}` : '')
		: status.lastError
			? t.scanError(status.lastError)
			: status.empty
				? t.empty
				: status.restoring
					? t.restored(status.updatedCount)
					: status.lastRun === t.waitingLogin
						? account
							? t.idle
							: t.waitingLoginHint
						: t.scanSummary(status.totalApps, status.updatedCount, status.lastRun);

	const statusText = summary + (status.failed ? t.failed(status.failed) : '');

	return (
		<>
			<ToggleField
				label={t.enableLabel}
				description={t.enableDesc}
				disabled={busy}
				checked={cfg.enabled}
				onChange={(val) => {
					updateCfg({ enabled: val });
				}}
			/>
			<ToggleField
				label={t.overrideLabel}
				description={t.overrideDesc}
				disabled={busy}
				checked={cfg.overrideSteamDecide}
				onChange={(val) => updateCfg({ overrideSteamDecide: val })}
			/>
			<ButtonItem label={t.scanBtnLabel} disabled={busy || !account || !cfg.enabled} onClick={() => run()}>
				{status.scanning && !status.restoring ? t.scanBtnBusy : t.scanBtnIdle}
			</ButtonItem>
			<ButtonItem label={t.restore} description={t.restoreHint} disabled={busy || !account} onClick={() => run(true)}>
				{status.scanning && status.restoring ? t.restoring : t.restore}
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
