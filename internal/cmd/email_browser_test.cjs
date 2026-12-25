'use strict';

// Run with node --test internal/cmd/email_browser_test.cjs.
// The browser is offline. No task, account or external network is required.
const {test, before, after} = require('node:test');
const assert = require('node:assert/strict');
const {chromium} = require(process.env.CLICKUP_PLAYWRIGHT_DIR || 'playwright');
const {compose} = require('./email.cjs');

let browser;
before(async () => {
  browser = await chromium.launch({chromiumSandbox:true,
    ...(process.platform==='darwin' ? {channel:'chrome'} : {})});
});
after(async () => { await browser?.close(); });
const msg = {task_id:'abc123',from:'test@example.org',to:'one@example.com',
  subject:'Hello',body:'First line\nSecond line'};

async function fixture(t) {
  const page = await browser.newPage({offline:true});
  t.after(() => page.close());
  page.setDefaultTimeout(1000);
  await page.route('**/*', route => route.fulfill({contentType:'text/html',body:`
    <button>Copy Task ID abc123</button>
    <button role="tab" aria-selected="true">Email</button>
    <section role="tabpanel" aria-label="Email">
      <div><span>From:</span><button onclick="account.hidden=false" id="sender">Support</button></div>
      <button>To:</button><input id="to"><button>Cc</button><button>Bcc</button>
      <input id="subject" placeholder="Subject:" aria-label="Subject:">
      <div contenteditable="true" id="body"></div><button id="send" disabled>Send</button>
    </section>
    <div role="option" id="account" hidden>Test User test@example.org</div>
    <div id="log"></div>
    <script>
      account.onclick=()=>{sender.innerText='Test User'; account.hidden=true;};
      to.onkeydown=e=>{
        if(e.key!=='Enter')return;
        const chip=document.createElement('div');
        chip.innerHTML='<span></span><button>Remove</button>';
        chip.firstChild.textContent=to.value;
        to.before(chip);
        to.value='';
      };
      body.oninput=()=>{send.disabled=false;};
      const record=(label,text='First line<br>Second line')=>log.insertAdjacentHTML('afterend','<article><div><span>Comment sent via email to</span><span>one@example.com</span></div><h4>Hello</h4><p>'+text+'</p><time>'+label+'</time></article>');
      send.onclick=()=>{
        log.textContent=JSON.stringify([sender.innerText,to.previousElementSibling.firstChild.textContent,subject.value,body.innerText]);
        record('Just now');
      };
    </script>`}));
  await page.goto('https://app.clickup.com/t/1234/abc123');
  return page;
}

test('submits the exact single recipient, sender, subject and multiline text',async t=>{
  const page=await fixture(t);
  await compose(page,msg,()=>{},()=>{});
  assert.deepEqual(JSON.parse(await page.locator('#log').innerText()),
    ['Test User','one@example.com','Hello','First line\nSecond line']);
});

for (const [reason,change,expected] of [
  ['wrong task',()=>history.replaceState({},'', '/t/other'),/verify the task/],
  ['existing draft',()=>{subject.value='Keep this';},/existing draft/],
  ['wrong sender',()=>{account.onclick=()=>{account.hidden=true;};},/sender/],
  ['ambiguous sender name',()=>{account.insertAdjacentHTML('afterend','<div role="option">Test User other@example.org</div>');},/sender/],
  ['extra recipient',()=>{body.addEventListener('input',()=>to.before(to.previousElementSibling.cloneNode(true)));},/mismatch/]
]) {
  test('does not send with '+reason,async t=>{
    const page=await fixture(t);
    await page.evaluate(change);
    let stage;
    await assert.rejects(compose(page,msg,()=>{},s=>{stage=s;}));
    assert.match(stage,expected);
    assert.equal(await page.locator('#log').innerText(),'');
  });
}

test('a literal address containing braces never selects a different sender', async t=>{
  const page=await fixture(t);
  await page.evaluate(()=>{account.textContent='Test User aa@example.org';});
  await assert.rejects(compose(page,{...msg,from:'a{2}@example.org'},()=>{},()=>{}));
  assert.equal(await page.locator('#log').innerText(),'');
});

test('changing the subject after verification stops the click',async t=>{
  const page=await fixture(t);
  await assert.rejects(compose(page,msg,async ()=>{
    await page.locator('#subject').fill('Unapproved replacement');
  },()=>{}));
  assert.equal(await page.locator('#log').innerText(),'');
});

for (const [reason,change,body] of [
  ['an old identical entry loads late',()=>{send.onclick=()=>setTimeout(()=>record('Dec 3 at 4:08 pm'),100);}],
  ['a late entry shows no time',()=>{send.onclick=()=>setTimeout(()=>record(''),100);}],
  ['only the text of a late entry says just now',()=>{send.onclick=()=>setTimeout(()=>record('Dec 3','Shipped just now'),100);},'Shipped just now'],
  ['an entry from before the click changes its time',()=>{record('Dec 3'); send.onclick=()=>{document.querySelector('time').textContent='Just now';};}]
]) {
  test('does not report success when nothing was sent and '+reason,async t=>{
    const page=await fixture(t);
    await page.evaluate(change);
    let stage;
    await assert.rejects(compose(page,{...msg,body:body||msg.body},()=>{},s=>{stage=s;},1000));
    assert.match(stage,/send outcome unknown.*Do not retry/);
    assert.equal(await page.locator('#log').innerText(),'');
  });
}

test('reports success for its own entry while an old identical one loads late',async t=>{
  const page=await fixture(t);
  await page.evaluate(()=>{
    const submit=send.onclick;
    send.onclick=()=>{record('Dec 3'); setTimeout(submit,300);};
  });
  await compose(page,msg,()=>{},()=>{});
  assert.notEqual(await page.locator('#log').innerText(),'');
});

test('does not send when an identical email was recorded in the last minute',async t=>{
  const page=await fixture(t);
  await page.evaluate(()=>record('Just now'));
  let stage;
  await assert.rejects(compose(page,msg,()=>{},s=>{stage=s;}));
  assert.match(stage,/identical email from the last minute/);
  assert.equal(await page.locator('#log').innerText(),'');
});

test('a second attempt with the same envelope remains blocked after an interruption', t=>{
  const fs=require('node:fs');
  const path=require('node:path');
  const {reserveAttempt}=require('./email.cjs');
  const profile=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'email-'));
  t.after(()=>fs.rmSync(profile,{recursive:true}));
  reserveAttempt(profile,msg);
  assert.throws(()=>reserveAttempt(profile,{...msg,to:msg.to.toUpperCase()}),{code:'EEXIST'});
  reserveAttempt(profile,{...msg,body:'Separate message'});
});
