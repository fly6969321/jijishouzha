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
        asStructureBad:()=>'', asBadArcOut:()=>'', asRetryableError:()=>true, AS_TRIES:3, asDelay:async()=>{},
        asApiTag:()=>'st:first|a', arcApiTag:()=>'st:first|a',
        clearFail:async()=>{}, loadProgress:async()=>({}), saveProgress:async()=>{},
        writeSummaryEntry:async()=>events.push('summary'), hideRange:async()=>events.push('hidden'),
        arcWriteChunk:async()=>events.push('arc'),
        findRange:async(s,e)=>chat.slice(s,e+1).map((m,i)=>sandbox.toTavoMsg(m,i+s)),
    };
    const slice=(a,b)=>raw.slice(raw.indexOf(a),raw.indexOf(b,raw.indexOf(a)));
    const code = [
        slice('function chatIdOf(', 'var lbSource'), slice('function msgArr(', 'function msgFind('),
        slice('function speakerOf(', 'function parseEntryRange('), slice('function asSummarizeValid(', 'function asArcBad('),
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
