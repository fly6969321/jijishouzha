// SillyTavern connections are resolved again for every request. Never activate a
// connection profile, write to the host settings, or persist a proxy password.
const prefix = 'st:';
export const isTavernSite = id => typeof id === 'string' && id.startsWith(prefix);
const builtin = new Set(['claude', 'ai21', 'vertexai', 'perplexity', 'zai', 'minimax']);
const proxySources = new Set(['openai', 'claude', 'mistralai', 'makersuite', 'vertexai', 'deepseek', 'xai', 'zai', 'moonshot']);
const regional = { vertexai:'vertexai_region', zai:'zai_endpoint', siliconflow:'siliconflow_endpoint',
    minimax:'minimax_endpoint', pollinations:'pollinations_endpoint' };
const fields = { vertexai:['vertexai_auth_mode','vertexai_express_project_id'],
    azure_openai:['azure_base_url','azure_deployment_name','azure_api_version'],
    workers_ai:['workers_ai_account_id'] };
const unavailable = '酒馆站点已更改或删除，请刷新站点后重新选择';
let host, pendingHost;

export async function loadTavernSites(c) {
    // Some host versions expose the proxy presets only from the OpenAI module.
    if (!c.proxies && !host && (c.chatCompletionSettings || c.extensionSettings?.connectionManager)) {
        pendingHost ??= import('../../../openai.js').catch(() => null);
        host = await pendingHost;
    }
    const all = connections(c);
    const names = new Set(), repeated = new Set();
    for (const item of all) {
        if (names.has(item.name)) repeated.add(item.name);
        names.add(item.name);
    }
    return all.map(({id, name, source, suggested}) => ({
        id, provider:'tavern', suggestion:suggested || '',
        name:repeated.has(name) ? name + ' · ' + source + ' ' + id.slice(-5) : name,
    }));
}

function address(url) {
    try {
        const u = new URL(url);
        if (/^https?:$/.test(u.protocol) && !u.username && !u.password) return u.host;
    } catch {}
    return '';
}

// An endpoint change requires an explicit new choice. Labels and the main
// chat's selected model are deliberately excluded from this identifier.
function siteId(kind, components) {
    let hash = 2166136261;
    for (const ch of JSON.stringify(components)) hash = Math.imul(hash ^ ch.codePointAt(0), 16777619);
    return prefix + kind + ':' + (hash >>> 0).toString(36);
}

function connections(c) {
    const result = [], seen = new Set();
    const s = c.chatCompletionSettings || {};
    const presets = c.proxies ?? host?.proxies ?? [];
    const config = c.extensionSettings || c.extension_settings;
    let profiles = config?.connectionManager?.profiles;
    try { profiles = c.ConnectionManagerRequestService?.getSupportedProfiles?.() ?? profiles; }
    catch { /* Older versions may expose only the settings array. */ }
    if (config?.disabledExtensions?.includes('connection-manager')) profiles = [];
    function add(kind, name, source, {profile, live, proxy, text, server} = {}) {
        const snapshot = profile?.['custom-connection'];
        const custom = source === 'custom';
        const settings = snapshot?.settings || live;
        const url = server || (custom && settings?.custom_url) || profile?.['api-url'] || '';
        const active = custom && (snapshot || live?.custom_provider_state?.active);
        const region = regional[source];
        const id = siteId(kind, [profile?.id, source, text, url, profile?.['secret-id'],
            active?.provider?.id, active?.credential?.mode, active?.credential?.id,
            proxy?.name || profile?.proxy, proxy?.url, region && (profile || live)?.[region],
            ...(fields[source] || []).map(key => (profile || live)?.[key])]);
        if (seen.has(id)) return;
        seen.add(id);
        result.push({ id, name, source, profile, live, proxy, text, url, active,
            suggested:settings?.custom_model && custom ? settings.custom_model : profile?.model || live?.[source + '_model'] });
    }
    const current = s.chat_completion_source;
    if (current && (!c.mainApi || c.mainApi === 'openai') && current !== 'custom') {
        const proxy = proxySources.has(current) && s.reverse_proxy ? {url:s.reverse_proxy, password:s.proxy_password} : null;
        add('live', '当前连接 · ' + (address(proxy?.url) || current), current, {live:s, proxy});
    }
    if (address(s.custom_url)) {
        add('live', (current === 'custom' && (!c.mainApi || c.mainApi === 'openai') ? '当前连接 · ' : '自定义 · ') +
            address(s.custom_url), 'custom', {live:s});
    }
    if (c.mainApi === 'textgenerationwebui' && c.TextCompletionService?.processRequest) {
        const type = c.textCompletionSettings?.type;
        const server = type && c.getTextGenServer?.(type);
        if (server) add('live', '当前连接 · ' + type, type, {text:true, server, live:c.textCompletionSettings});
    }
    for (const p of Array.isArray(profiles) ? profiles : []) {
        if (!p?.id || !p.api || p['custom-connection']?.excluded) continue;
        const route = c.CONNECT_API_MAP?.[p.api];
        const text = route?.selected === 'textgenerationwebui';
        if (text && (!route.type || !c.ConnectionManagerRequestService?.sendRequest)) continue;
        if (!text && (route ? route.selected !== 'openai' : p.mode !== 'cc')) continue;
        const source = text ? route.type : route?.source || p.api;
        const proxy = proxySources.has(source) && p.proxy && p.proxy !== 'None'
            ? presets.find(x => x.name === p.proxy) : null;
        add('profile', p.name || p.id, source, {profile:p, proxy, text});
    }
    for (const proxy of presets) {
        if (!proxy?.name || proxy.name === 'None' || !address(proxy.url)) continue;
        add('proxy', '代理 · ' + proxy.name, 'openai', {proxy});
    }
    return result;
}

function resolve(c, id) {
    const site = connections(c).find(item => item.id === id);
    if (!site) throw Error(unavailable);
    return site;
}

export function tavernIssue(c, cfg) {
    if (!isTavernSite(cfg.siteId)) return '';
    if (!connections(c).some(item => item.id === cfg.siteId)) return unavailable;
    if (!cfg.apiModel?.trim()) return '请先在 API 设置中选择酒馆模型';
    return '';
}

function routeBody(c, site) {
    const {profile:p, live, proxy, source, text, url, active} = site;
    const attrs = p || live || {};
    const body = text ? {api_type:source, api_server:url} : {chat_completion_source:source};
    if (p?.['secret-id']) body.secret_id = p['secret-id'];
    if (text) {
        if (!url) throw Error('请先在酒馆连接配置中保存文本补全地址');
        return body;
    }
    if (source === 'custom') {
        if (!address(url)) throw Error('所选酒馆配置缺少有效的 API 地址');
        body.custom_url = url;
        if (active) {
            if (active.credential?.mode === 'unbound' || !active.credential || !active.auth ||
                (active.auth.mode !== 'none' && active.auth.required && active.credential.mode === 'none'))
                throw Error('请先在酒馆为该站点绑定密钥');
            body.custom_auth = {version:1, auth:active.auth, credential:active.credential};
            delete body.secret_id;
        } else if (p && !body.secret_id && url !== c.chatCompletionSettings?.custom_url) {
            throw Error('该连接未绑定密钥，请在酒馆连接管理器中更新该站点');
        }
        const settings = p?.['custom-connection']?.settings || live || {};
        for (const key of ['custom_include_headers','custom_include_body','custom_exclude_body','custom_prompt_post_processing']) {
            if (settings[key]) body[key] = c.substituteParams?.(settings[key]) ?? settings[key];
        }
        if (p?.['prompt-post-processing'] && !body.custom_prompt_post_processing)
            body.custom_prompt_post_processing = p['prompt-post-processing'];
    }
    if (proxySources.has(source) && (proxy || (p?.proxy && p.proxy !== 'None'))) {
        if (!address(proxy?.url)) throw Error('酒馆代理配置不可用，请重新选择站点');
        body.reverse_proxy = proxy.url;
        body.proxy_password = proxy.password || '';
    }
    const region = regional[source];
    if (region && (url || attrs[region])) body[region] = url || attrs[region];
    for (const key of fields[source] || []) if (attrs[key]) body[key] = attrs[key];
    return body;
}

export function modelNames(data) {
    const items = data?.data?.data ?? data?.data?.models ?? data?.data ?? data?.models ?? data;
    if (!Array.isArray(items)) return [];
    const ids = items.map(x => typeof x === 'string' ? x : x?.id || x?.value || x?.model || x?.name)
        .filter(x => typeof x === 'string').map(x => x.trim())
        .filter(x => x && !x.startsWith('__') && x !== 'OR_Website' && !/[\r\n]/.test(x));
    return [...new Set(ids)].sort((a,b) => a.localeCompare(b));
}

async function post(c, text, action, body, signal) {
    if (!c.getRequestHeaders) throw Error('无法读取酒馆请求设置，请刷新页面');
    const endpoint = '/api/backends/' + (text ? 'text' : 'chat') + '-completions/' + action;
    const response = await fetch(endpoint, {
        method:'POST', headers:c.getRequestHeaders(), credentials:'same-origin',
        body:JSON.stringify(body), cache:'no-store', signal,
    });
    if (!response.ok) throw Error('HTTP ' + response.status + '，请检查所选酒馆站点');
    const data = await response.json().catch(() => { throw Error('酒馆站点响应不是有效 JSON'); });
    if (data?.error || data?.quota_error) throw Error('酒馆站点请求失败，请检查连接、模型和额度');
    return data;
}

export async function getTavernModels(context, id, signal) {
    const c = context(), site = resolve(c, id), body = routeBody(c, site);
    let result;
    if (site.active?.models?.mode === 'manual') {
        result = {models:modelNames(site.active.models.suggestions), local:true};
    } else if (!site.text && builtin.has(site.source)) {
        const select = document.getElementById('model_' + site.source + '_select');
        const options = Array.from(select?.options || []).filter(o => !o.disabled && !o.closest('optgroup[disabled]'));
        result = {models:modelNames(options.map(o => o.value)), local:true};
    } else {
        const data = await post(c, site.text, 'status', body, signal);
        result = {models:modelNames(data)};
    }
    signal.throwIfAborted();
    resolve(context(), id);
    if (!result.models.length) throw Error('该站点没有返回可用模型，请手动输入模型名');
    return result;
}

function content(data) {
    const choice = data?.choices?.[0], candidate = data?.candidates?.[0];
    const reason = choice?.finish_reason || candidate?.finishReason || data?.stop_reason;
    if (reason && !['stop','STOP','end_turn','stop_sequence'].includes(reason))
        throw Error('模型输出未正常结束，结果未保存');
    const value = choice?.message?.content ?? choice?.text ?? candidate?.content?.parts ?? data?.content ?? data?.results?.[0]?.text;
    const answer = Array.isArray(value) ? value.filter(p => !p?.thought && (!p?.type || p.type === 'text'))
        .map(p => p?.text || '').join('') : value;
    if (typeof answer !== 'string' || !answer.trim()) throw Error('酒馆站点未返回有效正文');
    return answer.trim();
}

// Keep listing and inference bound to the same endpoint, even if the main
// story changes model or the user replaces a profile while a request runs.
export async function requestTavern(context, cfg, messages, signal, test = false) {
    const c = context(), site = resolve(c, cfg.siteId), body = routeBody(c, site);
    const model = cfg.apiModel?.trim();
    if (!model) throw Error('请先选择酒馆模型');
    signal.throwIfAborted();
    let data;
    const limit = test ? 128 : 8192;
    if (site.text && site.profile) {
        data = await c.ConnectionManagerRequestService.sendRequest(site.profile.id, messages, limit,
            {stream:false, signal, extractData:false, includePreset:false, includeInstruct:false}, {model});
    } else if (site.text) {
        data = await c.TextCompletionService.processRequest({...body, model, prompt:messages, stream:false, max_tokens:limit}, {}, false, signal);
    } else {
        const payload = {...body, model, messages, type:'quiet', stream:false, use_sysprompt:true, include_reasoning:false};
        if (test || ['claude','vertexai','makersuite','minimax'].includes(site.source)) payload.max_tokens = limit;
        data = await post(c, false, 'generate', payload, signal);
    }
    signal.throwIfAborted();
    resolve(context(), cfg.siteId);
    return content(data);
}
