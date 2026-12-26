import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadTavernSites, getTavernModels, requestTavern, tavernIssue } from '../tavern.js';

const messages = [{role:'user',content:'测试'}];
function fixture(t, profiles = []) {
    const c = {
        mainApi:'openai', proxies:[], getRequestHeaders:()=>({}),
        extensionSettings:{connectionManager:{profiles}},
        chatCompletionSettings:{chat_completion_source:'custom', custom_url:'https://story.test/v1', custom_model:'story'},
        CONNECT_API_MAP:{custom:{selected:'openai',source:'custom'}, local:{selected:'textgenerationwebui',type:'llamacpp'}},
    };
    const calls = [], context = () => c, signal = new AbortController().signal;
    const answer = {choices:[{finish_reason:'stop',message:{content:'好'}}]};
    t.mock.method(globalThis, 'fetch', async (path, options) => {
        calls.push({path, body:JSON.parse(options.body)});
        return Response.json(path.endsWith('/status') ? {data:[{id:'b'},'b',{id:'a'}]} : answer);
    });
    return {c, context, calls, signal, answer};
}

test('当前连接选择独立模型，正文换模后仍可用', async t => {
    const {c, context, calls, signal} = fixture(t);
    const [{id}] = await loadTavernSites(c);
    assert.deepEqual((await getTavernModels(context, id, signal)).models, ['a','b']);
    c.chatCompletionSettings.custom_model = 'new-story';
    assert.equal(await requestTavern(context, {siteId:id,apiModel:'b'}, messages, signal), '好');
    assert.equal(calls[0].body.messages, undefined);
    assert.equal(calls[1].body.custom_url, calls[0].body.custom_url);
    assert.equal(calls[1].body.model, 'b');
    assert.equal(c.chatCompletionSettings.custom_model, 'new-story');
});

test('新版自定义配置沿用已绑定凭据，并使用该配置提供的本地列表', async t => {
    const snapshot = {
        version:1, settings:{custom_url:'https://saved.test/v1',custom_model:'a'},
        auth:{mode:'bearer',required:true},credential:{mode:'reference',id:'saved-ref',endpoint:'https://saved.test/v1'},
        models:{mode:'manual',suggestions:[{id:'a',label:'模型 A'},{id:'b'}]},
    };
    const {c,context,calls,signal} = fixture(t, [
        {id:'saved',name:'我的站点',api:'custom','custom-connection':snapshot},
        {id:'excluded',api:'custom','custom-connection':{version:1,excluded:true}},
    ]);
    const sites = await loadTavernSites(c);
    assert.equal(sites.length,2);
    assert.doesNotMatch(JSON.stringify(sites), /saved-ref|saved\.test/);
    const siteId = sites[1].id;
    assert.deepEqual(await getTavernModels(context, siteId, signal), {models:['a','b'],local:true});
    assert.equal(calls.length,0);
    await requestTavern(context,{siteId,apiModel:'b'},messages,signal);
    assert.deepEqual(calls[0].body.custom_auth, {version:1,auth:snapshot.auth,credential:snapshot.credential});
    assert.equal(calls[0].body.model,'b');
    assert.equal(calls[0].body.custom_url,snapshot.settings.custom_url);
    assert.equal(snapshot.settings.custom_model,'a');
});

test('缺少密钥绑定的其他自定义站点不能借用当前密钥', async t => {
    const {c,context,calls,signal} = fixture(t,[{id:'other',api:'custom','api-url':'https://other.test/v1'}]);
    const [, {id}] = await loadTavernSites(c);
    await assert.rejects(getTavernModels(context,id,signal),/未绑定/);
    await assert.rejects(requestTavern(context,{siteId:id,apiModel:'b'},messages,signal),/未绑定/);
    assert.equal(calls.length,0);
});

test('地址在请求期间更改时丢弃响应，后续调用保持停用', async t => {
    const {c,context,calls,signal} = fixture(t);
    const [{id}] = await loadTavernSites(c);
    const cfg = {siteId:id,apiModel:'a'};
    const response = requestTavern(context,cfg,messages,signal);
    c.chatCompletionSettings.custom_url = 'https://next.test/v1';
    await assert.rejects(response,/更改或删除/);
    assert.match(tavernIssue(c,cfg),/更改或删除/);
    await assert.rejects(getTavernModels(context,id,signal),/更改或删除/);
    assert.equal(calls.length,1);
});

test('文本补全拉取与生成使用同一个酒馆配置，选模传给酒馆服务', async t => {
    const {c,context,calls,signal} = fixture(t,[{id:'local',api:'local','api-url':'http://localhost:8080',model:'base'}]);
    let params;
    c.ConnectionManagerRequestService = {sendRequest:async (...args)=>{params=args;return {choices:[{text:'文本'}]}}};
    const [, {id}] = await loadTavernSites(c);
    await getTavernModels(context,id,signal);
    assert.equal(calls[0].path,'/api/backends/text-completions/status');
    assert.deepEqual(calls[0].body,{api_type:'llamacpp',api_server:'http://localhost:8080'});
    assert.equal(await requestTavern(context,{siteId:id,apiModel:'b'},messages,signal),'文本');
    assert.equal(params[0],'local');
    assert.equal(params[2],undefined);
    assert.equal(params[4].model,'b');
});

test('过滤思考内容，拒绝写入截断的回复', async t => {
    const {c,context,signal,answer} = fixture(t);
    const [{id}] = await loadTavernSites(c);
    const cfg = {siteId:id,apiModel:'b'};
    delete answer.choices;
    answer.candidates = [{finishReason:'STOP',content:{parts:[{thought:true,text:'思考'},{text:'正文'}]}}];
    assert.equal(await requestTavern(context,cfg,messages,signal),'正文');
    answer.candidates[0].finishReason = 'MAX_TOKENS';
    await assert.rejects(requestTavern(context,cfg,messages,signal),/未正常结束/);
});

function checkNoLimit(payload) {
    for (const field of ['max_tokens','max_completion_tokens','max_new_tokens','max_output_tokens','maxOutputTokens','n_predict','num_predict']) {
        assert.ok(!Object.hasOwn(payload,field), 'unexpected field ' + field);
    }
}
test('酒馆聊天补全的生成与连接测试均省略输出限制',async t=>{
    const {c,context,calls,signal}=fixture(t);
    for (const source of ['openai','claude','vertexai','makersuite','minimax','custom']) {
        c.chatCompletionSettings.chat_completion_source=source;
        const [{id}]=await loadTavernSites(c);
        for (const prompt of [messages,[{role:'user',content:'Reply with OK.'}]]) {
            await requestTavern(context,{siteId:id,apiModel:'provider-default'},prompt,signal);
            checkNoLimit(calls.at(-1).body);
            assert.equal(calls.at(-1).body.chat_completion_source,source);
        }
    }
});
test('酒馆当前文本补全请求省略长度参数',async t=>{
    const {c,context,signal,answer}=fixture(t);
    c.mainApi='textgenerationwebui';
    c.textCompletionSettings={type:'llamacpp'};
    c.getTextGenServer=()=> 'http://localhost:8080';
    c.TextCompletionService={processRequest:async data=>{checkNoLimit(data);return answer}};
    const site=(await loadTavernSites(c)).find(s=>s.name.includes('llamacpp'));
    assert.equal(await requestTavern(context,{siteId:site.id,apiModel:'fixture'},messages,signal),'好');
});
