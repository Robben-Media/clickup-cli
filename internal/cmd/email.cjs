'use strict';

// This runs from the CLI configuration directory, with the envelope on stdin.
// Interact only with the task UI. Never read session data or replay requests.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

async function compose(page, msg, reserve, stage) {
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
  const address = from.replace(/[.*+?^$()|[\]\\]/g,'\\$&');
  const accounts = page.getByRole('option').or(page.getByRole('menuitem')).filter({visible:true});
  const account = accounts.filter({
    hasText:new RegExp('(?:^|\\s|<)' + address + '>?$','i'), visible:true
  });
  const label = (await account.innerText()).replace(new RegExp(address,'i'),'').replace(/[<>]/g,'').trim();
  const names = (await accounts.allInnerTexts()).map(text =>
    text.replace(/<?[^\s<>]+@[^\s<>]+>?$/, '').trim());
  if (!label || names.filter(name=>name===label).length !== 1) throw Error();
  await account.click();
  await account.waitFor({state:'hidden'});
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
    .filter({hasText:subject});
  const normalize = text => text.replace(/\s+/g, ' ').trim();
  const copies = async () => (await matching.allInnerTexts())
    .filter(text => normalize(text).includes(normalize(body))).length;
  const before = await matching.count();
  const previousCopies = await copies();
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
  stage('this email was already attempted or its local receipt cannot be reserved. Check the task and Sent mail');
  reserve();
  stage('send outcome unknown. Check the task and Sent mail. Do not retry');
  await send.click();
  await matching.nth(before).waitFor({timeout:20000});
  if (await copies() !== previousCopies + 1) throw Error();
  await checkTask();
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
    const key = msg && createHash('sha256').update(JSON.stringify({
      ...msg, from:msg.from.toLowerCase(), to:msg.to.toLowerCase()
    })).digest('hex');
    const receipt = key && path.join(profile, 'attempt-' + key);
    if (receipt && fs.existsSync(receipt)) {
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
      await browser.waitForEvent('close',{timeout:0});
    } else {
      await page.goto('https://app.clickup.com/t/' + msg.task_id, {waitUntil:'domcontentloaded',timeout:30000});
      await compose(page,msg,()=>fs.writeFileSync(receipt,'attempted\n',{flag:'wx',mode:0o600}),stage);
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
  module.exports = {compose};
}
