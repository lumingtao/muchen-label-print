import {test,expect} from '@playwright/test'
import {createServer} from 'vite'
import {mkdir,writeFile,readFile} from 'node:fs/promises'
import {resolve} from 'node:path'

test('浏览器将混合纸型拆成两个独立 PDF，逐件重复页且下载名不冲突',async({page})=>{
 const server=await createServer({configFile:false,server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'error'})
 await server.listen()
 try {
  const origin='http://127.0.0.1:'+server.httpServer.address().port
  const external=[]
  await page.route('**/*',route=>{
   const url=new URL(route.request().url())
   if(url.origin!==origin){external.push(url.href);return route.abort()}
   if(url.pathname==='/fixture')return route.fulfill({contentType:'text/html',body:'<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>隔离混合标签验证</title></html>'})
   if(route.request().method()!=='GET')return route.abort()
   return route.continue()
  })
  await page.goto(origin+'/fixture')
  await page.clock.setFixedTime(new Date(2026,11,22,18,13,51))
  const runs=await page.evaluate(async()=>{
   const {prepareIosLabelPdfs}=await import('/src/print/ios-label-print.ts')
   const entries=[
    {paper:{width:40,height:30},label:{code:'90000000002001',model:'iPhone 15',part:'屏幕',grade:'A',price:'¥480'}},
    {paper:{width:40,height:40},label:{code:'RX-2009',model:'../特殊:/\\机型?*',part:'整机',grade:'',price:'',wholeDevice:{serial:'DEMOONLY2026',capacity:'128GB',color:'蓝色',conditionMark:'A',idLocked:false}}},
    {paper:{width:40,height:30},label:{code:'90000000002002',model:'Pixel 8',part:'后置摄像头',grade:'B',price:'¥215'}},
   ]
   return Promise.all([0,1].map(async()=>Promise.all(prepareIosLabelPdfs(entries,2).map(async ({file,paper,pages})=>({
    name:file.name,type:file.type,pages,paper,data:Array.from(new Uint8Array(await file.arrayBuffer()))
   })))))
  })
  const sameModelNames=await page.evaluate(async()=>{
   const {prepareIosLabelPdfs}=await import('/src/print/ios-label-print.ts')
   const model='iPhone 13 Pro'
   const entries=[
    {paper:{width:40,height:30},label:{code:'90000000002003',model,part:'屏幕',grade:'A',price:'¥480'}},
    {paper:{width:40,height:40},label:{code:'RX-2010',model,part:'整机',price:'',grade:'',wholeDevice:{serial:'DEMOONLY2026'}}},
   ]
   return prepareIosLabelPdfs(entries,1).map(x=>x.file.name)
  })
  expect(sameModelNames).toEqual(['13Pro-1222-181351.pdf','13Pro-1222-181351-2.pdf'])
  expect(external).toEqual([])
  expect(runs.map(x=>x.length)).toEqual([2,2])
  expect(runs.map(files=>files.map(x=>x.name))).toEqual([['15等2款-1222-181351.pdf','特殊---机型-1222-181351.pdf'],['15等2款-1222-181351-2.pdf','特殊---机型-1222-181351-2.pdf']])
  expect(new Set(runs.flat().map(x=>x.name)).size).toBe(4)
  for(const files of runs){
   expect(files.map(x=>[x.paper.width,x.paper.height,x.pages])).toEqual([[40,30,4],[40,40,2]])
   expect(new Set(files.map(x=>Buffer.from(x.data).toString('base64'))).size).toBe(2)
   for(const {type,name,paper,pages,data} of files){
    expect(type).toBe('application/pdf')
    expect(name).toMatch(paper.height===30
     ? /^15等2款-1222-181351(?:-2)?\.pdf$/
     : /^特殊---机型-1222-181351(?:-2)?\.pdf$/)
    expect(name).not.toMatch(/[<>:"/\\|?*]/)
    const bytes=Buffer.from(data), text=bytes.toString('latin1')
    expect(text.startsWith('%PDF-1.4')).toBe(true)
    expect(text).toContain('/Type /Pages /Count '+pages+' /Kids')
    const boxes=[...text.matchAll(/\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/g)]
    expect(boxes).toHaveLength(pages)
    for(const [,width,height] of boxes){
     expect(Number(width)).toBeCloseTo(paper.width*72/25.4,8)
     expect(Number(height)).toBeCloseTo(paper.height*72/25.4,8)
    }
    const xref=Number(text.match(/startxref\n(\d+)\n%%EOF/)[1])
    expect(bytes.subarray(xref,xref+4).toString()).toBe('xref')
   }
  }
  if(process.env.LABEL_PDF_EVIDENCE){
   const dir=resolve(process.env.LABEL_PDF_EVIDENCE)
   await mkdir(dir,{recursive:true})
   for(const {name,data} of runs[0])await writeFile(resolve(dir,name),Buffer.from(data),{flag:'wx'})
  }
 }finally{await server.close()}
})

// The mixed hook request is synthetic: real workbench scopes do not mix whole devices and parts.
for (const mode of ['native','without-worker','blocked']) {
 test('微打 PDF 一触行为：'+mode,async({page,context})=>{
  const worker=await readFile('demo/label-pdf-native-worker.js','utf8')
  const html='<!doctype html><div id="root"></div><script type="module" src="/hook-fixture.js"></script>'
  const fixture=`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {App} from 'antd';
    import {useLabelPrint} from '/src/print/label-print.tsx';
    const h=React.createElement;
    function Fixture(){
      const job=useLabelPrint(true,false,new URL('/assets/label-pdf-native-worker.js',location.href).href);
      const labels=[{code:'90000000002001',model:'iPhone 15',part:'屏幕',grade:'A',price:'¥480'},
      {code:'RX-2009',model:'iPhone 14',part:'整机',price:'',grade:'',wholeDevice:{serial:'DEMOONLY2026'} }];
      React.useEffect(()=>{if(job.method!=='ios')job.changeMethod('ios')},[job.method]);
      return h('main',null,h('button',{id:'print',disabled:job.method!=='ios',onClick:()=>void job.open(labels)},'打开'),
      h('output',null,job.pdfOptions?.reason),
      job.pdfOptions?.files.map(pdf=>h('div',{key:pdf.file.name,'data-paper':pdf.paper.height},
       h('span',null,pdf.file.name),
       h('button',{onClick:()=>void job.openPdfAgain(pdf)},'单开'),
       h('button',{onClick:()=>job.savePdf(pdf)},'保存'))))
    }
    createRoot(document.getElementById('root')).render(h(App,null,h(Fixture)));
  `
  const plugin={name:'isolated-hook-fixture',
   resolveId(id){if(id==='/hook-fixture.js')return id},
   load(id){if(id==='/hook-fixture.js')return fixture},
   configureServer(server){server.middlewares.use((req,res,next)=>{
    if(req.url==='/assets/label-pdf-native-worker.js'){res.setHeader('Content-Type','text/javascript');res.end(worker)}
    else next()
   })}
  }
  const server=await createServer({configFile:false,plugins:[plugin],optimizeDeps:{include:['react','react-dom/client','antd']},server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'error'})
  await server.listen()
  try {
   const origin='http://127.0.0.1:'+server.httpServer.address().port
   const unexpected=[], namedResponses=[]
   context.on('response',r=>{if(r.url().includes('/assets/_local-label-pdf/'))namedResponses.push(r)})
   await page.addInitScript(({mode})=>{
    Object.defineProperty(navigator,'userAgent',{value:'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)'});
    Object.defineProperty(navigator,'share',{value:undefined});
    if(mode==='without-worker')Object.defineProperty(navigator,'serviceWorker',{value:undefined});
    window.openedPdfTabs=[];
    window.pdfBlobs=[];
    if(mode==='blocked')window.open=()=>null;
    else{
      const open=window.open.bind(window)
      window.open=(...args)=>{const tab=open(...args);if(tab)window.openedPdfTabs.push(tab);return tab};
    }
    const create=URL.createObjectURL.bind(URL);
    URL.createObjectURL=value=>{const url=create(value);if(value.type==='application/pdf')window.pdfBlobs.push({url,name:value.name});return url};
   },{mode})
   await context.route('**/*',route=>{
    const url=new URL(route.request().url())
    if(url.protocol==='blob:')return route.continue()
    if(url.origin!==origin){unexpected.push(url.href);return route.abort()}
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:html})
    return route.continue()
   })
   await page.goto(origin)
   const print=page.locator('#print')
   await expect(print).toBeEnabled()
   if(mode==='blocked'){
    await print.click();await expect(page.locator('output')).toHaveText('blocked')
    expect(await page.evaluate(()=>window.openedPdfTabs.length)).toBe(0)
   }else{
    const first=context.waitForEvent('page');await print.click()
    const pdf=await first
    await expect(page.locator('output')).toHaveText(mode==='native'?'more':'fallback')
    if(mode==='native'){
     await expect.poll(()=>namedResponses[0]?.url()).toMatch(/\/assets\/_local-label-pdf\/[^/]+\/15-\d{4}-\d{6}\.pdf$/)
     expect(namedResponses[0].status()).toBe(200)
     expect((await namedResponses[0].allHeaders())['content-type']).toBe('application/pdf')
     await expect(page.locator('[data-paper="30"]')).toHaveCount(0)
    }else{
     await expect.poll(()=>page.evaluate(()=>window.pdfBlobs[0]?.url)).toMatch(/^blob:/)
     const signature=await page.evaluate(async()=> (await (await fetch(window.pdfBlobs[0].url)).text()).slice(0,8))
     expect(signature).toBe('%PDF-1.4')
    }
    expect(await page.evaluate(()=>window.openedPdfTabs.length)).toBe(1)
    const second=context.waitForEvent('page');await page.locator('[data-paper="40"]').getByRole('button',{name:'单开'}).click()
    const whole=await second
    if(mode==='native'){
     await expect.poll(()=>namedResponses[1]?.url()).toMatch(/\/assets\/_local-label-pdf\/[^/]+\/14-\d{4}-\d{6}\.pdf$/)
     expect(namedResponses[1].status()).toBe(200)
     expect((await namedResponses[1].allHeaders())['content-type']).toBe('application/pdf')
    }
    else await expect.poll(()=>page.evaluate(()=>window.pdfBlobs[1]?.name)).toMatch(/^14-\d{4}-\d{6}\.pdf$/)
    expect(await page.evaluate(()=>window.openedPdfTabs.length)).toBe(2)
   }
   const waitDownload=page.waitForEvent('download')
   await page.locator('[data-paper="40"]').getByRole('button',{name:'保存'}).click()
   const download=await waitDownload
   expect(download.suggestedFilename()).toMatch(/^14-\d{4}-\d{6}\.pdf$/)
   expect((await readFile(await download.path())).subarray(0,8).toString()).toBe('%PDF-1.4')
   expect(unexpected).toEqual([])
  }finally{await server.close()}
 })
}
