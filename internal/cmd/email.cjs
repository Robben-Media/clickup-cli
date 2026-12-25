'use strict';

// This runs from the CLI configuration directory, with the envelope on stdin.
// Interact only with the task UI. Never read session data or replay requests.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

async function compose(page, msg, reserve, stage, wait = 20000) {
  const {task_id: id, from, to, subject, body} = msg;
  const button = (root, name) => root.getByRole('button', {name, exact: true});
  const task = button(page, 'Copy Task ID ' + id);
  const email = page.getByRole('tab', {name: 'Email', exact: true});
  const checkTask = async () => {
    const url = new URL(page.url());
    if (url.origin !== 'https://app.clickup.com' ||
        !new RegExp('^/t/(?:[0-9]+/)?' + id + '/?$').test(url.pathname) ||
        !await task.isVisible()) throw Error();
  };

  stage('cannot verify the task. Check access and run email login if necessary');
  await task.waitFor({timeout: 30000});
  await checkTask();
  stage('cannot identify a single email composer on the requested task');
  await email.click();
  const box = page.getByRole('tabpanel', {name:'Email', exact:true});
  const title = box.getByRole('textbox', {name: /^Subject:?$/});
  const editor = box.locator('[contenteditable="true"]:visible');
  const recipient = box.getByRole('textbox',{name:'',exact:true}).and(box.locator('input:visible'));
  const send = button(box, 'Send');
  const remove = button(box, 'Remove');
  await title.waitFor();
  await editor.waitFor();
  stage('existing draft or unexpected fields. Inspect the task before sending');
  if (await title.inputValue() || await recipient.inputValue() ||
      (await editor.innerText()).trim() || await remove.count() ||
      await box.getByRole('button',{name:/remove (attachment|file)/i}).count() ||
      await send.isEnabled()) throw Error();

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
  const outgoing = page.getByText('Comment sent via email to', {exact:true}).locator('..')
    .filter({has:page.getByText(to,{exact:true})});
  const matching = outgoing.locator('..')
    .filter({has:page.getByText(subject,{exact:true})});
  // ClickUp can load older history at any time, so a new element alone does not
  // prove a send. Count an entry only if it was absent at the click and its own
  // time label, outside the recipient, subject and body, says it was just made.
  const entries = known => matching.evaluateAll((els,{known,to,subject,body})=>{
    const flat = text => text.replace(/\s+/g,' ').trim();
    const found = {current:0,unproven:0};
    for (const el of els) {
      let text = flat(el.innerText);
      if (known?.has(el) || !text.includes(flat(body))) continue;
      for (const part of [body,subject,to]) text = text.replace(flat(part),()=>'|');
      if (/\b(just now|[1-5]?\d ?s(ec(ond)?s?)? ago)\b/i.test(text)) found.current++;
      else found.unproven++;
    }
    return found;
  },{known,to,subject,body});
  const verifyDraft = async () => {
    await checkTask();
    if (await email.getAttribute('aria-selected') !== 'true' ||
        await chooser.innerText() !== chosen ||
        await remove.count() !== 1 || await recipient.inputValue() ||
        !await remove.locator('..').getByText(to,{exact:true}).isVisible() ||
        !await button(box, 'Cc').isVisible() || !await button(box, 'Bcc').isVisible() ||
        await title.inputValue() !== subject ||
        (await editor.innerText()).replace(/\r\n/g,'\n').replace(/\n$/,'') !== body ||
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
  stage('the task shows an identical email from the last minute. Check the task and Sent mail');
  if ((await entries()).current) throw Error();
  stage('this email was already attempted or its local receipt cannot be reserved. Check the task and Sent mail');
  await reserve();
  stage('send outcome unknown. Check the task and Sent mail. Do not retry');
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
  const deadline = Date.now() + wait;
  let found = await entries(known);
  while (!found.current && Date.now() < deadline) {
    await page.waitForTimeout(100);
    found = await entries(known);
  }
  if (!found.current && found.unproven) {
    stage('send outcome unknown. A matching entry appeared, but nothing shows it is from this send. Check the task and Sent mail. Do not retry');
  }
  if (found.current !== 1) throw Error();
  await checkTask();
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
      await compose(page,msg,()=>reserveAttempt(profile,msg),stage);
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
