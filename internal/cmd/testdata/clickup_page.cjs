'use strict';

// A local stand-in for the ClickUp task page and the server behind it. Used only
// by email_browser_test.cjs. Every request is answered here.
const fs = require('node:fs');

const entry = (label, text = 'First line<br>Second line') =>
  '<article><div><span>Comment sent via email to</span><span>one@example.com</span></div><h4>Hello</h4><time>' +
  label + '</time><p>' + text + '</p></article>';

const html = (entries, refused) => `<!doctype html>
  <button>Copy Task ID abc123</button>
  <button role="tab" aria-selected="true">Email</button>
  <section role="tabpanel" aria-label="Email">
    <div><span>From:</span><button id="sender">Support</button></div>
    <div><button>To:</button><input id="to"><button id="cc">Cc</button><button id="bcc">Bcc</button></div>
    <input id="subject" placeholder="Subject:" aria-label="Subject:">
    <div contenteditable="true" id="body"></div><button id="send" disabled>Send</button>
  </section>
  <div role="option" id="account" hidden>Test User test@example.org</div>
  <div id="log"></div>${entries.join('')}
  <script>
    const options=hidden=>document.querySelectorAll('[role=option]').forEach(o=>{o.hidden=hidden;});
    sender.onclick=()=>options(false);
    account.onclick=()=>{sender.innerText='Test User'; options(true);};
    to.onkeydown=e=>{
      if(e.key!=='Enter')return;
      const chip=document.createElement('div');
      chip.innerHTML='<span></span><button>Remove</button>';
      chip.firstChild.textContent=to.value;
      to.before(chip);
      to.value='';
    };
    body.addEventListener('input',()=>{send.disabled=false;});
    send.onclick=async()=>{
      log.insertAdjacentHTML('afterend',${JSON.stringify(entry('Just now'))});
      const answer=await fetch('/send',{method:'POST',body:JSON.stringify(
        [sender.innerText,to.previousElementSibling.firstChild.textContent,subject.value,body.innerText])});
      if(!answer.ok)log.nextElementSibling.outerHTML=${JSON.stringify(entry(refused))};
    };
  </script>`;

// serve answers for the server. entries is its history, status its answer to a
// send, saved what an accepted email adds to the history and refused the time
// the page puts on a rejected one.
async function serve(context, {entries = [], status = 200, saved = entry('Just now'), refused = 'Just now'} = {}) {
  const state = {entries:[...entries],sent:[]};
  await context.route('**/*', route => {
    const request = route.request();
    if (new URL(request.url()).pathname !== '/send') {
      return route.fulfill({contentType:'text/html',body:html(state.entries,refused)});
    }
    state.sent.push(JSON.parse(request.postData()));
    if (status === 200) state.entries.push(saved);
    return route.fulfill({status,body:''});
  });
  return state;
}

// The driver loads this file in place of Playwright and gets an offline browser.
const chromium = {
  async launchPersistentContext(profile, options) {
    fs.writeFileSync(process.env.STARTED_FILE,'');
    const real = require(process.env.REAL_PLAYWRIGHT);
    const context = await real.chromium.launchPersistentContext(profile,{...options,offline:true});
    const state = await serve(context);
    context.on('close',()=>{ if (state.sent.length) fs.writeFileSync(process.env.SENT_FILE,''); });
    return context;
  }
};

module.exports = {entry,serve,chromium};
