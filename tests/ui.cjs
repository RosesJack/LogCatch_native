// WebView2 integration test, always runs the freshly built binary in a private profile.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn, spawnSync } = require('node:child_process');
const { chromium } = require(require.resolve('playwright', { paths: [__dirname, path.resolve(__dirname, '../../logcatch')] }));
const { setTimeout: sleep } = require('node:timers/promises');
const exe = path.resolve(__dirname, '../dist/LogCatchNative-1.18.11-win-x64.exe');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lc-native-'));
const profile = path.join(root, '配置');
const files = Array.from({length:350}, (_,i) => {
  const file = path.join(root, i + '样本.log');
  fs.writeFileSync(file, '12-12 10:00:00.000  1357  2468 I ActivityManager: 中文测试 ' + i + '\n' +
    '12-12 10:00:00.123  1357  2468 ' + (i % 3 === 0 ? 'E Network: error ' : 'D Renderer: frame ') + 'needle' + i + '\n');
  return file;
});
const errors = [];
let child, browser, p;
async function open(args) {
  const port = await new Promise(resolve => {
    const server = require('node:net').createServer();
    server.listen(0, '127.0.0.1', () => {
      const number = server.address().port;
      server.close(() => resolve(number));
    });
  });
  const before = performance.now();
  child = spawn(exe, ['--user-data-dir='+profile, ...args], {
    windowsHide:true, env:{...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--remote-debugging-port='+port}
  });
  for (let n=0; n<150 && !browser; n++) {
    if (child.exitCode !== null) throw Error('App exited '+child.exitCode);
    try { browser = await chromium.connectOverCDP('http://127.0.0.1:'+port,{timeout:1000}); }
    catch { await sleep(80); }
  }
  assert.ok(browser, 'WebView2 connection');
  const ctx = browser.contexts()[0];
  p = ctx.pages()[0] || await ctx.waitForEvent('page',{timeout:5000});
  p.setDefaultTimeout(7000);
  p.on('pageerror', e => {errors.push(e.message); console.error('pageerror',e.message)});
  p.on('console', m=>{if(m.type()==='error') console.error(m.text())});
  await p.waitForFunction(()=> typeof views!=='undefined' && !document.documentElement.hasAttribute('data-starting'));
  console.log('First usable window detected after',Math.round(performance.now()-before),'ms');
}
async function close() {
  if (browser) await browser.close().catch(()=>{});
  if (child && child.exitCode === null) {
    const meta = fs.readdirSync(path.join(profile,'projects')).map(key=>{
      const file=path.join(profile,'projects',key,'project.json');
      return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file,'utf8')) : {};
    }).find(x=>x.pid===child.pid);
    const stop = spawnSync('powershell.exe',['-NoProfile','-Command',
      'Add-Type -Name Ui -Namespace LogCatchTest -MemberDefinition \'[DllImport("user32.dll")] public static extern bool PostMessage(System.IntPtr hwnd, int message, System.IntPtr w, System.IntPtr l);\'; '+
      '[LogCatchTest.Ui]::PostMessage('+Number(meta?.window)+',16,0,0)'],{windowsHide:true});
    if(stop.status) console.error(stop.stderr.toString());
    for(let i=0;i<100 && child.exitCode===null;i++) await sleep(50);
    if(child.exitCode===null) { child.kill(); child=null; throw Error('Window did not close'); }
    assert.equal(child.exitCode,0);
  }
  p = child = browser = null;
}
async function run() {
  await open(files);
  await p.waitForFunction(()=>views.all.data?.count===700);
  assert.equal((await p.evaluate(()=>api.stats())).files.length,350);
  await p.click('#all-find-toggle');
  await p.fill('#all-find-query','needle349');
  await p.press('#all-find-query','Enter');
  await p.waitForFunction(()=>$('all-find-count').textContent.includes('已定位') && views.all.data.rows.some(r=>r.text.endsWith('needle349')));
  await p.click('#all-find-close');
  await p.fill('#keyword','error');
  await p.press('#keyword','Enter');
  await p.waitForFunction(()=>views.hit.data?.count===117 && document.body.dataset.layout==='hit');
  assert.ok(await p.locator('#hit-body mark').count()>0);
  await p.evaluate(()=>changeDisplay({...displayOptions,layout:'split'}));
  await p.waitForTimeout(400);
  await p.screenshot({path:'build/native.png'});
  const project = await p.evaluate(async()=>{
    const row = views.hit.data.rows[0];
    await api.annotations({key:row.noteKey,text:'追踪连接错误',row});
    const styles = await api['annotation-style']();
    if(styles[row.noteKey].dotColor!=='#ff0000') throw Error('Wrong default annotation style');
    await api['annotation-style']({key:row.noteKey,value:{...styles[row.noteKey],dotColor:'#123456'}});
    if((await api['annotation-jump']({key:row.noteKey})).row.id!==row.id) throw Error('Jump failed');
    await api.favorites({type:'save',name:'组合',description:'网络',rules,mode:'any'});
    return (await api['project-caches']()).find(r=>r.current);
  });
  console.log('350-file load, cross-page find, query, split layout, annotations and favorites passed');
  await close();
  await open([]);
  await p.waitForFunction(()=>views.all.data?.count===700 && views.hit.data?.count===117);
  assert.equal((await p.evaluate(()=>api['project-caches']())).find(x=>x.current).id,project.id);
  assert.deepEqual(await p.evaluate(async()=>Object.values(await api.annotations())),['追踪连接错误']);
  assert.equal((await p.evaluate(()=>api.favorites({type:'list'})))[0].name,'组合');
  await p.evaluate(async()=>{
    await api['page-size']({panel:'all',size:150});
    await api['search-history']({text:'中文'});
    await api.shortcuts({bindings:{'demo':'Ctrl+Shift+Q'}});
    await api.preferences({manualSearch:true});
    await api.theme({preset:'light',background:'#f6f8fb'});
    await api.preferences({language:'en'});
  });
  await p.waitForFunction(()=>document.documentElement.lang==='en' && typeof views!=='undefined' && views.all.data?.count===700);
  assert.equal(await p.locator('#keyword').getAttribute('placeholder'),'Keyword, Enter to search');
  assert.equal(await p.locator('#all-body').evaluate(n=>getComputedStyle(n).backgroundColor),'rgb(255, 255, 255)');
  assert.equal(await p.evaluate(()=>views.all.data.size),150);
  assert.equal(await p.evaluate(()=>views.all.data.pages),5);
  assert.equal(await p.evaluate(()=>window.manualSearch),true);
  await p.screenshot({path:'build/native-en.png'});
  await p.evaluate(()=>api.preferences({manualSearch:false}));
  for (let i=0;i<3;i++) {
    await p.evaluate(()=>api.clear({confirmed:true}));
    await p.waitForFunction(()=>views.all.data?.count===0);
    await p.evaluate(()=>api.start({kind:'demo'}));
    await p.waitForFunction(()=>views.all.data?.count>=300);
    await p.evaluate(()=>api.stop());
    assert.equal(await p.evaluate(async()=>(await api.stats()).running),false);
  }
  await p.evaluate(()=>$('fullscreen').click());
  await p.waitForFunction(()=>document.body.classList.contains('focus-mode'));
  await p.keyboard.press('Escape');
  await p.waitForFunction(()=>!document.body.classList.contains('focus-mode'));
  assert.equal(fs.readFileSync(files[0],'utf8').includes('needle0'),true);
  assert.deepEqual(errors,[]);
  console.log('Project restore, English UI, theme, preferences, 3 clear/start/stop cycles, fullscreen and source preservation passed');
}
(async()=>{
  try { await run(); }
  catch (e) {
    console.error(e);
    if(p && !p.isClosed()) {
      console.error(await p.evaluate(()=>[location.href,document.title,document.body?.innerText.slice(0,800),typeof window.logcatch]));
      await p.screenshot({path:'build/failed.png'}).catch(()=>{});
    }
    process.exitCode = 1;
  } finally {
    await close();
    if(!process.exitCode) fs.rmSync(root,{recursive:true,force:true,maxRetries:15,retryDelay:150});
    else console.error(root);
  }
})().catch(e=>{console.error(e);process.exitCode=1;});
