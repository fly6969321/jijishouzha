// End-to-end in Chromium using the normal extension entry, with only the host
// and /status, /generate and World Info storage stubbed. No provider is called.
const assert = require('node:assert/strict');
const {chromium} = require('playwright');
const {fixture,checkLayout} = require('./panel.cjs');
const setup = `
window.c=context;
window.book={entries:{}};
const presets=[{name:'None',url:''},{name:'测试代理',url:'https://proxy.test/v1',password:'proxy-only'}];
const profiles=[
    {id:'a',name:'A 站',mode:'cc',api:'custom',model:'base-a','api-url':'https://a.test/v1','secret-id':'alpha-key-ref'},
    {id:'b',name:'B 站',mode:'cc',api:'custom',model:'base-b','api-url':'https://b.test/v1','secret-id':'beta-key-ref'},
    {id:'z',name:'静态模型',mode:'cc',api:'claude'},
    {id:'skip',name:'无关',mode:'tc',api:'unknown'},
];
const defaults={asCfg:{autoSummarize:false},asArcCfg:{auto:false},
    asSites:{v:2,profiles:[{id:'local',name:'本机站',provider:'openai',endpoint:'https://local.test/v1',apiKey:'local-only',model:'local-m'}]}};
Object.assign(c,{
    mainApi:'openai',proxies:presets,chatCompletionSettings:{chat_completion_source:'custom',custom_url:'https://story.test/v1',custom_model:'story',custom_include_headers:'story-only'},
    extensionSettings:{connectionManager:{profiles},autoSummaryST:JSON.parse(localStorage.getItem('settings')||'null') || defaults},
    getRequestHeaders:()=>({'X-CSRF-Token':'local-token','Content-Type':'application/json'}),
    loadWorldInfo:async()=>structuredClone(book),saveWorldInfo:async(_,v)=>{window.book=structuredClone(v)},
    saveSettingsDebounced:()=>localStorage.setItem('settings',JSON.stringify(c.extensionSettings.autoSummaryST)),
    saveChat:async()=>true
});
document.body.insertAdjacentHTML('beforeend','<select id="model_claude_select" disabled hidden><option disabled value="disabled"></option><optgroup disabled><option value="skip"></option></optgroup><option id="option-id" value="sonnet"></option></select>');
`;
async function main(){
    const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
    const errors=[],calls=[];
    try {
        const page=await fixture(browser,errors,390,844,1,setup);
        const field=id=>page.locator('#'+id);
        const wait=(id,part)=>page.waitForFunction(([id,part])=>document.getElementById(id).textContent.includes(part),[id,part]);
        const switchTo=view=>page.locator('[data-view="'+view+'"]').click();
        const site=(key,label)=>field(key+'-site-sel').selectOption({label});
        const pull=async(key,count)=>{
            await field(key+'-fetch-models').click();
            await wait(key+'-api-status',count+' 个模型');
        };
        const saved=()=>page.evaluate(()=>c.extensionSettings.autoSummaryST);
        const model=async(key,value)=>{
            await field(key+'-model-sel').selectOption(value);
            await page.waitForFunction(([key,v])=>c.extensionSettings.autoSummaryST[key==='arc'?'asArcCfg':'asCfg']?.apiModel===v,[key,value]);
        };
        let pending,delayed=false;
        let names=[{id:'sum-model'},{id:'arc-model'},{value:'sum-model'},null,''];
        await page.route('**/api/worldinfo/get',async r=>r.fulfill({json:await page.evaluate(()=>window.book)}));
        await page.route('**/api/backends/chat-completions/*',async r=>{
            const req=r.request(),body=req.postDataJSON();
            const path=new URL(req.url()).pathname.split('/').pop();
            assert.equal(req.headers()['x-csrf-token'],'local-token');
            calls.push({path,body});
            if(path==='status'){
                if(delayed)await new Promise(resolve=>{pending=resolve});
                return r.fulfill({json:{data:{models:body.custom_url?.includes('b.test')?['beta']:names}}});
            }
            let content='OK';
            if(body.messages.length>1) content=body.model==='arc-model'
                ? JSON.stringify({thread:['两人约定毕业前一起拍照'],items:['蓝色相机']})
                : '[上午、校园]：林夏邀请小雨一同拍摄毕业照，两人定好明天在图书馆门口会合并带上相机。';
            return r.fulfill({json:{choices:[{finish_reason:'stop',message:{content}}]}});
        });
        await wait('as-site-sel','A 站');
        const initial=await page.evaluate(()=>JSON.stringify([c.chatCompletionSettings,c.extensionSettings.connectionManager,c.proxies]));
        assert.equal(await field('as-site-sel').inputValue(),'local');
        assert.equal(await field('as-api-key').inputValue(),'local-only');
        assert.doesNotMatch(await field('as-site-sel').innerText(),/无关/);
        await site('as','A 站');
        assert.equal(await field('as-api-key').inputValue(),'');
        assert.equal(await field('as-key-field').isVisible(),false);
        assert.equal(await field('as-site-del').isVisible(),false);
        assert.equal(await field('as-model-sel').inputValue(),'');
        await pull('as',2);
        assert.deepEqual(calls,[{path:'status',body:{chat_completion_source:'custom',secret_id:'alpha-key-ref',custom_url:'https://a.test/v1'}}]);
        await model('as','sum-model');
        for(const width of [320,360,390,430,1024])await checkLayout(page,width,840);
        if(process.env.PREVIEW) {
            await checkLayout(page,390,840);
            await field('as-api-status').evaluate(el=>el.closest('section').scrollIntoView({block:'center'}));
            await page.screenshot({path:process.env.PREVIEW});
        }
        await switchTo('arc');
        await site('arc','A 站');
        await model('arc','arc-model');
        assert.equal((await saved()).asCfg.apiModel,'sum-model');
        assert.equal((await saved()).asArcCfg.apiModel,'arc-model');
        assert.equal(calls.length,1);
        await field('arc-test').click();
        await wait('arc-api-status','连接成功');
        assert.equal(calls.at(-1).body.model,'arc-model');
        assert.equal(calls.at(-1).body.messages.length,1);
        await page.reload();
        await page.waitForSelector('#as-ball');
        await page.locator('#jijishouzha-wand').evaluate(el=>el.click());
        await wait('arc-site-sel','A 站');
        assert.equal(await field('as-model-sel').inputValue(),'sum-model');
        assert.equal(await field('arc-model-sel').inputValue(),'arc-model');
        await field('arc-manual-s').fill('2');
        await field('arc-manual-e').fill('3');
        await field('arc-run-manual').click();
        await wait('arc-status','已提取');
        assert.match(await page.evaluate(()=>c.chatMetadata.variables.asArcInjection),/蓝色相机/);
        await switchTo('sum');
        await field('as-manual-s').fill('0');
        await field('as-manual-e').fill('1');
        await field('as-run-manual').click();
        await wait('as-status','已总结并隐藏');
        assert.match(await page.evaluate(()=>JSON.stringify(book.entries)),/图书馆/);
        assert.deepEqual(calls.slice(-2).map(c=>[c.path,c.body.model,c.body.secret_id,c.body.custom_url,c.body.messages.length]),[
            ['generate','arc-model','alpha-key-ref','https://a.test/v1',2],
            ['generate','sum-model','alpha-key-ref','https://a.test/v1',2],
        ]);
        assert.equal(await page.evaluate(()=>JSON.stringify([c.chatCompletionSettings,c.extensionSettings.connectionManager,c.proxies])),initial);
        assert.doesNotMatch(JSON.stringify(await saved()),/story-only|key-ref|proxy-only|https:\/\/[ab]\.test/);
        assert.doesNotMatch(JSON.stringify(calls),/local-only|story-only/);
        console.log('OK: independent model selection, persisted settings, real summary and arc flows');
        delayed=true;
        await field('as-fetch-models').click();
        await page.waitForFunction(()=>document.querySelector('#as-fetch-models').disabled);
        await site('as','B 站');
        assert.equal(await field('as-model-sel').inputValue(),'');
        delayed=false;
        await pull('as',1);
        assert.ok(pending);
        pending();
        await model('as','beta');
        assert.equal((await saved()).asArcCfg.apiModel,'arc-model');
        assert.doesNotMatch(await field('as-model-sel').innerText(),/sum-model/);
        await site('as','A 站');
        assert.equal(await field('as-model-sel').inputValue(),'sum-model');
        names=['only-new'];
        await pull('as',1);
        assert.equal((await saved()).asCfg.apiModel,'');
        assert.equal((await saved()).asArcCfg.apiModel,'arc-model');
        await field('as-model-sel').selectOption('__manual__');
        await field('as-api-model').fill('manual-m');
        await field('as-api-model').blur();
        await wait('as-api-status','manual-m');
        await site('as','代理 · 测试代理');
        await pull('as',1);
        assert.deepEqual(calls.at(-1).body,{chat_completion_source:'openai',reverse_proxy:'https://proxy.test/v1',proxy_password:'proxy-only'});
        await site('as','静态模型');
        const before=calls.length;
        await pull('as',1);
        assert.equal(calls.length,before);
        assert.match(await field('as-model-sel').innerText(),/sonnet/);
        await site('as','A 站');
        assert.equal(await field('as-model-sel').inputValue(),'manual-m');
        await page.evaluate(()=>{c.extensionSettings.connectionManager.profiles[0]['api-url']='https://different.test/v1'});
        await field('as-site-refresh').click();
        await wait('as-api-status','更改或删除');
        assert.equal(await field('as-test').isDisabled(),true);
        assert.equal(await field('arc-fetch-models').isDisabled(),true);
        assert.equal(calls.length,before);
        await site('as','本机站');
        assert.equal(await field('as-api-key').inputValue(),'local-only');
        assert.equal(await field('as-model-sel').inputValue(),'local-m');
        assert.deepEqual(errors,[]);
        console.log('OK: stale lists, profile replacement, proxy, manual model, static catalog, local fallback by explicit choice');
    } catch(e) {
        for(const page of browser.contexts().flatMap(c=>c.pages())) console.error(await page.evaluate(()=>Array.from(document.querySelectorAll('[role="status"]')).map(t=>[t.id,t.innerText])));
        console.error(errors); throw e;
    } finally {await browser.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1});
