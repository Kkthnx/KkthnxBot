/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

// The addons this server supports. Each one has its own repository, version
// line and CurseForge page, so everything that names a release or files an
// issue has to say which one it means. To support another addon, add it here
// and to the flavor list in BugReportSchema.

const PRODUCTS = {
    retail: {
        label: 'Retail',
        folder: '_retail_',
        productName: 'KkthnxUI',
        repo: 'Kkthnx-Wow/KkthnxUI',
        curseforgeUrl: 'https://www.curseforge.com/wow/addons/kkthnxui',
        repoEnv: 'SUPPORT_GITHUB_REPO',
        curseforgeEnv: 'SUPPORT_CURSEFORGE_URL',
        releaseRoleEnv: 'RELEASE_PING_ROLE_ID',
    },
    forever: {
        label: 'Forever',
        folder: '_forever_',
        productName: 'KkthnxUI Forever',
        repo: 'Kkthnx-Wow/KkthnxUI-Forever',
        curseforgeUrl: 'https://www.curseforge.com/wow/addons/kkthnxui-forever',
        repoEnv: 'SUPPORT_FOREVER_GITHUB_REPO',
        curseforgeEnv: 'SUPPORT_FOREVER_CURSEFORGE_URL',
        // Forever ships several times a day at times, so it never borrows the
        // Retail role.
        releaseRoleEnv: 'FOREVER_RELEASE_PING_ROLE_ID',
    },
};
const PRODUCT_KEYS = Object.keys(PRODUCTS);
const DEFAULT_PRODUCT = 'retail';

/** The addon a report's flavor belongs to. Old Classic reports were Retail repo issues. */
function productKey(flavor) {
    return Object.hasOwn(PRODUCTS, flavor) ? flavor : DEFAULT_PRODUCT;
}

function supportSettings(env = process.env, flavor = DEFAULT_PRODUCT) {
    const key = productKey(flavor);
    const p = PRODUCTS[key];
    return {
        key,
        label: p.label,
        folder: p.folder,
        productName: p.productName,
        repo: (env[p.repoEnv] || '').trim() || p.repo,
        curseforgeUrl: (env[p.curseforgeEnv] || '').trim() || p.curseforgeUrl,
        releaseRoleId: (env[p.releaseRoleEnv] || '').trim(),
    };
}

/** Settings for every supported addon, or only the one asked for. */
function allSupportSettings(env = process.env, only = null) {
    return (only ? [productKey(only)] : PRODUCT_KEYS).map(key => supportSettings(env, key));
}

module.exports = { supportSettings, allSupportSettings, productKey, PRODUCTS, PRODUCT_KEYS, DEFAULT_PRODUCT };
