// Exercise the extension's real request and write paths with delayed model replies.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const raw = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
function fixture() {
    const chat = [{ name: '甲', mes: '原文', swipe_id: 0 }, { name: '乙', mes: '下文' }];
    const events = [];
    const sandbox = { chat, events, ctx: () => ({chat, chatId:'c'}), FLOOR_BASE:0, HOST_WIN:{}, state:{}, arcState:{},
        arcGuard:async()=>{}, getChatAsync: async()=>({id:'c',messageCount:chat.length}),
        arcPrimary:()=>({id:'chat:c'}), primaryLorebook:()=>({id:'book'}), chatName:()=> 'c',
        pickLorebook:async()=> 'book', arcContextText:()=>'', arcBookGet:async()=>({revision:0}),
        cleanMessageText:m=>m.content, arcCleanMessageText:m=>m.content, asCheckModelText:text=>({text}),
        asStructureBad:()=>'', asBadArcOut:()=>'', asDelay:async()=>{},
        asApiTag:()=>'st:first|a', arcApiTag:()=>'st:first|a',
        clearFail:async()=>{}, loadProgress:async()=>({}), saveProgress:async()=>{},
        writeSummaryEntry:async()=>events.push('summary'), hideRange:async()=>events.push('hidden'),
        arcWriteChunk:async()=>events.push('arc'),
        findRange:async(s,e)=>chat.slice(s,e+1).map((m,i)=>sandbox.toTavoMsg(m,i+s)),
    };
    const slice=(a,b)=>raw.slice(raw.indexOf(a),raw.indexOf(b,raw.indexOf(a)));
    const code = [
        slice('function chatIdOf(', 'var lbSource'), slice('function msgArr(', 'function msgFind('),
        slice('function speakerOf(', 'function parseEntryRange('), slice('function batchRetry(', 'function asArcBad('),
        slice('function asArcCallValid(', 'function asSplitBlocks('),slice('async function summarizeChunk(', 'async function prepareSummary('),
        slice('function arcBuildBlock(', 'function arcRun('),
    ].join('\n');
    vm.runInNewContext(code, sandbox);
    sandbox.run=arc=>arc ? sandbox.arcExtractChunk(0,0) : sandbox.summarizeChunk(0,0,'small',{},sandbox.chatScope(()=>sandbox.state.aborted));
    return sandbox;
}
for (const arc of [false,true]) {
    const label=arc?'脉络':'总结';
    for (const [name,change] of [
        ['编辑',c=>{c[0].mes='新内容'}],['删除',c=>c.shift()],['同文重摇',c=>{c[0].swipe_id++}],
    ]) test(label+'等待期间'+name+'后丢弃旧结果', async()=>{
        const f=fixture();
        f.callChatCompletion=f.arcCallApi=async()=>{change(f.chat);return {thread:[],items:[]}};
        await assert.rejects(f.run(arc),/楼层.*变化/);
        assert.deepEqual(f.events,[]);
    });
    test(label+'不受范围外新消息或仅隐藏标记影响', async()=>{
        const f=fixture();
        f.callChatCompletion=f.arcCallApi=async()=>{f.chat[0].is_system=true;f.chat.push({mes:'新楼'});return {thread:[],items:[]}};
        await f.run(arc);
        assert.deepEqual(f.events,arc?['arc']:['summary','hidden']);
    });
    for (const recovers of [true,false]) {
        test(label+(recovers?'首次请求失败后重试成功，不弹窗':'两次请求失败只弹窗一次'),async()=>{
            const f=fixture(), owner=arc?f.arcState:f.state;
            const notices=[], retries=[];
            owner.range='0楼';
            owner.onRetry=saving=>retries.push(saving);
            owner.onFailure=(error,range,title)=>notices.push([error.message,range,title]);
            let calls=0;
            f.callChatCompletion=f.arcCallApi=async()=>{
                if (++calls===1) throw Error('HTTP 400');
                if (!recovers) throw Error('超时');
                return {thread:[],items:[]};
            };
            if (recovers) await f.run(arc);
            else await assert.rejects(f.run(arc),/超时/);
            assert.equal(calls,2);
            assert.deepEqual(retries,[false]);
            assert.deepEqual(notices,recovers?[]:[['超时','0楼',arc?'脉络提取失败':'总结失败']]);
            assert.deepEqual(f.events,recovers?(arc?['arc']:['summary','hidden']):[]);
        });
    }
    test(label+'生成和写入共用一次重试机会',async()=>{
        const f=fixture(), owner=arc?f.arcState:f.state;
        let writes=0, notices=0, calls=0;
        owner.onFailure=()=>notices++;
        const retry=f.batchRetry(owner,f.chatScope(),'失败','0楼');
        await retry(async()=>{if (++calls===1) throw Error('生成失败')});
        await assert.rejects(retry(async()=>{writes++;throw Error('写入失败')},true),/写入失败/);
        assert.equal(calls,2);
        assert.equal(writes,1);
        assert.equal(notices,1);
    });
    for (const switchChat of [true,false]) test(label+'重试时'+(switchChat?'切换聊天':'编辑原文')+'不再请求或弹窗',async()=>{
        const f=fixture(), owner=arc?f.arcState:f.state;
        let calls=0, notices=0;
        owner.onFailure=()=>notices++;
        f.callChatCompletion=f.arcCallApi=async()=>{calls++;throw Error('首轮失败')};
        f.asDelay=async()=>{
            if (switchChat) f.ctx=()=>({chatId:'changed',chat:[]});
            else f.chat[0].mes='已修改';
        };
        await assert.rejects(f.run(arc),switchChat?/聊天已切换/:/楼层已变化/);
        assert.equal(calls,1);
        assert.equal(notices,0);
        assert.deepEqual(f.events,[]);
    });
    test(label+'重试间隙点停止后不再发送请求',async()=>{
        const f=fixture(); let calls=0;
        f.callChatCompletion=f.arcCallApi=async()=>{calls++;throw Error('暂时不可用')};
        f.asDelay=async()=>{f.state.aborted=f.arcState.aborted=true};
        await assert.rejects(f.run(arc),/停止/);
        assert.equal(calls,1);
    });
    test(label+'重试间隙换站时不会把正文发给新站点',async()=>{
        const f=fixture(); let calls=0;
        f.callChatCompletion=f.arcCallApi=async()=>{calls++;throw Error('HTTP 503')};
        f.asDelay=async()=>{f.asApiTag=f.arcApiTag=()=>'st:second|a'};
        await assert.rejects(f.run(arc),/站点或模型已切换/);
        assert.equal(calls,1);
        assert.deepEqual(f.events,[]);
    });
}

for (const part of ['进度','隐藏记录']) test('总结'+part+'保存失败后只重试未完成的步骤', async()=>{
    const f=fixture();
    const code=raw.slice(raw.indexOf('async function hideRange('),raw.indexOf('function reconcileCore('));
    vm.runInNewContext(code, f);
    let requests=0, progress=0, hidden=0, changes=0, notices=0;
    f.state.onFailure=()=>notices++;
    f.callChatCompletion=async()=>{requests++;return '已生成'};
    f.saveProgress=async()=>{if (++progress===1 && part==='进度') throw Error('进度写入失败')};
    f.loadHidden=async()=>[];
    f.setHiddenFlag=async rows=>{
        changes+=rows.length;
        return {changed:rows.map(m=>({s:m.index,e:m.index})),failed:[]};
    };
    f.saveHidden=async rows=>{
        assert.equal(rows.length,1);
        assert.equal(rows[0].s,0);
        if (++hidden===1 && part==='隐藏记录') throw Error('记录写入失败');
    };
    const result=await f.run(false);
    assert.equal(notices,0);
    assert.equal(requests,1);
    assert.equal(progress,part==='进度'?2:1);
    assert.equal(hidden,part==='隐藏记录'?2:1);
    assert.equal(changes,1);
    assert.equal(result.hidden,1);
    assert.deepEqual(f.events,['summary']);
});
