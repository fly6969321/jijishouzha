// Hold model replies open to observe the actual range, including background batches.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const { fixture } = require('./panel.cjs');

const setup = `
window.c = context;
// Minimal host contract. The plugin supplies the class and options per toast.
const stack = document.createElement('div');
stack.id = 'toast-container';
stack.style.cssText = 'position:fixed;z-index:999999;top:6px;left:30px';
document.body.appendChild(stack);
window.toastr = {options:{timeOut:4000},error(){},success(){},warning(message,title,options){
    window.lastWarning = {message,title,options};
    const el = document.createElement('div');
    el.className = options.toastClass + ' toast-warning';
    for (const [name,value] of [['title',title],['message',message]]) {
        const part = document.createElement('div');
        part.className = 'toast-' + name;
        part.textContent = value;
        el.appendChild(part);
    }
    stack.prepend(el);
    if (options.tapToDismiss) el.onclick = () => el.remove();
    setTimeout(() => el.remove(),options.timeOut);
    return [el];
}};
window.book = {entries:{}};
c.chat = Array.from({length:64}, (_,i) => ({name:'小雨',mes:'去图书馆。楼层'+i}));
c.extensionSettings.autoSummaryST = {
    asCfg:{autoSummarize:true, smallChunkSize:30, reserveCount:2, siteId:'local', apiModel:'fixture'},
    asArcCfg:{auto:false, siteId:'local', apiModel:'fixture'},
    asSites:{v:2,profiles:[{id:'local',name:'测试',provider:'openai',endpoint:'https://journal.test/v1',model:'fixture'}]}
};
c.loadWorldInfo = async () => structuredClone(book);
c.saveWorldInfo = async (_,next) => { window.book = structuredClone(next); };
c.saveChat = async () => true;
`;
const response = (content, finish_reason='stop') => ({json:{choices:[{finish_reason,message:{content}}]}});
const good = response('[上午、图书馆]：小雨与同学约好周五一起去拍摄毕业照，并确认了具体的出发时间与路线。');
const fail = response('故障模拟','length');

async function main() {
    const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
    const errors = [];
    let page;
    try {
        page = await fixture(browser, errors, 390, 844, 1, setup);
        page.setDefaultTimeout(8500);
        const $ = selector => page.locator(selector);
        const status = (text, prefix = 'as') => $('#'+prefix+'-status').filter({hasText:text}).waitFor();
        const open = () => $('#jijishouzha-wand').evaluate(el => el.click());
        const failure = $('.jijishouzha-toast.toast-warning');
        page.on('dialog', async dialog => { errors.push('unexpected native dialog'); await dialog.dismiss(); });
        const failedTwice = async (retry, prefix='as', first=fail) => {
            await send(first);
            if (await $('#as-panel').isVisible()) await status(retry, prefix);
            else await page.waitForFunction(t => document.getElementById('as-status').textContent.includes(t), retry);
            assert.equal(await failure.count(), 0);
            await send(fail);
            await failure.waitFor();
            assert.match(await failure.innerText(), /已重试 1 次/);
            assert.equal(await $('.as-note-shade, [role="alertdialog"], #as-failure').count(),0);
            assert.equal(await page.evaluate(()=>lastWarning.options.escapeHtml),true);
            assert.equal(await page.evaluate(()=>lastWarning.options.timeOut),5000);
            assert.equal(await page.evaluate(()=>toastr.options.timeOut),4000);
            const box = await failure.boundingBox();
            assert.ok(box.width <= 280 && box.height <= 56);
            assert.equal(await failure.evaluate(el=>el.parentElement.id),'toast-container');
            assert.equal(await failure.evaluate(el=>el.contains(document.activeElement)),false);
            assert.equal(calls.length, 0);
        };
        const calls = [];
        await page.route('**/api/worldinfo/get', async route =>
            route.fulfill({json:await page.evaluate(() => window.book)}));
        await page.route('**/v1/chat/completions', route => { calls.push(route); });
        const send = async result => {
            for (let i=0; !calls.length && i<300; i++) await page.waitForTimeout(20);
            assert.ok(calls.length,'no pending request');
            await calls.shift().fulfill(result);
        };
        assert.equal(await $('#as-threshold').count(), 0);
        await status('正在总结 0-30楼');
        await send(good);
        await status('正在总结 31-60楼');
        await $('#as-close').tap();
        await open();
        await status('正在总结 31-60楼');
        await $('#as-save-cfg').tap();
        assert.equal(await $('#as-status').innerText(), '正在总结 31-60楼…');
        await $('#as-close').tap();
        await failedTwice('正在重试总结 31-60楼');
        assert.equal(await $('#as-panel').isVisible(),false);
        assert.match(await failure.innerText(),/咕叽手札 · 总结失败/);
        assert.match(await failure.innerText(), /31-60楼[\s\S]+长度上限/);
        assert.equal(await page.evaluate(() => c.chat[31].is_system === true), false);
        await failure.tap();
        await open();
        await $('#as-auto-on').uncheck();
        await $('#as-manual-s').fill('31');
        await $('#as-manual-e').fill('80');
        await $('#as-run-manual').tap();
        await status('正在总结 31-63楼');
        await failedTwice('正在重试总结 31-63楼');
        assert.match(await failure.innerText(),/31-63楼/);
        await failure.tap();
        await $('#as-manual-e').fill('60');
        await $('#as-run-manual').tap();
        await status('正在总结 31-60楼');
        await send(response('格式不符合要求'));
        await status('正在重试总结 31-60楼');
        assert.equal(await failure.count(),0);
        await send(good);
        await status('已总结并隐藏');
        assert.equal(await failure.count(),0);
        await $('#as-manual-s').fill('61');
        await $('#as-manual-e').fill('62');
        // A storage failure must reuse the completed answer, with no extra model call.
        await page.evaluate(() => {
            const save = c.saveWorldInfo;
            window.writes = 0;
            c.saveWorldInfo = (...args) => {
                if (++window.writes === 1) throw Error('暂时保存失败');
                return save(...args);
            };
        });
        await $('#as-run-manual').tap();
        await send(good);
        await status('正在重试保存总结 61-62楼');
        assert.equal(await failure.count(),0);
        await status('已总结并隐藏');
        assert.equal(await page.evaluate(() => window.writes),2);
        assert.equal(calls.length,0);
        assert.equal(await failure.count(),0);
        await $('#as-run-manual').tap();
        await status('正在总结 61-62楼');
        await $('#as-stop').tap();
        await status('已停止');
        const pending = calls.splice(0);
        for (const route of pending) await route.abort().catch(()=>{});
        assert.equal(await failure.count(),0);
        await $('[data-view="arc"]').tap();
        await $('#arc-manual-s').fill('31');
        await $('#arc-manual-e').fill('60');
        await $('#arc-run-manual').tap();
        await status('正在提取 31-60楼', 'arc');
        await $('#as-theme').tap();
        await failedTwice('正在重试提取 31-60楼', 'arc', response('{"thread":[]}'));
        assert.equal(await failure.getAttribute('data-theme'), 'night');
        assert.match(await failure.innerText(), /脉络提取失败/);
        assert.match(await failure.innerText(), /31-60楼/);
        assert.equal(await page.evaluate(() => c.chatMetadata.variables?.asArcLedger), undefined);
        await failure.tap();
        await $('#arc-run-manual').tap();
        await status('正在提取 31-60楼', 'arc');
        await send(response('无效输出'));
        await status('正在重试提取 31-60楼', 'arc');
        assert.equal(await failure.count(),0);
        await send(response(JSON.stringify({thread:['周五相约拍照'], items:[]})));
        await status('已提取并保存到变量', 'arc');
        await page.evaluate(() => {
            const save = c.saveMetadataDebounced;
            window.arcWrites = 0;
            c.saveMetadataDebounced = () => {
                if (c.chatMetadata.variables?.asArcLedger?.revision === 2 && ++window.arcWrites === 1) return false;
                return save();
            };
        });
        await $('#arc-manual-s').fill('61');
        await $('#arc-manual-e').fill('62');
        await $('#arc-run-manual').tap();
        await send(response(JSON.stringify({thread:['确定集合时间'], items:[]})));
        await status('正在重试保存脉络 61-62楼', 'arc');
        assert.equal(await failure.count(),0);
        await status('已提取并保存到变量', 'arc');
        assert.equal(calls.length,0);
        assert.equal(await failure.count(),0);
        assert.equal(await page.evaluate(() => c.chatMetadata.variables.asArcLedger.revision),2);
        assert.equal(await page.evaluate(() => c.chatMetadata.variables.asArcInjection.split('确定集合时间').length),2);
        await $('[data-view="sum"]').tap();
        await $('.as-entry-item').first().tap();
        await $('#as-run-compress').tap();
        await status('正在压缩总结');
        await failedTwice('正在重试压缩总结');
        assert.match(await failure.innerText(), /总结压缩失败/);
        await failure.tap();
        await $('#as-site-add').tap();
        await $('.as-note-input').fill('新站点测试');
        await $('.as-note-cancel').tap();
        assert.doesNotMatch(await $('#as-site-sel').textContent(),/新站点测试/);
        await $('[data-view="arc"]').tap();
        await $('#arc-thread-clear').tap();
        await $('.as-note-cancel').tap();
        assert.match(await $('#arc-thread-list').innerText(), /周五相约拍照/);
        // A second background failure must not overwrite the open notice.
        await $('#arc-run-manual').tap();
        await status('正在提取 61-62楼','arc');
        await send(fail);
        await status('正在重试提取 61-62楼','arc');
        await $('[data-view="sum"]').tap();
        await $('#as-run-manual').tap();
        await status('正在总结 61-62楼');
        await send(fail);
        await send(fail);
        await send(fail);
        await failure.nth(1).waitFor();
        assert.equal(await failure.count(),2);
        const both = (await failure.allInnerTexts()).join(' ');
        assert.match(both,/总结失败/);
        assert.match(both,/脉络提取失败/);
        await failure.first().tap();
        assert.equal(await failure.count(),1);
        await failure.waitFor({state:'detached', timeout:6000});
        // The fallback stays small when a host doesn't provide toastr.
        await page.evaluate(()=>{delete window.toastr});
        await $('#as-run-manual').tap();
        await status('正在总结 61-62楼');
        await send(fail);
        await status('正在重试总结 61-62楼');
        assert.equal(await failure.count(),0);
        await send(fail);
        await $('#jijishouzha-toasts .jijishouzha-toast').waitFor();
        assert.equal(await $('.as-note-shade').count(),0);
        await failure.tap();
        assert.equal(await $('#jijishouzha-toasts').count(),0);
        assert.equal(calls.length, 0);
        assert.deepEqual(errors, []);
        console.log('OK: background batches, reopen, progress priority, SillyTavern toast and fallback, manual bounds, stop, arc');
    } catch (e) {
        if (page) console.error(await page.evaluate(()=>['as-status','arc-status','toast-container'].map(id=>document.getElementById(id)?.textContent)), errors);
        throw e;
    } finally { await browser.close(); }
}
main().catch(e=>{console.error(e);process.exitCode=1});
