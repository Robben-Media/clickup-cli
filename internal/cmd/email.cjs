'use strict';

// This runs from the CLI configuration directory, with the envelope on stdin.
// Interact only with the task UI. Never read session data or replay requests.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

// sentEntries reads the task's outgoing entries that carry this email. ClickUp can
// load older history at any time, so an entry is fresh only if its own time label
// says it was just made. A label is an element above the body whose whole text is a
// time. What follows the body can be more of an older email, or a reply to it.
function sentEntries(page, {to,subject,body}, known) {
  return page.getByText('Comment sent via email to', {exact:true}).locator('..')
    .filter({has:page.getByText(to,{exact:true})}).locator('..')
    .filter({has:page.getByText(subject,{exact:true})})
    .evaluateAll((els,{known,to,subject,body})=>{
      const flat = text => (text || '').replace(/\s+/g,' ').trim();
      const textOf = el => flat(el.innerText);
      const justNow = /^(just now|[1-5]?\d ?s(ec(ond)?s?)? ago)$/i;
      const time = /^(just now|(yesterday|today)\b.{0,20}|(an?|\d+) ?(s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?|d|days?|w|wks?|weeks?|months?|y|yrs?|years?)( ago)?|((jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]* \d{1,2}|\d{1,4}[:\/.-]\d{2})\b.{0,30})$/i;
      const failure = /\b(fail(ed|ure)?|retry|not sent|unsent|undelivered|bounced|could ?n.t|could not|unable|error)\b/i;
      const pending = /\b(sending|pending|queued|scheduled)\b/i;
      const holdsBody = el => textOf(el).includes(flat(body));
      const innermost = (list,test) => list.filter(el => test(el) && ![...el.children].some(test));
      // A long email can be shortened to its beginning, with dots or "Show more".
      const beginsBody = (el,entry) => {
        const start = textOf(el).replace(/\s*(…|\.{3})?\s*((show|see|read|view) more)?$/i,'');
        return start.length > 9 && start !== flat(subject) && flat(body).startsWith(start) &&
          (start !== textOf(el) || /\b(show|see|read|view) more\b/i.test(textOf(entry)));
      };
      const found = {all:0,fresh:0,failed:0};
      for (const entry of els) {
        if (known?.has(entry)) continue;
        const parts = [...entry.querySelectorAll('*')].filter(el => el.getClientRects().length);
        if (!holdsBody(entry)) {
          if (parts.some(el => beginsBody(el,entry))) found.all++;
          continue;
        }
        found.all++;
        let rest = textOf(entry);
        for (const part of [body,subject,to]) rest = rest.replace(flat(part),()=>'|');
        rest += parts.map(el => ' | ' + (el.getAttribute('aria-label') || '') + ' | ' + (el.title || '')).join('');
        if (failure.test(rest)) { found.failed++; continue; }
        const bodies = innermost(parts,holdsBody);
        const times = innermost(parts.filter(el => !bodies.some(b => b.contains(el))),
          el => time.test(textOf(el)) && textOf(el) !== flat(subject));
        if (pending.test(rest) || !bodies.length || times.length !== 1 || !justNow.test(textOf(times[0]))) continue;
        const [label] = times;
        if (bodies.every(b => label.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)) found.fresh++;
      }
      return found;
    },{known,to,subject,body});
}

// composerState lists the visible words, button names and addresses of the whole
// composer outside the text, and any filled field besides recipient and subject.
function composerState(recipient, subject) {
  return recipient.evaluate((input,subject)=>{
    const buttons = el => [...el.querySelectorAll('button,[role="button"]')].filter(b => b.getClientRects().length)
      .map(b => (b.getAttribute('aria-label') || b.innerText || b.title || '').trim());
    const row = input.closest('[role="tabpanel"]');
    if (!row || !buttons(row).includes('Cc') || !buttons(row).includes('Bcc')) throw Error();
    const outside = el => !el.closest('[contenteditable="true"]');
    const words = [];
    const walk = document.createTreeWalker(row,NodeFilter.SHOW_TEXT);
    while (walk.nextNode()) {
      const el = walk.currentNode.parentElement;
      if (outside(el) && el.getClientRects().length) words.push(...walk.currentNode.data.split(/\s+/).filter(Boolean));
    }
    const hints = [...row.querySelectorAll('[title],[aria-label]')].filter(outside)
      .flatMap(el => [el.title,el.getAttribute('aria-label')]);
    const addresses = [...words,...hints].join(' ').match(/[^\s<>(),;:"]+@[^\s<>(),;:"]+/g) || [];
    const filled = [...row.querySelectorAll('input:not([type]),input[type="text"],input[type="email"],input[type="search"],textarea')]
      .filter(i => i !== input && i.value && i.value !== subject).length;
    return {words,buttons:buttons(row),addresses,filled};
  },subject);
}

// extras returns the items of after that before and allowed do not account for.
function extras(after, before, allowed) {
  const spare = [...before,...allowed];
  return after.filter(item => {
    const at = spare.indexOf(item);
    if (at >= 0) spare.splice(at,1);
    return at < 0;
  });
}

async function compose(page, msg, reserve, stage, {wait = 20000, settle = 5000} = {}) {
  const {task_id: id, from, to, subject, body} = msg;
  const button = (root, name) => root.getByRole('button', {name, exact: true});
  const taskOn = p => button(p, 'Copy Task ID ' + id);
  const task = taskOn(page);
  const email = page.getByRole('tab', {name: 'Email', exact: true});
  const checkTask = async (p = page) => {
    const url = new URL(p.url());
    if (url.origin !== 'https://app.clickup.com' ||
        !new RegExp('^/t/(?:[0-9]+/)?' + id + '/?$').test(url.pathname) ||
        !await taskOn(p).isVisible()) throw Error();
  };

  stage('cannot verify the task. Check access and run email login if necessary');
  await task.waitFor({timeout:30000});
  await checkTask();
  stage('cannot identify a single email composer on the requested task');
  await email.click();
  const box = page.getByRole('tabpanel', {name:'Email', exact:true});
  const title = box.getByRole('textbox', {name: /^Subject:?$/});
  const editor = box.locator('[contenteditable="true"]:visible');
  const recipient = box.getByRole('textbox',{name:'',exact:true}).and(box.locator('input:visible'));
  const send = button(box, 'Send');
  const remove = button(box, 'Remove');
  const attached = async () => await box.getByRole('button',{name:/\b(remove|delete|detach)\b/i}).count() > 0 ||
    await box.evaluate(el => {
      const walk = document.createTreeWalker(el,NodeFilter.SHOW_TEXT);
      while (walk.nextNode()) {
        const parent = walk.currentNode.parentElement;
        if (!parent.closest('[contenteditable="true"]') && parent.getClientRects().length &&
            /\S\.(pdf|docx?|xlsx?|pptx?|csv|txt|png|jpe?g|gif|webp|heic|svg|zip|mp4|mov|ics|eml|html?)\b/i.test(walk.currentNode.data)) return true;
      }
      return false;
    });
  await title.waitFor();
  await editor.waitFor();
  stage('existing draft or unexpected fields. Inspect the task before sending');
  if (await title.inputValue() || await recipient.inputValue() ||
      (await editor.innerText()).trim() ||
      await attached() || await send.isEnabled()) throw Error();
  const pristine = await composerState(recipient,subject);

  stage('the requested sender is unavailable or ambiguous');
  const fromRow = box.getByText('From:', {exact:true}).locator('..');
  const chooser = fromRow.getByRole('button');
  await chooser.click();
  const accounts = page.getByRole('option').or(page.getByRole('menuitem')).filter({visible:true});
  await accounts.first().waitFor();
  const choices = (await accounts.allInnerTexts()).map((text,index)=>{
    const parts = text.trim().split(/\s+/);
    const address = parts.pop().replace(/^<|>$/g,'').toLowerCase();
    return {address,label:parts.join(' '),index,text};
  });
  const matches = choices.filter(c=>c.address===from.toLowerCase());
  if (matches.length!==1) throw Error();
  const {label,index,text} = matches[0];
  if (!label || choices.filter(c=>c.label===label).length !== 1) throw Error();
  const account = accounts.nth(index);
  await account.evaluate((el,expected)=>{
    if (el.innerText!==expected) throw Error();
    el.click();
  },text);
  await accounts.first().waitFor({state:'hidden'});
  const chosen = await chooser.innerText();
  if (chosen.trim() !== label) throw Error();

  stage('recipient entry failed. Inspect the unsent draft');
  await recipient.fill(to);
  await recipient.press('Enter');
  await remove.waitFor();
  await title.fill(subject);
  await editor.fill(body);
  await send.waitFor();
  stage('draft or recipient mismatch. Inspect the unsent draft');
  const split = text => text.trim().split(/\s+/);
  // Anything new in the composer that is not the approved address or the chosen
  // sender could be a Cc, a Bcc or an attachment, whatever its button says.
  const nothingAdded = async () => {
    const row = await composerState(recipient,subject);
    return !row.filled && row.addresses.every(a => [to,from].some(ok => ok.toLowerCase() === a.toLowerCase())) &&
      !extras(row.words,pristine.words,[...split(chosen),to,'Remove']).length &&
      !extras(row.buttons.filter(name => !name.includes(to)),pristine.buttons,[chosen.trim(),'Remove']).length;
  };
  const onlyText = () => editor.evaluate((el,body)=>{
    const bare = text => text.replace(/[\s\u200b\ufeff]/g,'');
    return bare(el.textContent) === bare(body) &&
      !el.querySelector('img[src],svg,picture,video,audio,iframe,object,embed,canvas,input,[style*="url("]');
  },body);
  const verifyDraft = async () => {
    await checkTask();
    if (await email.getAttribute('aria-selected') !== 'true' ||
        await chooser.innerText() !== chosen ||
        await remove.count() !== 1 || await recipient.inputValue() ||
        !await remove.locator('..').getByText(to,{exact:true}).isVisible() ||
        await title.inputValue() !== subject ||
        (await editor.innerText()).replace(/\r\n/g,'\n').replace(/\n$/,'') !== body ||
        !await onlyText() || !await nothingAdded() ||
        !await send.isEnabled()) throw Error();
  };
  await verifyDraft();
  await send.click({trial:true});
  await verifyDraft();
  // Pin the elements and visible state before reserving. A rerender or edit
  // during the reservation must not redirect Send to another draft.
  const panel = await box.elementHandle();
  const target = await send.elementHandle();
  const marker = await task.elementHandle();
  const tab = await email.elementHandle();
  const snapshot = await panel.evaluate(el => [el.innerHTML, [...el.querySelectorAll('input')].map(i=>i.value)]);
  const url = page.url();
  await verifyDraft();
  stage('the task already shows this email, so nothing was sent. If it has to go out again, send it by hand in ClickUp');
  if ((await sentEntries(page,msg)).all) throw Error();
  stage('this email was already attempted or its local receipt cannot be reserved. Check the task and Sent mail');
  await reserve();
  stage('send outcome unknown. Check the task and Sent mail. Do not retry');
  const confirm = async (p, known) => {
    const deadline = Date.now() + wait;
    let found = await sentEntries(p,msg,known);
    while (!found.fresh && !found.failed && Date.now() < deadline) {
      await p.waitForTimeout(100);
      found = await sentEntries(p,msg,known);
    }
    if (found.fresh || found.failed) {
      await p.waitForTimeout(settle);
      found = await sentEntries(p,msg,known);
    }
    if (found.failed) {
      stage('send outcome unknown. ClickUp shows a problem on the entry. Check the task and Sent mail. Do not retry');
    } else if (!found.fresh && found.all) {
      stage('send outcome unknown. A matching entry appeared, but nothing shows it is from this send. Check the task and Sent mail. Do not retry');
    }
    if (found.fresh !== 1 || found.failed) throw Error();
  };
  const known = await target.evaluateHandle((el,{panel,marker,tab,snapshot,url})=>{
    const current = [panel.innerHTML, [...panel.querySelectorAll('input')].map(i=>i.value)];
    if (location.href!==url || !marker.isConnected || !tab.isConnected ||
        tab.getAttribute('aria-selected')!=='true' || !panel.contains(el) ||
        !el.isConnected || el.disabled || !el.getClientRects().length ||
        JSON.stringify(current)!==JSON.stringify(snapshot)) throw Error();
    const known = new WeakSet(document.querySelectorAll('*'));
    el.click();
    return known;
  },{panel,marker,tab,snapshot,url});
  await confirm(page,known);
  // The page can show the entry before the server answers. Read the task again
  // in a second tab, because reloading this one could cancel a slow request.
  const second = await page.context().newPage();
  try {
    second.setDefaultTimeout(8000);
    await second.goto(url,{waitUntil:'domcontentloaded',timeout:30000});
    await taskOn(second).waitFor({timeout:30000});
    await checkTask(second);
    await confirm(second);
  } finally {
    await second.close();
  }
}

function receiptPath(profile,msg) {
  const key = createHash('sha256').update(JSON.stringify([
    msg.task_id,msg.from.toLowerCase(),msg.to.toLowerCase(),msg.subject,msg.body
  ])).digest('hex');
  return path.join(profile,'attempt-'+key);
}

function reserveAttempt(profile,msg) {
  const file = fs.openSync(receiptPath(profile,msg),'wx',0o600);
  try { fs.fsyncSync(file); } finally { fs.closeSync(file); }
  if (process.platform!=='win32') {
    const dir = fs.openSync(profile,'r');
    try { fs.fsyncSync(dir); } finally { fs.closeSync(dir); }
  }
}

// A killed command cannot report what this process does, so stop before sending.
// Its process number can outlive it, but this process then gets a new parent.
const parent = process.ppid;
function requireCommand() {
  if (process.ppid !== parent) throw Error();
  process.kill(Number(process.env.CLICKUP_EMAIL_COMMAND_PID || NaN),0);
}

async function run() {
  let problem = 'install Playwright in the CLI configuration directory or set CLICKUP_PLAYWRIGHT_DIR to its absolute package path';
  const stage = value => { problem = value; };
  let browser;
  try {
    const pkg = process.env.CLICKUP_PLAYWRIGHT_DIR || path.resolve('node_modules/playwright');
    if (!path.isAbsolute(pkg)) throw Error();
    const {chromium} = require(pkg);
    const msg = JSON.parse(fs.readFileSync(0,'utf8'));
    const profile = path.resolve('email-profile');
    stage('no ClickUp email profile. Run email login first');
    if (msg && !fs.existsSync(profile)) throw Error();
    stage('cannot open the dedicated browser. Check Chromium installation and close any other email login window');
    fs.mkdirSync(profile,{recursive:true,mode:0o700});
    if (process.platform !== 'win32' && (fs.lstatSync(profile).mode & 0o077)) throw Error();
    if (msg && fs.existsSync(receiptPath(profile,msg))) {
      stage('already attempted. Check the task and Sent mail before taking any action');
      throw Error();
    }
    browser = await chromium.launchPersistentContext(profile, {
      headless:Boolean(msg), chromiumSandbox:true, locale:'en-US',
      ...(process.platform==='darwin' ? {channel:'chrome'} : {})
    });
    const page = browser.pages()[0] || await browser.newPage();
    page.setDefaultTimeout(8000);
    stage('could not open ClickUp. Check your connection and sign-in');
    if (!msg) {
      await page.goto('https://app.clickup.com/', {waitUntil:'domcontentloaded'});
      await page.waitForEvent('close',{timeout:0});
    } else {
      await page.goto('https://app.clickup.com/t/' + msg.task_id, {waitUntil:'domcontentloaded',timeout:30000});
      await compose(page,msg,()=>{ requireCommand(); reserveAttempt(profile,msg); },stage);
    }
    return {status:'ok'};
  } catch {
    return {status:'failed',problem};
  } finally {
    if (browser) await browser.close().catch(()=>{});
  }
}

if (require.main === module || !require.main) {
  run().then(result=>process.stdout.write(JSON.stringify(result)));
} else {
  module.exports = {compose,reserveAttempt};
}
