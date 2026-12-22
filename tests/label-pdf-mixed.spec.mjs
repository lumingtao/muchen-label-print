import {test,expect} from '@playwright/test'
import {createServer} from 'vite'
import {mkdir,writeFile} from 'node:fs/promises'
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
  const runs=await page.evaluate(async()=>{
   const {prepareIosLabelPdfs}=await import('/src/print/ios-label-print.ts')
   const entries=[
    {paper:{width:40,height:30},label:{code:'90000000002001',model:'iPhone 15',part:'屏幕',grade:'A',price:'¥480'}},
    {paper:{width:40,height:40},label:{code:'RX-2009',model:'iPhone 14',part:'整机',grade:'',price:'',wholeDevice:{serial:'DEMOONLY2026',capacity:'128GB',color:'蓝色',conditionMark:'A',idLocked:false}}},
    {paper:{width:40,height:30},label:{code:'90000000002002',model:'iPhone 15',part:'后置摄像头',grade:'B',price:'¥215'}},
   ]
   return Promise.all([0,1].map(async()=>Promise.all(prepareIosLabelPdfs(entries,2).map(async ({file,paper,pages})=>({
    name:file.name,type:file.type,pages,paper,data:Array.from(new Uint8Array(await file.arrayBuffer()))
   })))))
  })
  expect(external).toEqual([])
  expect(runs.map(x=>x.length)).toEqual([2,2])
  expect(new Set(runs.flat().map(x=>x.name)).size).toBe(4)
  for(const files of runs){
   expect(files.map(x=>[x.paper.width,x.paper.height,x.pages])).toEqual([[40,30,4],[40,40,2]])
   expect(new Set(files.map(x=>Buffer.from(x.data).toString('base64'))).size).toBe(2)
   for(const {type,name,paper,pages,data} of files){
    expect(type).toBe('application/pdf')
    expect(name).toMatch(new RegExp('^DP26-40x'+paper.height+'mm-[0-9-]+-[a-f0-9]{16}-[0-9]{2}\\.pdf$'))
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
