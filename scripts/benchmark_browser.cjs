const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
// Optional benchmark tooling: set PLAYWRIGHT_MODULE and BROWSER_EXECUTABLE when
// Playwright/Chromium are supplied by a local runtime rather than this repository.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const output = process.argv[2];
if (!output) throw new Error('Usage: node scripts/benchmark_browser.cjs <output.json>');
const os = require('node:os');
const results = {
  commit: execFileSync('git', ['rev-parse','HEAD'], {encoding:'utf8'}).trim(),
  branch: execFileSync('git', ['branch','--show-current'], {encoding:'utf8'}).trim(),
  trackedChanges: execFileSync('git', ['diff','--name-only','HEAD'], {encoding:'utf8'}).trim().split(/\r?\n/).filter(Boolean),
  url: process.env.BENCHMARK_URL || 'http://127.0.0.1:4174/',
  environment: {cpu:os.cpus()[0].model,logicalCPUs:os.cpus().length,physicalMemoryBytes:os.totalmem(),viewport:{width:1440,height:1000},throttling:'none',date:new Date().toISOString()},
  conditions: 'Local production build; no CPU/network throttling; fresh isolated browser contexts; empty Project storage. Repeat reload does not imply fully cached data. JS heap after forced GC; private process bytes include browser overhead. Sampled heap high-water mark can miss synchronous allocation peaks.',
  runs: []
};
function save() { fs.writeFileSync(output, JSON.stringify(results, null, 2)); }
async function memory(page, cdp) {
  await cdp.send('HeapProfiler.collectGarbage');
  const heap = await cdp.send('Runtime.getHeapUsage');
  return { usedHeapBytes: heap.usedSize, allocatedHeapBytes: heap.totalSize, embedderHeapBytes: heap.embedderHeapUsedSize, backingStorageBytes: heap.backingStorageSize, dom: await cdp.send('Memory.getDOMCounters') };
}
async function processMemory(browser) {
  const session = await browser.newBrowserCDPSession();
  const { processInfo } = await session.send('SystemInfo.getProcessInfo');
  await session.detach();
  const ids = processInfo.map(p => p.id).join(',');
  const data = JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-Command', `Get-Process -Id ${ids} -ErrorAction SilentlyContinue | Select-Object Id,WorkingSet64,PrivateMemorySize64 | ConvertTo-Json -Compress`], {encoding:'utf8'}));
  return { processes: [].concat(data).map(p => ({...p, type: processInfo.find(x => x.id === p.Id)?.type})), note: 'Private bytes include committed process allocations; working sets can include shared pages.' };
}
async function navigate(page, reload = false) {
  if (reload) await page.reload({waitUntil:'domcontentloaded'});
  else await page.goto(results.url, {waitUntil:'domcontentloaded'});
  await page.waitForFunction(() => window.__benchReady != null, undefined, {timeout:120000});
  return page.evaluate(() => ({ readyMs: window.__benchReady, sampledPeakHeapBytes: window.__benchPeak, readyHeapBytes: performance.memory?.usedJSHeapSize, resources: performance.getEntriesByType('resource').map(r => ({ name:r.name, duration:r.duration, transferSize:r.transferSize, encodedBodySize:r.encodedBodySize, decodedBodySize:r.decodedBodySize, responseEnd:r.responseEnd })) }));
}
async function search(page, code) {
  return page.evaluate(async code => {
    const paint = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    document.querySelector('#edit-item-search')?.click();
    for (const selector of ['[data-division-select]','[data-section-select]','[data-item-code-series-select]']) {
      const reset=document.querySelector(selector);
      if (reset) { reset.value=''; reset.dispatchEvent(new Event('change',{bubbles:true})); }
    }
    const input = document.querySelector('[data-item-search]');
    const start = performance.now();
    input.value=code; input.dispatchEvent(new Event('input',{bubbles:true}));
    const catalogSyncMs = performance.now()-start;
    await paint();
    const catalogPaintMs = performance.now()-start;
    const result = [...document.querySelectorAll('[data-item-result]')].find(e => e.dataset.itemCode===code);
    if (!result) throw new Error('Item not found: '+code);
    result.click();
    await paint();
    const form = document.querySelector('#explorer-form');
    const submitStart=performance.now();
    form.requestSubmit();
    const submitSyncMs=performance.now()-submitStart;
    await paint();
    const submitPaintMs=performance.now()-submitStart;
    return {code,catalogSyncMs,catalogPaintMs,submitSyncMs,submitPaintMs,rows:document.querySelectorAll('.matching-projects-table tbody tr').length};
  }, code);
}
(async () => {
 const browser = await chromium.launch({headless:true, executablePath:process.env.BROWSER_EXECUTABLE || undefined, args:['--enable-precise-memory-info']});
 results.browserVersion=browser.version();
 try {
  for (const state of ['IA','SD']) {
   const cases=state==='IA' ? ['2301-1033080','2533-4980005'] : ['120E1000','009E0010'];
   for (let repeat=0; repeat<3; repeat++) {
    const context = await browser.newContext({viewport:{width:1440,height:1000}});
    await context.addInitScript(state => {
      localStorage.setItem('roadway-bid-item-explorer:state:v1',state);
      window.__benchPeak=0;
      const interval=setInterval(() => {window.__benchPeak=Math.max(window.__benchPeak,performance.memory?.usedJSHeapSize||0)},10);
      const observer=new MutationObserver(() => {
        if (document.querySelector('#state-selector') && document.querySelector('#explorer-form') && window.__benchPending!==true) {
          window.__benchPending=true;
          requestAnimationFrame(() => requestAnimationFrame(() => {window.__benchReady=performance.now();clearInterval(interval);observer.disconnect()}));
        }
      });
      observer.observe(document,{childList:true,subtree:true});
    },state);
    const page=await context.newPage();
    page.setDefaultTimeout(120000);
    const errors=[]; page.on('pageerror',e => errors.push(e.message));
    const cdp=await context.newCDPSession(page);
      const run={state,repeat,cold:await navigate(page),errors};
    run.coldMemory=await memory(page,cdp);
    run.warm=await navigate(page,true);
    run.warmMemory=await memory(page,cdp);
    if (repeat===0) {
      run.initialProcessMemory=await processMemory(browser);
      run.searches=[];
      for(const code of cases) {
        for(let i=0;i<7;i++) run.searches.push({iteration:i,...await search(page,code)});
      }
      await search(page,cases[0]);
      run.beforeBidderMemory=await memory(page,cdp);
      run.beforeBidderProcessMemory=await processMemory(browser);
      run.bidderLoad=await page.evaluate(async () => {
        const button=document.querySelector('[data-bidder-detail-key]');
        if (!button) throw new Error('No bidder detail button');
        const start=performance.now();
        return new Promise(resolve => {
          const observer=new MutationObserver(() => {
            if(document.querySelector('.bidder-modal')) {
              observer.disconnect();
              requestAnimationFrame(() => requestAnimationFrame(() => resolve({readyMs:performance.now()-start,resources:performance.getEntriesByType('resource').filter(r=>r.name.includes('bid_item_prices')).map(r=>({name:r.name,duration:r.duration,transferSize:r.transferSize,decodedBodySize:r.decodedBodySize}))})));
            }
          });
          observer.observe(document.querySelector('#app'),{childList:true,subtree:true});
          button.click();
        });
      });
      run.withBidderMemory=await memory(page,cdp);
      await page.locator('[data-close-bidder-detail]').first().click();
      run.afterBidderCloseMemory=await memory(page,cdp);
      run.afterBidderProcessMemory=await processMemory(browser);
    }
    results.runs.push(run);save();
    console.log(JSON.stringify({state,repeat,coldMs:run.cold.readyMs,warmMs:run.warm.readyMs,heapMB:run.warmMemory.usedHeapBytes/1e6,bidderMs:run.bidderLoad?.readyMs}));
    await context.close();
   }
  }
 } finally { await browser.close(); save(); }
})().catch(e=>{console.error(e);process.exitCode=1});
