'use strict';

// Run with node --test internal/cmd/email_browser_test.cjs.
// The browser is offline. No task, account or external network is required.
const {test, before, after} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawn} = require('node:child_process');
const {chromium} = require(process.env.CLICKUP_PLAYWRIGHT_DIR || 'playwright');
const {compose,reserveAttempt} = require('./email.cjs');
const fake = require('./testdata/clickup_page.cjs');

let browser;
before(async () => {
  browser = await chromium.launch({chromiumSandbox:true,
    ...(process.platform==='darwin' ? {channel:'chrome'} : {})});
});
after(async () => { await browser?.close(); });
const msg = {task_id:'abc123',from:'test@example.org',to:'one@example.com',
  subject:'Hello',body:'First line\nSecond line'};
const approved = ['Test User','one@example.com','Hello','First line\nSecond line'];

async function fixture(t, server = {}) {
  const context = await browser.newContext({offline:true});
  t.after(() => context.close());
  const state = await fake.serve(context,server);
  const page = await context.newPage();
  page.setDefaultTimeout(1000);
  await page.goto('https://app.clickup.com/t/1234/abc123');
  return {page,state};
}

async function submit(page, {email=msg,reserve=()=>{}} = {}) {
  let stage;
  try {
    await compose(page,email,reserve,s=>{stage=s;},{wait:700,settle:200});
    return 'recorded';
  } catch { return stage; }
}

test('submits the exact single recipient, sender, subject and multiline text',async t=>{
  const {page,state}=await fixture(t);
  assert.equal(await submit(page),'recorded');
  assert.deepEqual(state.sent,[approved]);
});

for (const [reason,change,expected] of [
  ['wrong task',()=>history.replaceState({},'', '/t/other'),/verify the task/],
  ['existing draft',()=>{subject.value='Keep this';},/existing draft/],
  ['existing attachment',()=>to.before(Object.assign(document.createElement('button'),{innerText:'Remove attachment'})),/existing draft/],
  ['wrong sender',()=>{account.onclick=()=>{account.hidden=true;};},/sender/],
  ['ambiguous sender name',()=>account.insertAdjacentHTML('afterend','<div role="option" hidden>Test User other@example.org</div>'),/sender/],
  ['second recipient',()=>body.addEventListener('input',()=>to.before(to.previousElementSibling.cloneNode(true))),/mismatch/],
  ['late attachment',()=>body.addEventListener('input',()=>send.insertAdjacentHTML('afterend','<button>Remove attachment</button>')),/mismatch/],
  ['late attachment known only by its file name',()=>body.addEventListener('input',()=>send.insertAdjacentHTML('afterend','<span>contract.pdf</span>')),/mismatch/],
  ['late Cc address',()=>body.addEventListener('input',()=>cc.insertAdjacentHTML('afterend','<span>boss@example.net</span>')),/mismatch/],
  ['late Bcc name without an address',()=>body.addEventListener('input',()=>bcc.insertAdjacentHTML('afterend','<span>Boss</span>')),/mismatch/],
  ['late Cc entry that is only a button',()=>body.addEventListener('input',()=>cc.insertAdjacentHTML('afterend','<button aria-label="Clear Boss">&nbsp;</button>')),/mismatch/],
  ['Cc address typed into its own field',()=>body.addEventListener('input',()=>cc.insertAdjacentHTML('afterend','<input aria-label="Cc field" value="boss@example.net">')),/mismatch/],
  ['late Cc address on its own line',()=>body.addEventListener('input',()=>body.insertAdjacentHTML('beforebegin','<div>boss@example.net</div>')),/mismatch/],
  ['Cc address on its own line that was already there',()=>body.insertAdjacentHTML('beforebegin','<div>boss@example.net</div>'),/mismatch/],
  ['late attachment named only in a tooltip',()=>body.addEventListener('input',()=>body.insertAdjacentHTML('afterend','<div title="contract.pdf"><button>Delete</button></div>')),/mismatch/],
  ['late attachment with its name in two parts',()=>body.addEventListener('input',()=>body.insertAdjacentHTML('afterend','<div><span>contract</span><span>.pdf</span><button>Delete</button></div>')),/mismatch/],
  ['existing attachment with a Delete button',()=>body.insertAdjacentHTML('afterend','<div title="contract.pdf"><button>Delete</button></div>'),/existing draft/],
  ['existing attachment known only by its file name',()=>body.insertAdjacentHTML('afterend','<span>contract.pdf</span>'),/existing draft/],
  ['Cc address that was already there',()=>cc.insertAdjacentHTML('afterend','<span>boss@example.net</span>'),/mismatch/],
  ['Cc field in place of its button',()=>body.addEventListener('input',()=>{cc.hidden=true;}),/mismatch/],
  ['late change to the subject',()=>body.addEventListener('input',()=>{subject.value='Other';}),/mismatch/],
  ['late change to the text',()=>body.addEventListener('input',()=>body.append(' more')),/mismatch/],
  ['picture in the text',()=>body.addEventListener('input',()=>body.insertAdjacentHTML('beforeend','<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">')),/mismatch/],
  ['hidden text',()=>body.addEventListener('input',()=>body.insertAdjacentHTML('beforeend','<span style="display:none">secret</span>')),/mismatch/]
]) {
  test('does not send with '+reason,async t=>{
    const {page,state}=await fixture(t);
    await page.evaluate(change);
    assert.match(await submit(page),expected);
    assert.deepEqual(state.sent,[]);
  });
}

test('a literal address containing braces never selects a different sender', async t=>{
  const {page,state}=await fixture(t);
  await page.evaluate(()=>{account.textContent='Test User aa@example.org';});
  assert.match(await submit(page,{email:{...msg,from:'a{2}@example.org'}}),/sender/);
  assert.deepEqual(state.sent,[]);
});

test('changing the subject after verification stops the click',async t=>{
  const {page,state}=await fixture(t);
  assert.notEqual(await submit(page,{reserve:()=>page.locator('#subject').fill('Unapproved replacement')}),'recorded');
  assert.deepEqual(state.sent,[]);
});

const old = 'Dec 3 at 4:08 pm';
for (const [age,label] of [['old','Dec 3 at 4:08 pm'],['new','Just now']]) {
  test('does not send when the task already shows the same email with a time that is '+age,async t=>{
    const {page,state}=await fixture(t,{entries:[fake.entry(label)]});
    assert.match(await submit(page),/already shows this email.*by hand/);
    assert.deepEqual(state.sent,[]);
  });
}

for (const [how,text] of [
  ['with dots','First line Sec...'],
  ['with a Show more button','<span>First line Sec</span><button>Show more</button>']
]) {
  test('does not send when the task already shows the same email shortened '+how,async t=>{
    const {page,state}=await fixture(t,{entries:[fake.entry(old,text)]});
    assert.match(await submit(page),/already shows this email.*by hand/);
    assert.deepEqual(state.sent,[]);
  });
}

test('sends when the task shows a different shortened email',async t=>{
  const {page,state}=await fixture(t,{entries:[fake.entry(old,'First line of another... <button>Show more</button>')]});
  assert.equal(await submit(page),'recorded');
  assert.deepEqual(state.sent,[approved]);
});

// The page shows each entry at once, before the server answers.
for (const [reason,server,expected] of [
  ['the server refuses it and the page keeps the entry',{status:500},/outcome unknown/],
  ['the entry says it failed',{status:500,refused:'Just now</time><span>Failed to send. Retry</span><time hidden>'},/problem on the entry/],
  ['the saved entry says it failed',{saved:'<article><div><span>Comment sent via email to</span><span>one@example.com</span></div><h4>Hello</h4><time>Just now</time><p>First line<br>Second line</p><button aria-label="Retry"></button></article>'},/problem on the entry/],
  ['the saved entry is still being sent',{saved:fake.entry('Just now').replace('</article>','<span>Sending</span></article>')},/nothing shows it is from this send/],
  ['the task shows it twice',{saved:fake.entry('Just now')+fake.entry('Just now')},/outcome unknown/]
]) {
  test('does not report success when '+reason,async t=>{
    const {page,state}=await fixture(t,server);
    const stage=await submit(page);
    assert.match(stage,expected);
    assert.match(stage,/Do not retry/);
    assert.equal(state.sent.length,1);
  });
}

for (const [reason,html,text] of [
  ['an old identical entry loads late',fake.entry(old)],
  ['a late entry shows no time',fake.entry('')],
  ['only the text of a late entry says just now',fake.entry(old,'Shipped just now'),'Shipped just now'],
  ['a late entry repeats a text with just now',fake.entry('','<b>Just now</b> <q><b>Just now</b></q>'),'Just now'],
  ['a longer late text ends in just now',fake.entry('','<b>First line<br>Second line</b><br><i>just now</i>').replace('<p>','<p>Dear all, ')],
  ['a dated late entry has a line that says just now',fake.entry(old,'<b>First line<br>Second line</b><i>just now</i>')],
  ['a reply to a late entry says just now',fake.entry('').replace('</article>','<div><span>Thanks</span><time>Just now</time></div></article>')],
  ['a longer late text has just now as its next line',fake.entry('','<b>First line<br>Second line</b><div>just now</div>')],
  ['a reply to a late entry starts with just now',fake.entry('').replace('</article>','<div><time>Just now</time><span>Thanks</span></div></article>')]
]) {
  test('does not report success when nothing was sent and '+reason,async t=>{
    const {page,state}=await fixture(t);
    await page.evaluate(html=>{send.onclick=()=>setTimeout(()=>log.insertAdjacentHTML('afterend',html),100);},html);
    state.entries.push(html);
    const stage=await submit(page,{email:{...msg,body:text||msg.body}});
    assert.match(stage,/outcome unknown.*nothing shows it is from this send.*Do not retry/);
    assert.deepEqual(state.sent,[]);
  });
}

test('does not report success for an entry that appeared just before a click that sent nothing',async t=>{
  const {page,state}=await fixture(t);
  await page.evaluate(()=>{send.onclick=()=>{};});
  const byHand=fake.entry('Just now');
  assert.match(await submit(page,{reserve:async()=>{
    state.entries.push(byHand);
    await page.evaluate(html=>log.insertAdjacentHTML('afterend',html),byHand);
  }}),/outcome unknown/);
  assert.deepEqual(state.sent,[]);
});

test('reports success for its own entry while an old identical one loads late',async t=>{
  const {page,state}=await fixture(t);
  await page.evaluate(html=>send.addEventListener('click',()=>log.insertAdjacentHTML('afterend',html)),fake.entry(old));
  state.entries.push(fake.entry(old));
  assert.equal(await submit(page),'recorded');
  assert.deepEqual(state.sent,[approved]);
});

test('reports success when a line of its text is a date',async t=>{
  const {page}=await fixture(t,{saved:fake.entry('Just now','<b>Dec 3</b><br>Works for me')});
  await page.evaluate(html=>{
    const submit=send.onclick;
    send.onclick=async()=>{ await submit(); document.querySelector('article').outerHTML=html; };
  },fake.entry('Just now','<b>Dec 3</b><br>Works for me'));
  assert.equal(await submit(page,{email:{...msg,body:'Dec 3\nWorks for me'}}),'recorded');
});

test('a second attempt with the same envelope remains blocked after an interruption', t=>{
  const profile=fs.mkdtempSync(path.join(os.tmpdir(),'email-'));
  t.after(()=>fs.rmSync(profile,{recursive:true}));
  reserveAttempt(profile,msg);
  assert.throws(()=>reserveAttempt(profile,{...msg,to:msg.to.toUpperCase()}),{code:'EEXIST'});
  reserveAttempt(profile,{...msg,body:'Separate message'});
});

// Run the whole driver as the command does, with a browser that serves the local page.
// With orphan set, the process that started the driver ends while the browser opens.
async function drive(t, commandPid, orphan = false) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'email-'));
  t.after(()=>fs.rmSync(dir,{recursive:true}));
  fs.mkdirSync(path.join(dir,'email-profile'),{mode:0o700});
  const sent=path.join(dir,'sent');
  const started=path.join(dir,'started');
  const driver=path.join(__dirname,'email.cjs');
  const starter=`require('node:child_process').spawn(process.execPath,[${JSON.stringify(driver)}],{stdio:'inherit'});
    setInterval(()=>{ if (require('node:fs').existsSync(${JSON.stringify(started)})) process.exit(); },5);`;
  const child=spawn(process.execPath,orphan ? ['-e',starter] : [driver],{cwd:dir,stdio:['pipe','pipe','inherit'],
    env:{...process.env,CLICKUP_PLAYWRIGHT_DIR:path.join(__dirname,'testdata','clickup_page.cjs'),
      REAL_PLAYWRIGHT:process.env.CLICKUP_PLAYWRIGHT_DIR || require.resolve('playwright'),SENT_FILE:sent,STARTED_FILE:started,CLICKUP_EMAIL_COMMAND_PID:String(commandPid)}});
  child.stdin.end(JSON.stringify(msg));
  let out='';
  for await (const chunk of child.stdout) out+=chunk;
  return {result:JSON.parse(out),sent:fs.existsSync(sent)};
}

test('the driver sends while its command is running',async t=>{
  assert.deepEqual(await drive(t,process.pid),{result:{status:'ok'},sent:true});
});

test('the driver stops before the click when its command is gone',async t=>{
  const command=spawn(process.execPath,['-e','']);
  await new Promise(done=>command.on('exit',done));
  const {result,sent}=await drive(t,command.pid);
  assert.equal(result.status,'failed');
  assert.equal(sent,false);
});

test('the driver stops before the click when the process that started it has ended',async t=>{
  const {result,sent}=await drive(t,process.pid,true);
  assert.equal(result.status,'failed');
  assert.equal(sent,false);
});
