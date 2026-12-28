// Offline production-browser checks for fact identities, inclusion and measured local layout.
// Start a demo server, then: node scripts/check-facts.mjs http://127.0.0.1:4317
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import '../tests/analytics-hooks.mjs';
import { launchBrowser } from './lib/cdp.mjs';
import { DownloadReceipts } from './lib/download-receipts.mjs';
const { newStub } = await import('../src/customer/studio/fixtures.ts');
const base = process.argv[2] ?? 'http://127.0.0.1:4317';
const evidenceDir = process.argv[3] ? join(process.argv[3], 'facts') : null;
if (evidenceDir) mkdirSync(evidenceDir, { recursive: true });
const browser = await launchBrowser();
let passed = 0;
const check = (name, ok) => { assert.ok(ok, name); passed++; console.log(`PASS ${name}`); };
try {
  const page = await browser.newPage({ width: 1280, height: 900 });
  await page.goto(base + '/make');
  const seed = async (count, edition, long = false, collision = false, extra = {}) => {
    const facts = Array.from({ length: count }, (_, i) => ({ id: `f${i}`, label: long ? `Fact ${i} ${'long text '.repeat(100)}` : `Fact ${i}`, value: `Value ${i}`, source: 'offline fixture', confidence: .9, provenance: 'simulated', kept: true }));
    const event = { type: 'concert', title: 'Offline fit test', venue: 'Hall', dateISO: '2026-10-10', setlist: [{ title: 'Occupied back' }], facts, ...extra };
    const stub = newStub(event, 'fact-browser');
    stub.versions[0].edition = edition;
    if (collision) { stub.event.facts[1].id = stub.event.facts[0].id; stub.event.facts.forEach(f=>delete f.clientEntityKey); }
    await page.eval(`localStorage.setItem('ticketstub.wall.v1', ${JSON.stringify(JSON.stringify([stub]))})`);
    await page.goto(base + '/studio/fact-browser');
    await page.waitFor(`document.querySelector('figure[data-edition]')`, 10000);
  };
  const click = async (prefix, selector = "button") => {
    const rect = await page.eval(`(async () => {
      const find = () => [...document.querySelectorAll(${JSON.stringify(selector)})].find((b) =>
        (b.getAttribute('aria-label') || b.textContent.trim()).startsWith(${JSON.stringify(prefix)})
        && !b.disabled
        && !b.closest('[inert]')
        && b.getClientRects().length
        && getComputedStyle(b).visibility !== 'hidden'
      );
      const deadline = Date.now() + 5000;
      let b = find();
      while (!b && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 40));
        b = find();
      }
      if (!b) return null;
      // Wait for finite sheet/overlay slide-in animations and layout stabilization before reading coordinates.
      const anims = [];
      for (let el = b; el; el = el.parentElement) {
        for (const a of el.getAnimations()) {
          if (a.playState === 'running' && a.effect?.getComputedTiming().iterations !== Infinity) anims.push(a);
        }
      }
      if (anims.length) await Promise.race([Promise.all(anims.map((a) => a.finished.catch(() => {}))), new Promise((r) => setTimeout(r, 2000))]);
      if (!b.isConnected) b = find();
      if (!b) return null;
      b.scrollIntoView({ block: 'center', inline: 'center' });
      const frame = () => new Promise((r) => requestAnimationFrame(r));
      await frame();
      let prev = b.getBoundingClientRect();
      for (let i = 0; i < 30; i++) {
        await frame();
        const next = b.getBoundingClientRect();
        if (Math.abs(next.x - prev.x) < 0.5 && Math.abs(next.y - prev.y) < 0.5 && Math.abs(next.width - prev.width) < 0.5 && Math.abs(next.height - prev.height) < 0.5) {
          prev = next;
          break;
        }
        prev = next;
      }
      return { x: prev.x + prev.width / 2, y: prev.y + prev.height / 2 };
    })()`);
    assert.ok(rect, `visible button ${prefix}`);
    await page.click(rect.x, rect.y);
  };
  for (const width of [320, 375, 640, 1280]) {
    await page.resize(width, 900, width === 640 ? 2 : 1);
    for (const edition of ['minimal', 'researched']) {
      await seed(6, edition);
      if (width < 700) await click('Facts');
      check(`${width}/${edition}: local proof resolves`, await page.waitFor(`document.body.textContent.includes('Selected extra facts fit') || document.body.textContent.includes('These facts do not fit completely')`, 10000));
      const status = await page.eval(`document.body.textContent.includes('Selected extra facts fit')`);
      check(`${width}/${edition}: six short facts fit`, status);
      await click('Remove from stub: Fact 0');
      check(`${width}/${edition}: only requested fact removed`, await page.waitFor(`JSON.parse(localStorage.getItem('ticketstub.wall.v1'))[0].event.facts.map(f=>f.kept).join(',') === 'false,true,true,true,true,true'`));
      await click('Add to stub: Fact 0');
      check(`${width}/${edition}: choice restored`, await page.waitFor(`JSON.parse(localStorage.getItem('ticketstub.wall.v1'))[0].event.facts.every(f=>f.kept)`));
      await page.waitFor(`![...document.querySelectorAll('button[aria-label^="Add to stub: Fact 0"]')].some(b=>b.checkVisibility() && !b.closest('[inert]'))`);
      const controls = await page.eval(`(() => { const bs=[...document.querySelectorAll('button[aria-label^="Remove from stub:"]')].filter(b=>b.checkVisibility() && !b.closest('[inert]')); return bs.map(b=>({name:b.getAttribute('aria-label'),pressed:b.getAttribute('aria-pressed'),height:b.getBoundingClientRect().height,minHeight:parseFloat(getComputedStyle(b).minHeight)})); })()`);
      console.log('CONTROLS',width,edition,JSON.stringify(controls));
      check(`${width}/${edition}: action semantics and targets`, controls.length === 6 && controls.every(b=>b.pressed===null && b.minHeight>=44 && Math.round(b.height*100)/100>=44));
      check(`${width}/${edition}: no page overflow`, await page.eval(`document.documentElement.scrollWidth <= innerWidth + 1`));
      if (evidenceDir && edition === 'minimal') await page.screenshot(join(evidenceDir, `facts-${width}.png`));
    }
  }
  await page.resize(1280, 900);
  await seed(2, 'minimal', false, true);
  await click('Remove from stub: Fact 1');
  check('legacy duplicate IDs normalize and target only the second fact', await page.eval(`(() => { const fs=JSON.parse(localStorage.getItem('ticketstub.wall.v1'))[0].event.facts; return fs[0].id === fs[1].id && fs[0].clientEntityKey !== fs[1].clientEntityKey && fs[0].kept && !fs[1].kept; })()`));
  await page.goto(base + '/studio/fact-browser');
  check('independent legacy choice survives reload', await page.waitFor(`!!document.querySelector('button[aria-label="Add to stub: Fact 1"]')`,10000));
  await page.eval(`document.querySelector('button[aria-label="Add to stub: Fact 1"]').focus()`);
  await page.key('Enter');
  check('keyboard activation preserves the repaired row identity and focus', await page.waitFor(`document.activeElement?.getAttribute('aria-label') === 'Remove from stub: Fact 1' && JSON.parse(localStorage.getItem('ticketstub.wall.v1'))[0].event.facts.every(f=>f.kept)`));
  for (const edition of ['classic','letterpress','risograph','minimal','researched']) for (const count of [0,1,5,6,10]) {
    await seed(count, edition);
    if (!count) check(`${edition}/0: no selected-fact overflow`, await page.eval(`!document.body.textContent.includes('These facts do not fit completely:')`));
    if (count) check(`${edition}/${count}: local fit result available`, await page.waitFor(`document.body.textContent.includes('Selected extra facts fit') || document.body.textContent.includes('These facts do not fit completely')`,10000));
  }
  const mixed = newStub({ type: 'generic', title: 'Ordered facts', venue: 'Hall', dateISO: '2026-10-10', facts: ['A','B','C'].map((id,i)=>({id,label:id,value:id,source:'fixture',confidence:i===1?.5:.9,provenance:'simulated',kept:true})) }, 'fact-browser');
  mixed.versions[0].edition = 'minimal';
  await page.eval(`localStorage.setItem('ticketstub.wall.v1', ${JSON.stringify(JSON.stringify([mixed]))})`);
  await page.goto(base + '/studio/fact-browser');
  check('mixed-confidence identities stay A/B/C on both rendered faces', await page.waitFor(`(() => { const figures=[...document.querySelectorAll('figure[data-edition="minimal"]')].sort((a,b)=>b.getBoundingClientRect().width-a.getBoundingClientRect().width); const ids=[...figures[0]?.querySelectorAll('[data-fact-id]')||[]].map(e=>e.dataset.factId); const fs=JSON.parse(localStorage.getItem('ticketstub.wall.v1'))[0].event.facts; return ids.join(',')===[...fs,...fs].map(f=>f.clientEntityKey).join(',') && fs.map(f=>f.id).join(',')==='A,B,C'; })()`,10000));
  const duplicate = newStub({ type:'generic',title:'Duplicate source facts',venue:'Hall',dateISO:'2026-10-10',facts:[{id:'note',label:'Alpha',value:'original A',source:'offline fixture',confidence:.9,provenance:'simulated',kept:true},{id:'note',label:'Beta',value:'original B',source:'offline fixture',confidence:.5,provenance:'simulated',kept:true}] },'fact-browser');
  duplicate.versions[0].edition='minimal';
  await page.eval(`localStorage.setItem('ticketstub.wall.v1', ${JSON.stringify(JSON.stringify([duplicate]))})`);
  await page.goto(base + '/studio/fact-browser');
  await page.waitFor(`!!document.querySelector('button[aria-label^="Unsure: Beta"]')`,10000);
  await click('Unsure: Beta');
  await click("None of these", '[role="dialog"] button');
  assert.ok(await page.waitFor(`document.activeElement?.matches('[role="dialog"] form input')`, 5000), 'focused correction input');
  await page.type('Corrected Beta');
  await click('Use this', '[role="dialog"] button');
  check('native correction of duplicate source second row preserves both source IDs and targets its persisted entity',await page.waitFor(`(() => { const s=JSON.parse(localStorage.getItem('ticketstub.wall.v1'))[0]; return s.event.facts[0].id==='note' && s.event.facts[1].id==='note' && s.event.facts[0].value==='original A' && s.event.facts[1].value==='Corrected Beta' && s.corrections[0].factId==='note' && s.corrections[0].clientEntityKey===s.event.facts[1].clientEntityKey; })()`));
  await page.goto(base + '/studio/fact-browser');
  check('duplicate source correction renders with separate persisted identities on both faces after reopen',await page.waitFor(`(() => { const fs=JSON.parse(localStorage.getItem('ticketstub.wall.v1'))[0].event.facts; const fig=[...document.querySelectorAll('figure[data-edition="minimal"]')].sort((a,b)=>b.getBoundingClientRect().width-a.getBoundingClientRect().width)[0]; return fig && [...fig.querySelectorAll('[data-fact-id]')].map(e=>e.dataset.factId).join(',')===[...fs,...fs].map(f=>f.clientEntityKey).join(',') && fig.textContent.toLowerCase().includes('corrected beta'); })()`,10000));
  await click('Undo your change to Corrected Beta');
  check('native second-row undo preserves source identity and append-only targeting',await page.waitFor(`(() => { const s=JSON.parse(localStorage.getItem('ticketstub.wall.v1'))[0]; return s.event.facts[0].value==='original A' && s.event.facts[1].value==='original B' && s.corrections.length===2 && s.corrections[1].clientEntityKey===s.event.facts[1].clientEntityKey; })()`));
  await seed(10, 'minimal', true);
  check('long selected facts produce explicit blocked identities', await page.waitFor(`document.body.textContent.includes('These facts do not fit completely:')`, 10000));
  await click('Download PNG');
  check('clipped selected facts block PNG export with recovery guidance', await page.waitFor(`document.body.textContent.includes('Some selected facts do not fit completely.')`,10000));
  if (evidenceDir) await page.screenshot(join(evidenceDir, 'overflow-refused.png'));
  // Recover on the same saved draft: the sixth fact alone is too long for either face.
  // Each download receipt is armed on a fresh document, while localStorage retains the draft.
  const downloadDir = mkdtempSync(join(tmpdir(), 'facts-download-'));
  const receipts = new DownloadReceipts(browser, downloadDir, { timeoutMs: 30000 });
  try {
    await receipts.start();
    await receipts.install(page);
    const oversized = `Oversized detail ${'long text '.repeat(100)}`;
    const recoveryFacts = Array.from({ length: 6 }, (_, i) => ({ id: `recovery-${i}`, label: i === 5 ? oversized : `Short detail ${i}`, value: `Value ${i}`, source: 'offline fixture', confidence: .9, provenance: 'simulated', kept: true }));
    const warning = `These facts do not fit completely:`;
    const failure = 'Some selected facts do not fit completely. Open Facts to see which ones, then remove some facts or choose another style before approving or downloading.';
    const selected = (last) => `(() => { const s=JSON.parse(localStorage.getItem('ticketstub.wall.v1'))?.find(s=>s.id==='fact-browser'); return !!s && s.event.facts.length===6 && s.event.facts.every((f,i)=>f.id==='recovery-'+i && f.kept===(i===5 ? ${last} : true)); })()`;
    const blockedProof = `([...document.querySelectorAll('[role="status"] p')].some(p=>p.textContent.includes(${JSON.stringify(warning)}) && p.textContent.includes(${JSON.stringify(oversized)})))`;
    const fitProof = `(document.body.textContent.includes('Selected extra facts fit on at least one face of the local proof.') && !document.body.textContent.includes(${JSON.stringify(warning)}))`;
    const refuse = async (label) => {
      const action = await receipts.arm(page, 'front', label);
      await click('Download PNG');
      check(`${label}: overflow refuses download`, await receipts.waitForFailure(page, action, failure, 10000));
      check(`${label}: no file produced`, await receipts.noDownload(page, action, 'failed', { failureMessage: failure }));
    };
    for (const width of [320, 1280]) {
      await page.resize(width, 900);
      await seed(0, 'minimal', false, false, { facts: recoveryFacts });
      if (width < 700) await click('Facts');
      check(`${width}/recovery: warning identifies oversized selection`, await page.waitFor(`${selected(true)} && ${blockedProof}`, 10000));
      if (width < 700) await click('Close Facts');
      await refuse(`${width}/initial`);
      // Reload before the next download action, preserving the very same saved project.
      await page.goto(base + '/studio/fact-browser');
      if (width < 700) await click('Facts');
      check(`${width}/recovery: reopened blocked proof`, await page.waitFor(`${selected(true)} && ${blockedProof}`, 10000));
      await click('Remove from stub: Oversized detail');
      check(`${width}/recovery: five original selections remain and updated proof fits`, await page.waitFor(`${selected(false)} && ${fitProof}`, 10000));
      check(`${width}/recovery: review controls reflect all six choices`, await page.waitFor(`(() => { const buttons=[...document.querySelectorAll('button')].filter(b=>b.checkVisibility() && !b.closest('[inert]')); return ${JSON.stringify(recoveryFacts.slice(0, 5).map(f => `Remove from stub: ${f.label}`))}.every(name=>buttons.some(b=>b.getAttribute('aria-label')===name)) && buttons.some(b=>b.getAttribute('aria-label')===${JSON.stringify(`Add to stub: ${oversized}`)}); })()`, 10000));
      if (width < 700) await click('Close Facts');
      const action = await receipts.arm(page, 'front', `${width}/recovered`);
      await click('Download PNG');
      const file = await receipts.download(action);
      check(`${width}/recovery: matching native PNG download completes`, file.buf.length > 24 && file.buf.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')));
      await page.goto(base + '/studio/fact-browser');
      if (width < 700) await click('Facts');
      check(`${width}/recovery: saved five-selection proof survives reopen`, await page.waitFor(`${selected(false)} && ${fitProof}`, 10000));
      await click('Add to stub: Oversized detail');
      check(`${width}/recovery: restoring same fact brings back its warning`, await page.waitFor(`${selected(true)} && ${blockedProof}`, 10000));
      if (width < 700) await click('Close Facts');
      await refuse(`${width}/restored`);
    }
    check('recovery download receipts have no unmatched or incomplete actions', receipts.snapshot().violations.length === 0);
  } finally {
    receipts.stop();
    rmSync(downloadDir, { recursive: true, force: true });
  }
  // Occupied back (programme) + overflowing front facts surfaces back-occupied exclusion and blocks export.
  await seed(10, 'minimal', true, false, { type: 'generic', setlist: undefined, programme: ['Opening keynote', 'Panel'] });
  check('programme-occupied back surfaces explicit exclusion reason for overflowing facts', await page.waitFor(`document.body.textContent.includes('These facts do not fit completely:') && document.body.textContent.includes('back occupied by programme')`, 10000));
  await click('Download PNG');
  check('programme-occupied overflow blocks PNG export', await page.waitFor(`document.body.textContent.includes('Some selected facts do not fit completely.')`, 10000));
  // >9 portrait back facts (unoccupied back) surfaces explicit capacity exclusion.
  await seed(11, 'minimal', true, false, { type: 'generic', setlist: undefined, programme: undefined });
  check('>9 portrait back facts surface explicit capacity exclusion', await page.waitFor(`document.body.textContent.includes('These facts do not fit completely:') && document.body.textContent.includes('9-row back capacity')`, 10000));
  // Open-Meteo credit on last row (9th fact on portrait) excludes weather from back cleanly and warns explicitly.
  const omFacts = [
    ...Array.from({ length: 8 }, (_, i) => ({ id: `f${i}`, label: `Long fact ${i} ${'detail '.repeat(35)}`, value: `Value ${i}`, source: 'offline fixture', confidence: .9, provenance: 'simulated', kept: true })),
    { id: 'weather', label: `12°C rain ${'forecast '.repeat(120)}`, value: '12°C', source: 'Open-Meteo', confidence: .95, provenance: 'live', kept: true },
  ];
  await seed(0, 'minimal', false, false, { type: 'generic', setlist: undefined, programme: undefined, facts: omFacts });
  check('last-row Open-Meteo credit exclusion is surfaced explicitly and blocks export', await page.waitFor(`document.body.textContent.includes('These facts do not fit completely:') && document.body.textContent.includes('Open-Meteo credit takes the last back row')`, 10000));
  await click('Download PNG');
  check('Open-Meteo last-row excluded fact blocks PNG export', await page.waitFor(`document.body.textContent.includes('Some selected facts do not fit completely.')`, 10000));
  // Real production React account UI, with explicit synthetic auth/sync transport and a failed browser cache.
  const accountPage = await browser.newPage({ width: 1280, height: 900 });
  await accountPage.send('Page.addScriptToEvaluateOnNewDocument', { source: `
    localStorage.removeItem('ticketstub.wall.v1');
    window.__syncFault = true;
    const originalSet = Storage.prototype.setItem;
    Storage.prototype.setItem = function(k,v) {
      if(k==='ticketstub.wall.v1' && window.__syncFault) throw new DOMException('synthetic storage fault','QuotaExceededError');
      return originalSet.call(this,k,v);
    };
    const originalFetch = window.fetch.bind(window);
    window.fetch = async (input,init) => {
      const path = new URL(typeof input==='string'?input:input.url,location.href).pathname;
      if(path==='/api/auth/me') return Response.json({account:{id:'synthetic-account',email:'fixture@example.test'}});
      if(path==='/api/wall/sync') return Response.json({stubs:[],deleted:[],now:Date.now()});
      return originalFetch(input,init);
    };
  ` });
  await accountPage.goto(base + '/make');
  const warning = `document.body.textContent.includes("The server acknowledged your wall, but this browser could not safely update its saved data")`;
  check('normal signed-in mount surfaces failed local persistence without sign-in return parameters', await accountPage.waitFor(warning,10000) && await accountPage.eval(`location.search===''`));
  await accountPage.eval(`new Promise(r=>setTimeout(r,5100))`);
  check('local persistence warning stays until recovery', await accountPage.eval(warning));
  await accountPage.eval(`window.__syncFault=false; [...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Retry saving on this device').focus()`);
  await accountPage.key('Enter');
  check('visible retry recovers and clears the warning', await accountPage.waitFor(`!(${warning})`,10000));
  for (const event of ['focus','ticketstub:wall-changed']) {
    await accountPage.eval(`window.__syncFault=true; window.dispatchEvent(new Event(${JSON.stringify(event)}))`);
    check(`signed-in ${event} surfaces failed scheduled persistence`, await accountPage.waitFor(warning,10000));
    await accountPage.eval(`window.__syncFault=false; window.dispatchEvent(new Event('focus'))`);
    check(`signed-in ${event} recovery clears the warning`, await accountPage.waitFor(`!(${warning})`,10000));
  }
  await accountPage.resize(320, 900);
  await accountPage.eval(`window.__syncFault=true; window.dispatchEvent(new Event('focus'))`);
  check('phone background persistence warning remains visible', await accountPage.waitFor(warning,10000));
  check('phone warning and recovery control fit within the viewport', await accountPage.eval(`(() => { const button=[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Retry saving on this device'); const r=button.getBoundingClientRect(); return document.documentElement.scrollWidth<=innerWidth+1 && r.left>=0 && r.right<=innerWidth+1; })()`));
  await accountPage.close();
  await page.close();
} finally { await browser.close(); }
console.log(`${passed} passed, 0 failed`);
