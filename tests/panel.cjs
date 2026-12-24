// Run with Node and Playwright installed. CHROMIUM_PATH optionally points to a local Chromium.
const {chromium}=require('playwright')
const path=require("node:path"), assert=require("node:assert/strict")
const html=`<!doctype html><html lang="zh-CN"><head><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="/style.css"><style>body { margin:0; background:#eceff7 } #extensions_settings2,#extensionsMenu,#chat { position:fixed; left:-150%; } </style>
</head><body><div id="extensions_settings2"></div><div id="extensionsMenu"></div><div id="chat">聊天</div>
<script>
const context = {
  name1: '小雨', name2: '林夏', chatId:'journal-fixture', characterId:0,
  chat:Array.from({length:24},(_,i)=>({name:i%2?'小雨':'林夏',is_user:!!(i%2),mes:'一起去拍毕业照吧。'})),
  chatMetadata:{},extensionSettings:{},characters:[{name:'林夏',data:{extensions:{world:'青春'}}}],
  getWorldInfoNames:()=>['青春'], loadWorldInfo:async()=>({entries:{}}),
  saveSettingsDebounced(){},saveMetadataDebounced(){},eventSource:{on(){}},eventTypes:{},
  getRequestHeaders:()=>({})
}
window.SillyTavern = {getContext:()=>context}
</script><script type="module" src="/index.js"></script></body></html>`
const mockWorld='export const METADATA_KEY="world",worldInfoCache=new Map(),selected_world_info=[],world_info_position={after:1},createWorldInfoEntry=(_,data)=>{const uid=Object.keys(data.entries).length;return data.entries[uid]={uid}};'
async function fixture(browser,errors,width=390,height=840,scale=1,setup="") {
  const page=await browser.newPage({viewport:{width,height},deviceScaleFactor:scale,isMobile:width<720,hasTouch:width<720,locale:'zh-CN'})
  page.setDefaultTimeout(3500)
  page.on("pageerror",err=>errors.push(err.message))
  page.on("console",m=>{ if(m.type()==="error") errors.push(m.text()) })
  await page.route('**/*',r=>{
    const name=new URL(r.request().url()).pathname.slice(1)
    if(!name) return r.fulfill({contentType:'text/html; charset=utf-8',body:html.replace('window.SillyTavern =',setup+';window.SillyTavern =')})
    if(name==='world-info.js') return r.fulfill({contentType:'text/javascript',body:mockWorld})
    if(/^(?:index\.js|tavern\.js|style\.css|panel\.html|worldbook\.js|icon\.png)$/.test(name)) return r.fulfill({path:path.resolve(__dirname,"..",name)})
    throw Error("Unexpected request: "+name)
  })
  await page.goto('https://journal.test/')
  await page.waitForFunction(()=>document.querySelector('#as-ball-toggle')?.title.includes('点击'))
  await page.locator('#as-ball').click()
  await page.waitForSelector('#as-panel.show')
  await page.evaluate(()=>document.fonts.ready)
  return page
}

async function typography(page) {
  return page.evaluate(()=>Array.from(document.querySelectorAll(
    '#as-panel *, #jijishouzha-entry b, #jijishouzha-wand span, #as-big-box *, .arc-edit-dialog *'
  ),el=>{
    const s=getComputedStyle(el)
    return [s.fontFamily,s.fontSize,s.fontWeight,s.lineHeight,s.fontStyle,s.letterSpacing]
  }))
}

async function checkLayout(page,width,height) {
  await page.setViewportSize({width,height})
  const overflow=await page.evaluate(()=>{
    const names=[]
    const panel=document.querySelector('#as-panel').getBoundingClientRect()
    if(panel.left<0 || panel.right>innerWidth || panel.top<0 || panel.bottom>innerHeight) names.push('panel')
    for(const el of document.querySelectorAll('#as-panel-head,#as-panel-body,.as-pane,.as-vtab,.as-main-btns,.as-row,.as-btns,.as-grid2')) {
      if(el.scrollWidth>el.clientWidth+1) names.push(el.id||el.className)
    }
    return names
  })
  assert.deepEqual(overflow,[],String(width))
}

async function main() {
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH})
  const errors=[]
  try {
    const page=await fixture(browser,errors)
    const $=selector=>page.locator(selector)
    const mode=()=>$('#as-panel').getAttribute('data-theme')
    // The first tap after opening from the orb should reach the header.
    await $('#as-theme').click()
    assert.equal(await mode(),'night')
    assert.equal(await $('#as-theme').getAttribute('aria-label'),'切换到日间模式')
    await $('#as-theme').click()
    assert.equal(await mode(),'day')
    for(const on of [false,true]) {
      await $('#as-ball-toggle').click()
      assert.equal(await $('#as-ball').isVisible(),on)
      assert.equal(await $('#as-ball-toggle').getAttribute('aria-pressed'),String(on))
      assert.equal(await $('#as-ball-toggle .as-mark').count(),1)
    }
    assert.equal(await $('#as-total').inputValue(),'24')
    assert.equal(await page.evaluate(()=>document.fonts.size),0)
    const original=await typography(page)
    assert.ok(original.every(([family])=>family.includes('PingFang SC')))
    await page.addStyleTag({content:`
      html:root,body { --mainFontFamily:monospace!important }
      body,body :is(input,textarea,select,button,label,option,.ch_name .name_text,.menu_button,.inline-drawer-header b):not([class*="fa-"],.fa,.icon,code,pre,kbd,samp,pre *,code *,[class*="icon-"]) { font-family:monospace!important }
      body *,#as-panel *,#as-big-box *,.arc-edit-dialog * { font:italic 900 28px/3 monospace!important;letter-spacing:4px!important }
    `})
    assert.deepEqual(await typography(page),original)
    assert.equal(await $('#chat').evaluate(el=>getComputedStyle(el).fontFamily),'monospace')
    for(const view of ['sum','arc']) {
      await $('[data-view="'+view+'"]').click()
      assert.ok(await $('#as-view-'+view).isVisible())
      for(const w of [320,360,375,390,393,430,720,1024]) {
        await checkLayout(page,w,w===720?380:820)
      }
      await checkLayout(page,390,840)
      if(view==='sum') {
        await $('.as-bigbtn[data-target="as-summary-prompt"]').click()
        assert.equal(await $('#as-big-overlay').getAttribute('data-theme'),'day')
        assert.ok((await typography(page)).every(([f])=>f.includes('PingFang SC')))
        assert.equal(await $('#as-big-ta').evaluate(el=>getComputedStyle(el).lineHeight),'24px')
        await $('#as-big-cancel').click()
        await $('#as-theme').click()
      } else {
        await $('#arc-thread-add').fill('一起去拍毕业照。')
        await $('#arc-thread-addbtn').click()
        await $('#arc-thread-list .arc-edit').click()
        assert.equal(await $('.arc-edit-overlay').getAttribute('data-theme'),'night')
        assert.ok((await typography(page)).every(([f])=>f.includes('PingFang SC')))
        await $('.arc-edit-dialog textarea').press('Escape')
      }
    }
    await $('#as-close').click()
    assert.equal(await $('#as-panel').isVisible(),false)
    await page.reload()
    await page.waitForFunction(()=>document.querySelector('#as-ball-toggle')?.title.includes('点击'))
    await $('#jijishouzha-wand').evaluate(el=>el.click())
    assert.ok(await $('#as-view-arc').isVisible())
    assert.equal(await mode(),'night')
    assert.deepEqual(errors,[])
    console.log('OK: fonts, global theme, dialogs, header, tab persistence, 8 viewport widths')
  } finally {
    await browser.close()
  }
}
module.exports={fixture,checkLayout}
if(require.main===module) main().catch(error=>{console.error(error);process.exitCode=1})
