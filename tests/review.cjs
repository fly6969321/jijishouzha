// Failure injection against the panel. No real credentials, chat or API calls.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const {fixture} = require('./panel.cjs');
const setup = `
window.c=context;
window.alerts=[];
window.toastr={warning:(message,title)=>alerts.push({message,title}),success(){},error(){}};
window.cfg=c.extensionSettings.autoSummaryST={
  asSites:{v:2,profiles:[{id:'one',name:'原站',provider:'openai',endpoint:'https://site.test/v1/chat/completions',model:'m'}]},
  asCfg:{siteId:'one',autoSummarize:false,apiUrl:'https://site.test/v1/chat/completions',apiModel:'m'},
  asArcCfg:{siteId:'one',auto:false,chunkSize:3,apiModel:'m',prompt:'原规则'}
};
cfg.asSites.profiles.push({id:'vertex',name:'Vertex 直连',provider:'vertexai',model:'gemini-test',vertexMaxTokens:999});
c.chat=c.chat.slice(0,6);
c.chat[1].is_system=true;
window.events={};
c.eventTypes={CHAT_CHANGED:'change'};
c.eventSource.on=(name,fn)=>{events[name]=fn};
window.previous={asArcLedger:{chatId:c.chatId,revision:8,ranges:[{s:1,e:2}],entries:[
  {comment:'脉络-journal-fixture',content:'旧约定'},
  {comment:'物品-journal-fixture',content:'旧物品'}
]},asArcInjection:'原来的注入'};
c.chatMetadata.variables=structuredClone(previous);
window.book={entries:{3:{uid:3,comment:'小总结-journal-fixture',content:'【第 4–5 条】\\n后两层'}}};
c.loadWorldInfo=async()=>structuredClone(book);
c.saveSettingsDebounced=()=>!window.failSettings;
c.saveChat=async()=>true;
`;
const answer=(obj,finish_reason='stop')=>({json:{choices:[{finish_reason,message:{content:JSON.stringify(obj)}}]}});
const valid=n=>answer({thread:['新约定'+n],items:['新物品'+n]});
const invalid=answer({},'length');
async function main(){
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
 let failed=0;
 async function check(name,fn){
    const errors=[];
    const page=await fixture(browser,errors,390,844,1,setup);
    const $=sel=>page.locator(sel);
    const arc=async()=>{await $('[data-view="arc"]').tap();await $('#arc-thread-list .tx').first().waitFor()};
    const rebuild=async()=>{await $('#arc-rebuild').tap();await $('.as-note-ok').tap()};
    const status=async text=>$('#arc-status').filter({hasText:text}).waitFor();
    const saved=async()=>page.evaluate(()=>window.c.chatMetadata.variables);
    const old=await page.evaluate(()=>window.previous);
    const calls=[];
    const send=async response=>{
      for(let i=0;i<160&&!calls.length;i++)await page.waitForTimeout(20);
      assert.ok(calls.length,'expected a pending request');
      const r=calls.shift();
      if(r.request().method()==='POST'){
        const body=r.request().postDataJSON();
        assert.equal('max_tokens' in body,false);
        assert.equal('max_completion_tokens' in body,false);
      }
      await r.fulfill(response);
    };
    await page.route('https://site.test/**',r=>{calls.push(r)});
    try{
       await fn({page,$,arc,rebuild,status,saved,old,calls,send,errors});
       assert.deepEqual(errors,[]);
       console.log('OK',name);
    }catch(error){
       failed++;
       console.error('FAIL',name,error.message.slice(0,220));
    }finally{await page.close()}
 }
 try {
 await Promise.all([
    check('未总结数和未提取数统计中间空缺',async({$,arc})=>{
        assert.equal(await $('#as-unsum').inputValue(),'4');
        await arc();
        assert.equal(await $('#arc-unsum').inputValue(),'4');
    }),
    check('重建第一批失败不清空旧记录',async({arc,rebuild,send,saved,old,page})=>{
        await arc();await rebuild();await send(invalid);await send(invalid);
        await page.waitForFunction(()=>window.alerts.length===1);
        const v=await saved();
        assert.deepEqual(v.asArcLedger,old.asArcLedger);
        assert.equal(v.asArcInjection,old.asArcInjection);
    }),
    check('重建第二批失败保留原账本与注入',async({arc,rebuild,send,saved,old,page})=>{
        await arc();await rebuild();await send(valid(1));await send(invalid);await send(invalid);
        await page.waitForFunction(()=>window.alerts.length===1);
        const v=await saved();
        assert.deepEqual(v.asArcLedger,old.asArcLedger);
        assert.equal(v.asArcInjection,old.asArcInjection);
    }),
    check('重建全部成功后一次提交，包含末尾不足整批的楼层',async({arc,rebuild,send,saved,old,status})=>{
        await arc();await rebuild();await send(valid(1));await status('正在重建 4-5楼');
        assert.equal((await saved()).asArcInjection,old.asArcInjection);
        await send(valid(2));await status('重建完成');
        const v=await saved();
        assert.equal(v.asArcLedger.revision,9);
        assert.deepEqual(v.asArcLedger.ranges,[{s:0,e:5}]);
        assert.match(v.asArcInjection,/新约定1[\s\S]*新约定2[\s\S]*新物品2/);
        assert.doesNotMatch(v.asArcInjection,/旧约定|旧物品|新物品1/);
    }),
    check('配置失败禁止误报与继续重建',async({page,arc,rebuild,$,saved,old,calls})=>{
        await arc();await page.evaluate(()=>{window.failSettings=true});
        await $('#arc-save-cfg').tap();await page.waitForTimeout(130);
        assert.match(await $('#arc-status').innerText(),/保存失败/);
        await rebuild();await page.waitForTimeout(220);
        assert.equal(calls.length,0);
        assert.deepEqual((await saved()).asArcLedger,old.asArcLedger);
    }),
    check('站点写入失败回滚，不能误报成功',async({page,$})=>{
        await page.evaluate(()=>{window.failSettings=true});
        await $('#as-api-url').fill('https://different.test/v1');
        await $('#as-api-url').blur();await page.waitForTimeout(250);
        assert.match(await $('#as-status').innerText(),/保存失败/);
        await $('#as-site-refresh').tap();
        assert.equal(await $('#as-api-url').inputValue(),'https://site.test/v1/chat/completions');
    }),
    check('完整聊天地址拉取模型时使用同级 models 地址',async({page,$,calls,send})=>{
        await $('#as-fetch-models').tap();await page.waitForTimeout(180);
        assert.equal(calls[0]?.request().url(),'https://site.test/v1/models');
        await send({json:{data:[{id:'m'}]}});
    })
 ]);
 await Promise.all([
    check('聊天保存失败会重试一次，不会触发重新总结',async({page,calls})=>{
        await page.evaluate(()=>{
            window.chatWrites=0;
            window.c.saveChat=async()=>{if(++window.chatWrites===1) throw Error('模拟聊天保存失败');return true};
        });
        await page.waitForFunction(()=>window.chatWrites===2, null,{timeout:4800});
        assert.equal(await page.evaluate(()=>window.alerts.length),0);
        assert.equal(calls.length,0);
    }),
    check('原来手动隐藏的楼层不受其他总结范围影响',async({page})=>{
        await page.waitForFunction(()=>document.querySelector('#as-total').value==='6');
        assert.equal(await page.evaluate(()=>window.c.chat[1].is_system),true);
    }),
    check('Vertex 旧上限不生效，测试、总结与脉络请求均不传上限',async({page,$,arc})=>{
        const requests=[];
        await page.route('**/api/backends/chat-completions/generate',async r=>{
            const data=r.request().postDataJSON();
            requests.push(data);
            await r.fulfill({json:{candidates:[{finishReason:'STOP',content:{parts:[{text:'OK'}]}}]}});
        });
        assert.equal(await $('[id$="-vertex-max-tokens"]').count(),0);
        for (const key of ['as','arc']) {
            if (key==='arc') await arc();
            await $('#'+key+'-site-sel').selectOption('vertex');
            await $('#'+key+'-test').tap();
            await $('#'+key+'-api-status').filter({hasText:'连接成功'}).waitFor();
            await $('#'+key+'-manual-s').fill('0');await $('#'+key+'-manual-e').fill('3');
            await $('#'+key+'-run-manual').tap();
            await $('#'+key+'-status').filter({hasText:'正在重试'}).waitFor();
            await $('#'+key+'-stop').tap();
            await $('#'+key+'-status').filter({hasText:'已停止'}).waitFor();
        }
        assert.equal(requests.length,4);
        for(const body of requests){
            assert.equal(body.chat_completion_source,'vertexai');
            for(const field of ['max_tokens','max_completion_tokens','maxOutputTokens','max_output_tokens','max_new_tokens'])
                assert.ok(!Object.hasOwn(body,field));
        }
    }),
    check('连续编辑两个提示词，先保存的改动不会丢失',async({page,$})=>{
        await page.evaluate(()=>{
            window.c.saveSettingsDebounced=()=>new Promise(resolve=>{setTimeout(resolve,80)});
            for(const [id,value] of [['as-break-armor','新协议'],['as-summary-prompt','新规则']]){
                const field=document.getElementById(id);
                field.value=value;
                field.dispatchEvent(new Event('change'));
            }
        });
        await page.waitForFunction(()=>window.cfg.asCfg.summaryPrompt==='新规则');
        await $('#as-close').tap();
        await $('#jijishouzha-wand').evaluate(el=>el.click());
        assert.equal(await $('#as-break-armor').inputValue(),'新协议');
        assert.equal(await $('#as-summary-prompt').inputValue(),'新规则');
    }),
    check('模型列表请求与正文生成相互独立，响应头返回后仍可停止',async({page,$,send})=>{
        await page.evaluate(()=>{
            const fetch=window.fetch.bind(window);
            window.fetch=(url,options)=>{
                if(!String(url).endsWith('/chat/completions'))return fetch(url,options);
                return Promise.resolve({ok:true,text:()=>new Promise((resolve,reject)=>{
                    window.bodyPending=true;
                    options.signal.addEventListener('abort',()=>{
                        window.bodyStopped=true;
                        reject(Error('aborted'));
                    });
                })});
            };
        });
        await $('#as-manual-s').fill('0');await $('#as-manual-e').fill('3');
        await $('#as-run-manual').tap();
        await page.waitForFunction(()=>window.bodyPending);
        await $('#as-fetch-models').tap();
        await send({json:{data:[{id:'m'}]}});
        await $('#as-stop').tap();
        await page.waitForFunction(()=>window.bodyStopped);
        assert.equal(await page.evaluate(()=>window.alerts.length),0);
    }),
    check('回读暂时失败不重复写入或调用模型',async({page,$,send,calls,errors})=>{
        let reads=0;
        await page.evaluate(()=>{
            window.saves=0;
            window.c.saveWorldInfo=async(_,next)=>{window.saves++;window.book=structuredClone(next)};
        });
        await page.route('**/api/worldinfo/get',async route=>{
            if(++reads===2)return route.fulfill({status:503,body:'retry'});
            await route.fulfill({json:await page.evaluate(()=>window.book)});
        });
        await $('#as-manual-s').fill('0');await $('#as-manual-e').fill('3');
        await $('#as-run-manual').tap();
        await send({json:{choices:[{finish_reason:'stop',message:{content:'<think>过程</think>[下午、书店]：两人决定在下周五一起去书店购买几本喜欢的小说，约定下午两点见面。'}}]}});
        await $('#as-status').filter({hasText:'已总结并隐藏'}).waitFor({timeout:6000});
        assert.equal(calls.length,0);
        assert.equal(await page.evaluate(()=>window.saves),1);
        assert.match(errors.shift(),/server responded with a status of 503/); // injected on the first read-back
        assert.doesNotMatch(await page.evaluate(()=>window.book.entries[3].content),/过程/);
        assert.equal(await page.evaluate(()=>window.alerts.length),0);
    }),
    check('重建到末批时前文被编辑，整次结果作废',async({page,arc,rebuild,send,status,old,saved})=>{
        await arc();await rebuild();await send(valid(1));await status('正在重建 4-5楼');
        await page.evaluate(()=>{window.c.chat[0].mes='后来修改了原文'});
        await send(valid(2));await status('楼层已变化');
        assert.deepEqual((await saved()).asArcLedger,old.asArcLedger);
        assert.equal(await page.evaluate(()=>window.alerts.length),0);
    }),
    check('脉络返回无效对象时重试且不写入乱码',async({page,arc,$,send,status,saved})=>{
        await arc();await $('#arc-manual-s').fill('0');await $('#arc-manual-e').fill('3');
        await $('#arc-run-manual').tap();await send(answer({thread:[{}],items:[]}));
        await status('正在重试提取');await send(valid(1));await status('已提取并保存到变量');
        assert.doesNotMatch((await saved()).asArcInjection,/object Object/);
        assert.equal(await page.evaluate(()=>window.alerts.length),0);
    })
 ]);
 }finally{await browser.close()}
 if(failed)throw Error(failed+' failed');
}
main().catch(err=>{console.error(err.message);process.exitCode=1});
