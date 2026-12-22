/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

// A failed login used to be logged and nothing else. The process lived on
// without a connection, so the shard manager took it for a running bot.

const { spawnSync } = require('child_process');
const path = require('path');

test('a failed login ends the process so the shard manager can respawn it', () => {
    const root = path.join(__dirname, '..');
    const run = spawnSync(process.execPath, ['--require', path.join(__dirname, 'fixtures/failedLogin.js'), path.join(root, 'src/index.js')], {
        cwd: root, timeout: 20000, encoding: 'utf8',
        env: { ...process.env, TOKEN: 'test-token', MONGO_URI: 'mongodb://127.0.0.1:1/test', LOG_LEVEL: 'error' },
    });
    expect(run.signal).toBeNull();
    expect(run.status).toBe(1);
    expect(run.stdout + run.stderr).toMatch(/Failed to login/);
}, 30000);
