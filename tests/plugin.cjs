const fs = require('fs'),
	vm = require('vm'),
	assert = require('node:assert/strict'),
	ts = require('node:module');
const src = fs
	.readFileSync('frontend/index.tsx', 'utf8')
	.split('const PluginIcon')[0]
	.replace(/^import .*$/gm, '');
const code =
	ts.stripTypeScriptTypes(src) +
	'\nthis.api={run, initializePlugin, status:()=>currentStatus,config:()=>currentConfig};';
const tick = () => new Promise((r) => setImmediate(r));
(async () => {
	const db = {},
		apps = { 1: 0, 2: 3, 3: 1, 4: 2, 5: 0, 6: 0, 7: 0, 8: 0, 9: 0, 10: 0 };
	const handlers = {},
		active = new Set();
	function reg(k, cb) {
		handlers[k] = cb;
		active.add(cb);
		return {
			unregister() {
				assert(active.delete(cb));
			},
		};
	}
	let fail = false,
		hold = false,
		failWrite = 0,
		failRead = 0;
	const ctx = {
		window: { setTimeout, clearTimeout },
		console,
		localStorage: { getItem: () => JSON.stringify({ enabled: true, overrideSteamDecide: true }) },
		pluginConfig: {
			getAll: async () => ({ ...db }),
			set: async (k, v) => {
				if (fail) throw Error('disk');
				db[k] = v;
			},
		},
		SteamClient: {
			User: {
				RegisterForLoginStateChange: (cb) => reg('login', cb),
				RegisterForCurrentUserChanges: (cb) => reg('user', cb),
			},
			InstallFolder: {
				GetInstallFolders: async () => [{ vecApps: Object.keys(apps).map((n) => ({ nAppID: +n })) }],
				RegisterForInstallFolderChanges: (cb) => reg('folder', cb),
			},
			Apps: {
				RegisterForAppDetails(id, cb) {
					if (id === failRead) throw Error('mock read failure');
					const h = reg(id, cb);
					if (!hold) cb({ bHasAnyLocalContent: true, eAutoUpdateValue: apps[id], bIsThirdPartyUpdater: id === 6 });
					return h;
				},
				SetAppAutoUpdateBehavior(id, v) {
					if (id === failWrite) throw Error('mock write failure');
					if (v === 2) assert.equal(JSON.parse(db.originals_11)[id], apps[id]);
					apps[id] = v;
				},
			},
		},
	};
	async function boot() {
		const c = { ...ctx };
		vm.runInNewContext(code, c);
		const stop = c.api.initializePlugin();
		await tick();
		assert.equal(active.size, 3);
		handlers.user({ strSteamID: '11' });
		return { ...c.api, stop };
	}
	let a = await boot();
	assert.equal(a.config().overrideSteamDecide, true);
	fail = true;
	await a.run();
	assert.match(a.status().lastError, /disk/);
	assert.equal(apps[1], 0);
	fail = false;
	await a.run();
	assert.equal(a.status().updatedCount, 7);
	assert.equal(apps[6], 0);
	assert.equal(apps[3], 1);
	assert.equal(active.size, 3);
	await a.run();
	assert.equal(a.status().updatedCount, 0);
	assert.equal(JSON.parse(db.originals_11)[2], 3);
	handlers.user({ strSteamID: '22' });
	await a.run(true);
	assert.equal(apps[1], 2);
	assert.equal(a.config().enabled, true);
	assert(a.status().empty);
	handlers.user({ strSteamID: '11' });
	apps[5] = 1;
	delete apps[10];
	await a.run(true);
	assert.equal(apps[1], 0);
	assert.equal(apps[2], 3);
	assert.equal(apps[5], 1);
	assert.equal(apps[4], 2);
	assert.deepEqual(JSON.parse(db.originals_11), { 10: 0 });
	a.stop();
	assert.equal(active.size, 0);
	a = await boot();
	assert.equal(a.config().enabled, false);
	apps[10] = 2;
	await a.run(true);
	assert.equal(apps[10], 0);
	a.stop();
	db.settings = '{"enabled":true,"overrideSteamDecide":false}';
	a = await boot();
	await a.run();
	assert.equal(apps[2], 3);
	assert.equal(a.status().processed, 10);
	// Two independent failures must not prevent the rest of the restore.
	failWrite = 1;
	failRead = 7;
	await a.run(true);
	assert.equal(a.status().failed, 2);
	assert.equal(apps[8], 0);
	assert.deepEqual(JSON.parse(db.originals_11), { 1: 0, 7: 0 });
	failWrite = failRead = 0;
	await a.run(true);
	assert.equal(a.status().failed, 0);
	assert.equal(apps[1], 0);
	assert.equal(apps[7], 0);
	a.stop();
	db.settings = JSON.stringify({ enabled: true, overrideSteamDecide: false });
	a = await boot();
	db.originals_11 = '{"2":1}';
	await a.run(true);
	assert.match(a.status().lastError, /Invalid restore history/);
	assert.equal(a.config().enabled, true);
	db.originals_11 = '{}';
	hold = true;
	const p = a.run();
	await tick();
	assert(active.size > 3);
	a.stop();
	await p;
	assert.equal(active.size, 0);
	ctx.SteamClient.InstallFolder.RegisterForInstallFolderChanges = () => {
		throw Error('registration failed');
	};
	const c = { ...ctx };
	vm.runInNewContext(code, c);
	const stop = c.api.initializePlugin();
	await tick();
	assert.match(c.api.status().lastError, /registration failed/);
	assert.equal(active.size, 0);
	stop();
	console.log(
		'PASS migration, write failure, multi-batch scans, manual exceptions, account isolation, restore, retry, restart, cleanup'
	);
})().catch((e) => {
	console.error(e);
	process.exit(1);
});
