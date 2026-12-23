import {test as base, expect} from '@playwright/test'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {mkdir} from 'node:fs/promises'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
const parent=resolve('..'), evidence=resolve(parent,'light-browser-evidence')
const reference=process.env.LABEL_REFERENCE_HTML && pathToFileURL(resolve(process.env.LABEL_REFERENCE_HTML)).href
if(process.env.CHROMIUM_PATH)base.use({launchOptions:{executablePath:process.env.CHROMIUM_PATH,args:['--no-sandbox','--disable-dev-shm-usage']}})
const test=base.extend({demo:async ({},use)=>{
 const child=spawn(process.execPath,['demo/server.mjs'],{env:{...process.env,HOST:'127.0.0.1',PORT:'0',LABEL_DB:':memory:',LABEL_OPERATOR_TOKEN:'',LABEL_VIEWER_TOKEN:'',LABEL_PUBLIC_ORIGIN:''}})
 try{
  const url=await new Promise((res,rej)=>{child.once('error',rej);child.once('exit',code=>rej(Error('demo exit '+code)));child.stdout.on('data',x=>{const m=String(x).match(/http:\/\/127\.0\.0\.1:\d+/);if(m)res(m[0])})})
  await use(url)
 }finally{if(child.exitCode===null){const exit=once(child,'exit');child.kill();await exit}}
}})
const codes=['90000000002001','90000000002002','90000000002003']
const parts=['屏幕','后置摄像头','中框']
const row=(page,code)=>page.locator('.xRow').filter({hasText:code})
const save=async(page,name)=>{if(!process.env.LABEL_SCREENSHOTS)return;await mkdir(evidence,{recursive:true});await page.screenshot({path:resolve(evidence,name+'.png'),animations:'disabled'})}
async function open(page,demo,orderId,captureOutput=false){
 const prints=[],external=[];let seed
 await page.addInitScript(captureOutput=>{
  const unplanned=()=>{window.localUnexpectedOutput=(window.localUnexpectedOutput??0)+1;throw Error('Unexpected printer or external window')}
  window.print=unplanned
  window.localLabels=[]
  if(captureOutput){
   const realOpen=window.open.bind(window)
   window.open=(url,...args)=>{
    if(url!=='')return unplanned()
    const popup=realOpen(url,...args)
    popup.print=()=>{window.localLabels.push([...popup.document.querySelectorAll('.label-code')].map(label=>label.textContent))}
    return popup
   }
  }else window.open=unplanned
  Object.defineProperty(navigator,'bluetooth',{value:undefined})
 },captureOutput)
 await page.route('**/*',async r=>{
  const u=new URL(r.request().url())
  if(u.origin!==demo){external.push(u.href);return r.abort()}
  if(u.pathname.startsWith('/api/label-print/')&&r.request().method()!=='GET'){
   prints.push(r.request().postDataJSON())
   if(captureOutput&&u.pathname==='/api/label-print/confirm')return r.fulfill({json:{result:{count:prints.at(-1).ids.length}}})
   return r.abort()
  }
  if(u.pathname==='/api/session')return r.fulfill({json:{user:{id:1,username:'离线演示'}}})
  if(u.pathname==='/api/label-print/jobs'){
   if(!seed){const response=await r.fetch();const data=await response.json();if(!data.items?.length)return r.fulfill({response});seed=data.items[0]}
   const q=(u.searchParams.get('q')??'').toLowerCase()
   const items=codes.map((code,i)=>({...seed,id:'test-fixture-'+i,code,part:parts[i],model:i===2?'iPhone 14':'iPhone 15',grade:i===1?'B':'A',price:[480,215,120][i],prints:i===2?1:0})).filter(x=>!q||[x.part,x.code,x.model].join(' ').toLowerCase().includes(q))
   return r.fulfill({json:{items,total:items.length,page:1,pageSize:50}})
  }
  return r.continue()
 })
 await page.goto(demo+'/?source=parts'+(orderId?'&orderId='+orderId:''))
 await expect(page.locator('.xRow')).toHaveCount(3)
 return {prints,external}
}
for(const width of [300,320,375,390,430,1440])test('首屏、底栏和宽 '+width,async({browser,demo})=>{
 const context=await browser.newContext({viewport:{width,height:844},isMobile:width<760,hasTouch:width<760})
 try{
  const ref=reference?await context.newPage():null; if(ref){await ref.goto(reference);await ref.getByRole('button',{name:'全部配件',exact:true}).click();await expect(ref.locator('.xRow')).toHaveCount(3)}
  const page=await context.newPage(), result=await open(page,demo)
  for(const p of [ref,page].filter(Boolean)){
   expect(await p.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width+1)
   const footer=p.locator('footer'); await expect(footer).toBeVisible()
   expect((await footer.boundingBox()).y+(await footer.boundingBox()).height).toBeLessThanOrEqual(845)
  }
  if(width===390){if(ref)await save(ref,'390-reference');await save(page,'390-real-candidate')}
  expect(result.external).toEqual([])
 }finally{await context.close()}
})
test('390：范围、预览、单件直打、批量直打、纸型与搜索',async({browser,demo})=>{
 const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,locale:'zh-CN'})
 try{
  const page=await context.newPage(), {prints,external}=await open(page,demo,'BATCH-01',true)
  await expect(page.getByText('当前单据 · BATCH-01')).toBeVisible()
  const selected=page.locator('.xMain')
  for(const code of codes.slice(0,2))await row(page,code).getByRole('checkbox').check()
  await row(page,codes[2]).getByRole('checkbox').uncheck()
  await page.getByRole('button',{name:'增加份数'}).click()
  await expect(selected).toContainText('打印 4 张')
  await row(page,codes[2]).locator('.xItem').click()
  await expect(row(page,codes[2]).locator('.xItem')).toHaveAttribute('aria-pressed','true')
  await expect(selected).toContainText('已选 2 件')
  await page.getByRole('button',{name:'放大预览'}).click()
  const zoom=page.getByRole('dialog',{name:'标签放大预览'})
  await expect(zoom.locator('.label-code')).toHaveText(codes[2])
  await zoom.getByRole('button',{name:'下一张'}).click()
  await expect(zoom.locator('.label-code')).toHaveText(codes[0])
  await page.keyboard.press('Escape');await expect(zoom).toBeHidden()
  const confirm=page.getByRole('dialog',{name:'确认打印'})
  const outputs=()=>page.evaluate(()=>window.localLabels)
  await row(page,codes[0]).locator('.xPrintOne').click()
  await expect.poll(outputs).toEqual([[codes[0],codes[0]]])
  await expect(confirm).toHaveCount(0)
  await expect(selected).toContainText('已选 2 件')
  await save(page,'390-single-2')
  await selected.click()
  await expect.poll(outputs).toEqual([[codes[0],codes[0]],[codes[0],codes[0],codes[1],codes[1]]])
  await expect(confirm).toHaveCount(0)
  await expect(selected).toContainText('已选 0 件')
  await save(page,'390-batch-4')
  await page.getByRole('button',{name:'打印设置'}).click()
  const settings=page.getByRole('dialog',{name:'打印设置'})
  await settings.getByLabel('纸高（mm）').fill('40')
  await page.keyboard.press('Escape');await expect(settings).toBeHidden()
  await expect(page.getByRole('button',{name:'设置纸张尺寸'})).toHaveText('40 × 40 mm')
  await page.getByRole('button',{name:'搜索当前范围'}).click()
  const search=page.getByRole('searchbox')
  await search.fill(codes[0]);await search.press('Enter')
  await expect(page.locator('.xRow')).toHaveCount(1)
  await row(page,codes[0]).getByRole('checkbox').check()
  await expect(selected).toContainText('已选 1 件')
  await selected.click()
  await expect.poll(outputs).toEqual([[codes[0],codes[0]],[codes[0],codes[0],codes[1],codes[1]],[codes[0],codes[0]]])
  await expect(confirm).toHaveCount(0)
  await search.fill('完全无匹配');await search.press('Enter');await expect(page.getByText('没有找到相关配件')).toBeVisible();await expect(selected).toBeDisabled()
  await page.getByRole('button',{name:'清空搜索',exact:true}).last().click();await expect(page.locator('.xRow')).toHaveCount(3)
  expect(prints.map(body=>body.ids)).toEqual([['test-fixture-0'],['test-fixture-0','test-fixture-1'],['test-fixture-0']]); expect(external).toEqual([])
 }finally{await context.close()}
})
test('减少动态效果：翻页后能关闭预览及设置，列表可继续操作且不会打印',async({browser,demo})=>{
 const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,reducedMotion:'reduce'})
 try{
  const page=await context.newPage(),{prints,external}=await open(page,demo)
  expect(await page.evaluate(()=>matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(true)
  const zoom=page.getByRole('dialog',{name:'标签放大预览'})
  const confirm=page.getByRole('dialog',{name:'确认打印'})
  const settings=page.getByRole('dialog',{name:'打印设置'})
  async function dismissed(dialog){
   await expect(dialog).toBeHidden()
   await expect(page.locator('.ll-overlay .ant-modal-mask:visible')).toHaveCount(0)
  }
  const close=dialog=>dialog.getByRole('button',{name:/^(close|关闭)$/i}).click()
  const preview=page.getByRole('button',{name:'放大预览'})
  await preview.click()
  await zoom.getByRole('button',{name:'下一张'}).click()
  await expect(zoom.locator('.label-code')).toHaveText(codes[1])
  await page.keyboard.press('Escape');await dismissed(zoom)
  await preview.click()
  await expect(zoom.locator('.label-code')).toHaveText(codes[1])
  await close(zoom);await dismissed(zoom)

  await row(page,codes[0]).getByRole('checkbox').check()
  await expect(page.locator('.xMain')).toBeEnabled()
  await expect(confirm).toHaveCount(0)

  const openSettings=page.getByRole('button',{name:'打印设置'})
  await openSettings.click();await expect(settings).toBeVisible()
  await close(settings);await dismissed(settings)
  await openSettings.click();await expect(settings).toBeVisible()
  await page.keyboard.press('Escape');await dismissed(settings)
  const filter=page.getByRole('searchbox')
  await filter.fill(codes[2]);await expect(page.locator('.xRow')).toHaveCount(1)
  await expect(row(page,codes[2])).toBeVisible()
  expect(await page.evaluate(()=>window.localUnexpectedOutput??0)).toBe(0)
  expect(prints).toEqual([]);expect(external).toEqual([])
 }finally{await context.close()}
})
