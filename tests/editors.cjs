// Run like panel.cjs. Reload from the simulated host's saved settings, chat and world book.
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { fixture } = require('./panel.cjs');

const setup = `
window.c = context;
window.toastr = {error:message => {window.reportedError = message;}};
const read = (key, fallback) => JSON.parse(localStorage.getItem(key)) || fallback;
window.book = read('book', { entries: {7: {uid:7, comment:'小总结-journal-fixture', content:'原始总结'}}});
c.loadWorldInfo = async () => structuredClone(book);
c.saveWorldInfo = async (_, next) => {
    window.book = structuredClone(next);
    localStorage.setItem('book', JSON.stringify(book));
};
c.extensionSettings.autoSummaryST = read('settings', {
    asCfg:{autoSummarize:false, smallChunkSize:13, breakArmorPrompt:'协议', summaryPrompt:'规则', compressPrompt:'压缩'},
    asArcCfg:{auto:false, chunkSize:17, prompt:'提取'}
});
c.saveSettingsDebounced = () => {
    if (window.failSave) throw Error('模拟写入失败');
    localStorage.setItem('settings', JSON.stringify(c.extensionSettings.autoSummaryST));
};
c.chatMetadata = read('chat', {variables:{asArcLedger:{chatId:c.chatId, revision:2, ranges:[], entries:[
    {comment:'脉络-journal-fixture',content:'重逢\\n相约'},
    {comment:'物品-journal-fixture',content:'★蓝色相机'}
]}}});
c.saveMetadataDebounced = () => localStorage.setItem('chat', JSON.stringify(c.chatMetadata));
`;

async function main() {
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
    const errors = [];
    try {
        const page = await fixture(browser, errors, 390, 844, 1, setup);
        const $ = selector => page.locator(selector);
        const open = async (id, value) => {
            await $('.as-bigbtn[data-target="' + id + '"]').tap();
            assert.equal(await $('#as-big-ok').innerText(), '保存');
            await $('#as-big-ta').fill(value);
        };
        const save = async () => {
            await $('#as-big-ok').tap();
            await $('#as-big-overlay').waitFor({state:'detached'});
        };
        const edit = async (kind, value) => {
            await $('#arc-' + kind + '-list .arc-edit').first().tap();
            await $('.arc-edit-dialog textarea').fill(value);
            await $('.arc-edit-dialog').getByRole('button', {name:'保存'}).tap();
            await $('.arc-edit-dialog').waitFor({state:'detached'});
        };
        const show = async () => {
            await $('#jijishouzha-wand').evaluate(button => button.click());
            await $('#as-panel.show').waitFor();
        };
        const prompts = { 'as-break-armor':'修改协议', 'as-summary-prompt':'第一行\n新的规则', 'as-compress-prompt':'新的压缩', 'arc-prompt':'新的提取' };
        const stored = () => page.evaluate(() => JSON.parse(localStorage.settings));
        await $('#as-small-chunk').fill('55'); // Unrelated draft must not be saved.
        await open('as-summary-prompt', '取消测试');
        await $('#as-big-cancel').tap();
        await $('#as-big-overlay').waitFor({state:'detached'});
        assert.equal(await $('#as-summary-prompt').inputValue(), '规则');
        await open('as-break-armor', prompts['as-break-armor']);
        await page.evaluate(() => { window.failSave = true; });
        await $('#as-big-ok').tap();
        await $('#as-big-box [role=alert]').waitFor();
        assert.equal(await $('#as-big-ta').inputValue(), '修改协议');
        assert.equal(await page.evaluate(() => c.extensionSettings.autoSummaryST.asCfg.breakArmorPrompt), '协议');
        await page.evaluate(() => { window.failSave = false; });
        await save();
        assert.equal((await stored()).asCfg.smallChunkSize, 13);
        assert.equal((await stored()).asCfg.breakArmorPrompt, '修改协议');
        for (const id of ['as-summary-prompt', 'as-compress-prompt']) {
            await open(id, prompts[id]);
            await save();
        }
        await $('#as-close').tap();
        await show();
        assert.equal(await $('#as-summary-prompt').inputValue(), prompts['as-summary-prompt']);
        await page.route('**/api/worldinfo/get', async route =>
            route.fulfill({json:await page.evaluate(() => window.book)}));
        await $('.as-entry-item').first().tap();
        await open('as-entry-content', '新版总结');
        await save();
        assert.equal(await page.evaluate(() => JSON.parse(localStorage.book).entries[7].content), '新版总结');
        await $('[data-view="arc"]').tap();
        await open('arc-prompt', prompts['arc-prompt']);
        await save();
        assert.equal((await stored()).asArcCfg.chunkSize, 17);
        await $('#arc-thread-list .x').first().tap(); // Deletion remains a draft.
        await $('#arc-items-add').fill('也不应保存');
        await $('#arc-items-addbtn').tap();
        await edit('thread', '相约看海');
        await edit('items', '纪念相机');
        const injection = await page.evaluate(() => JSON.parse(localStorage.chat).variables.asArcInjection);
        assert.equal(injection, '【剧情脉络】\n重逢\n相约看海\n\n【重要物品】\n★纪念相机');
        await page.reload();
        await page.waitForFunction(() => document.querySelector('#as-ball-toggle')?.title.includes('点击'));
        await show();
        await $('#arc-items-list .arc-edit').first().waitFor();
        assert.equal(await $('#arc-items-list .tx').innerText(), '纪念相机');
        assert.deepEqual(await $('#arc-thread-list .tx').allTextContents(), ['重逢','相约看海']);
        // Saving a just-added row persists that one alone. The normal section save still works.
        await $('#arc-items-add').fill('书签');
        await $('#arc-items-addbtn').tap();
        await $('#arc-items-list .arc-edit').last().tap();
        await $('.arc-edit-dialog textarea').fill('枫叶书签');
        await $('.arc-edit-dialog').getByRole('button', {name:'保存'}).tap();
        await $('.arc-edit-dialog').waitFor({state:'detached'});
        assert.match(await page.evaluate(() => JSON.parse(localStorage.chat).variables.asArcInjection), /★枫叶书签/);
        await $('#arc-items-list .x').last().tap();
        await $('#arc-items-save').tap();
        await page.waitForFunction(() => !JSON.parse(localStorage.chat).variables.asArcInjection.includes('书签'));
        await $('[data-view="sum"]').tap();
        for (const [id, value] of Object.entries(prompts)) assert.equal(await $('#'+id).inputValue(), value);
        await $('.as-entry-item').first().tap();
        assert.equal(await $('#as-entry-content').inputValue(), '新版总结');
        // A blank protocol is a valid explicit choice. Rapid taps must only persist once.
        await open('as-break-armor', '');
        await page.evaluate(() => {
            const save = c.saveSettingsDebounced;
            window.writes = 0;
            c.saveSettingsDebounced = async () => {
                window.writes++;
                await new Promise(resolve => { window.accept = resolve; });
                save();
            };
            const button = document.getElementById('as-big-ok');
            button.click();
            button.click();
        });
        await page.waitForFunction(() => !!window.accept);
        assert.equal(await $('#as-big-ok').isDisabled(), true);
        assert.equal(await $('#as-big-cancel').isDisabled(), true);
        await page.evaluate(() => window.accept());
        await $('#as-big-overlay').waitFor({state:'detached'});
        assert.equal(await page.evaluate(() => window.writes), 1);
        assert.equal((await stored()).asCfg.breakArmorPrompt, '');
        await open('as-entry-content', '不能覆盖新版');
        await page.evaluate(() => { book.entries[7].content = '其他窗口的改动'; });
        await $('#as-big-ok').tap();
        await $('#as-big-box [role=alert]').waitFor();
        assert.match(await page.evaluate(() => window.reportedError), /总结条目已变化/);
        assert.equal(await $('#as-big-ta').inputValue(), '不能覆盖新版');
        assert.equal(await page.evaluate(() => book.entries[7].content), '其他窗口的改动');
        await $('#as-big-cancel').tap();
        assert.deepEqual(errors, []);
        console.log('OK: all seven editors, reload, cancel, retry, stale entries and unsaved drafts');
    } finally {
        await browser.close();
    }
}
main().catch(e => {console.error(e); process.exitCode = 1;});
