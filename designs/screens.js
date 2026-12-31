// Local design states. Hashes are stable links for reviews, not application routes.
const screenRoot = document.querySelector('#screen')
const paths = {
  back: 'M10 5 3 12l7 7M3 12h18', add: 'M12 4v16M4 12h16',
  down: 'M6 9l6 6 6-6', up: 'M6 15l6-6 6 6', right: 'M9 6l6 6-6 6', left:'M15 6l-6 6 6 6',
  run: 'M6 4v16l13-8z', browser:'M3 4h18v16H3zM3 9h18M6 6.5h1',
  camera:'M3 7h5l1-3h6l1 3h5v13H3zM16 13a4 4 0 1 1-8 0 4 4 0 1 1 8 0'
}
const icon = name => `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[name]}"/></svg>`
const brand = '<img class="brand" src="brand/atomy-logo.svg" alt="Atomy">'
// Only link controls with a matching example. Static controls illustrate placement.
const sample = (label,style='') => `<span class="sample ${style}" title="Layout example only">${label}</span>`
const button = (label, to, style = '', aria = '') => !to ? sample(label,'button '+style) : `<a href="#${to}" class="button ${style}" ${aria ? `aria-label="${aria}"` : ''}>${label}</a>`
const field = (label,value='') => `<label>${label}<input value="${value}"></label>`
const select = (label,...values) => `<label>${label}<select>${values.map(v=>`<option>${v}</option>`).join('')}</select></label>`
const link = (label,to) => !to ? sample(label,'link') : `<a href="#${to}">${label}</a>`
const back = (label,to) => link(icon('back')+' '+label,to)
const header = `<header>${brand}<div class="grow"></div>${button('<img src="brand/settings.svg" alt="" width="19" height="19"> Settings','settings','ghost')}</header>`
const launch = to => button(icon('browser')+' Open browser',to,'primary')
const environmentBar = (name,url) => `<div class="split environment-bar"><div class="flex"><span class="small">Environment</span>
  ${button((name||'Choose…')+' '+icon('down'),name?'environmentMenu':'environmentFirst','secondary')}
  <span class="small">${url||'Add an environment to open the browser or run cases.'}</span></div>${launch(name?'idle':'environmentFirst')}</div>`
const save = (label,to) => button(label,to,'primary')
const badge = (text,style='') => `<span class="badge ${style}">${text}</span>`
const dialog = body => `<div class="shade"><section class="sheet pad stack dialog">${body}</section></div>`
const views = {
  empty:'First launch', projects:'Projects', new:'New project', start:'Empty project',
  cases:'Cases', expanded:'Expanded case', selected:'Cross-group selection', suite:'Name a suite',
  missing:'Cases needing values', missingExpanded:'Missing value details', missingEditor:'Values in the editor', repair:'Connect values in Atomy',
  suites:'Suites', blocks:'Blocks', edit:'Case editor', wording:'Resolve stale wording',
  lastPassed:'Passed last run', lastStale:'Last run on an earlier version', menu:'Project menu', environmentMenu:'Switch environment', environments:'Manage environments', environmentFirst:'First environment', environmentSite:'Add another site', environmentRemove:'Remove an environment', bundle:'Export project bundle', conflict:'Choose Login steps',
  caseConflict:'Choose an expectation', confirmImport:'Review import', staleImport:'Stale review',
  result:'Failed run', settings:'Browser settings', vault:'Saved values', locked:'Locked vault',
  idle:'Before recording', live:'Recording', timeline:'Timeline', paused:'Paused', failed:'Failed insertion',
  value:'Save and fill', bind:'Values before setup replay', check:'Heading check', step:'Review a step',
  block:'Stage Login', data:'Resolve a typed value', next:'Capture resumed', options:'Option check',
  second:'Second step', unfinished:'Unfinished step', stop:'Stop and name case', retry:'Resolve a duplicate ID',
  saved:'Saved in browser', ready:'Run immediately', standalone:'Standalone block', exchange:'Review team changes',
  passed:'First run', shared:'Shared block child', impact:'Publish a shared edit',
  inspect:'Inspect saved check', account:'Account settings', checked:'Options check added',
  captured:'Options check with screenshot', visible:'Suggested visibility check', recording:'Recording on login', dashboard:'Signed in', verified:'Heading check added'
}
function guide() {
  return header+`<div class="container"><h1>Screen designs</h1>
    <p class="space">Choose a state or follow the linked controls. Press <b>Esc</b> for this index. Only linked controls advance the example. Other controls illustrate placement. Use synthetic data only.</p>
    <section class="guide cols">${Object.entries(views).map(([id,title])=>`<a class="sheet" href="#${id}">${title}<span class="grow"></span>${icon('right')}</a>`).join('')}</section></div>`
}
function projects(id) {
  const create = button(icon('add')+' New project','new','primary')
  if(id==='empty') return header+`<div class="center"><h1 style="position:absolute;top:90px;left:max(4%,(100% - 790px)/2)">Projects</h1>${create}</div>`
  if(id==='new') return projects('empty')+dialog(`<h2>New project</h2>${field('Project name','Customer Portal')}<div class="split">${button('Cancel','empty','ghost')}${save('Create project','start')}</div>`)
  return header+`<div class="container narrow">
    <div class="split space"><h1>Projects</h1>${create}</div>
    <section class="sheet">${['Customer Portal','Retail Checkout','Partner Console'].map((name,i)=>`
      <div class="row"><span class="avatar">${['CP','RC','PC'][i]}</span><div class="grow"><h3>${name}</h3>
      <small>${['4 cases · 2 blocks · 1 suite','18 cases · 3 blocks','6 cases · 1 block'][i]}</small></div>
      <span class="small">Opened ${['today','yesterday','5 days ago'][i]}</span>${button('Open '+icon('right'),i?null:'cases','ghost')}</div>`).join('')}</section></div>`
}
const cases = ['Check account types','View profile','Find a customer','Register a customer']
const ids = ['ACC-001','ACC-002','CUS-001','CUS-002']
let checked = new Set()
let expandedIndex = 0
let headingCheck='The heading reads “Dashboard”.'
let stagedLogin = true
let stagedOptions = false
let caseId = 'ACC-001'
let savedSuite = [0,2]
let filterText = ''
let firstCaseExample = false
const currentSelection = () => cases.map((name,i)=>i).filter(i=>checked.has(i))
const members = indices => indices.map(i=>`<div class="flex"><span class="id">${ids[i]}</span>${cases[i]}</div>`).join('')

function valueSummary(to) {
  return `<div class="split notice warn">
    <div><strong>Login needs Email and Password</strong><p>https://portal.example.test · Used by ACC-001 and ACC-002</p></div>
    ${button('Connect values',to,'compact')}</div>`
}
function bindingFields() {
  return `<div class="stack">
    <div><strong>Login · https://portal.example.test</strong><small>Used by ACC-001 and ACC-002</small></div>
    ${['Email','Password'].map((name,i)=>`<div class="stack">
      <label>${name}<select data-binding><option>Use Admin ${name.toLowerCase()}</option><option ${i?'selected':''}>Create saved value</option></select></label>
      <div class="stack" ${i?'':'hidden'}>${field('Local name','Admin '+name.toLowerCase())}<label>New ${name.toLowerCase()}<input type="${i?'password':'email'}" autocomplete="off"></label></div>
    </div>`).join('<hr>')}
  </div>`
}
const failure='Step 2 · Account type includes the unexpected option “Guest”.'
function lastRun(i,latest) {
  if(latest||i===3) return '<small>No runs yet.</small>'
  const login = [
    ['Open the login page.'], ['Enter a saved value in “Email”.'], ['Enter a saved value in “Password”.'],
    ['Select Sign in.'], ['Check the heading.','Dashboard','Dashboard']
  ]
  const rows = [
    [...login, ['Open account settings.'], ['Check available account types.','Administrator, Standard user','Administrator, Standard user, Guest']],
    [...login, ['Open the profile.'], ['Check the heading.','Profile','Profile']],
    [['Open customer search.'],['Search for Acme.'],['Check the first result.','Acme','Acme']]
  ][i]
  return `<section class="sheet last-run" aria-label="Last run for ${ids[i]}">
    <div class="run-heading"><div class="flex"><h3>Last run</h3>${i?badge('Passed','good'):badge('Failed','bad')}
      <small>v${[3,1,2][i]} · 28 Dec 2026, 10:42 AM</small></div>
      ${i?'':`<p class="error-line">${failure}</p>`}</div>
    <table><thead><tr>${['Step','Result','Expected','Observed','Evidence'].map(x=>`<th>${x}</th>`).join('')}</tr></thead>
    <tbody>${rows.map(([action,expected='',observed=''],n)=>{
      const failed=expected!==observed
      const title=failed?'Account settings':observed
      return `<tr class="${failed?'failed-row':''}"><td>${action}</td><td>${failed?badge('Failed','bad'):badge('Passed','good')}</td>
        <td>${expected}</td><td>${observed}</td><td>${expected?`<button class="thumbnail" data-picture="${title}" aria-label="View screenshot of ${title}"><b>Customer Portal</b><strong>${title}</strong></button>`:''}</td></tr>`
    }).join('')}</tbody></table>
  </section>`
}
function showEvidence(title) {
  const shot=document.createElement('dialog')
  shot.className='sheet pad evidence'
  shot.innerHTML=`<div class="split"><h2>${title}</h2><form method="dialog"><button>Close</button></form></div>
    <section class="example-picture"><b>Customer Portal</b><h1>${title==='Acme'?'Search results':title}</h1>
    ${title==='Account settings'?'<strong>Account type</strong><p>Administrator</p><p>Standard user</p><p>Guest</p>':title==='Acme'?'<p>Acme</p>':title==='Dashboard'?'<p>Signed in as an administrator</p>':''}</section>`
  screenRoot.append(shot)
  shot.addEventListener('close',()=>shot.remove(),{once:true})
  shot.showModal()
}

const picks=['Incoming','Current']
function exchange(id) {
  const review = (index,title,context,lines,alternatives) => {
    const next=index?'confirmImport':'caseConflict'
    return `<div class="split"><h2>${title}</h2>${badge('Decision '+(index+1)+' of 2')}</div>
      <p>${context}</p>
      <div class="cols">${['Current','Incoming'].map((side,i)=>`<a class="choice sheet stack pad" data-pick-side="${index}" href="#${next}">
        <h3>${side}</h3>
        ${lines.map((text,j)=>`<div class="choice-line ${text?'':'warn'}"><small>${j+1}</small><span>${text||alternatives[i]}</span></div>`).join('')}
        <strong>${i?'Use incoming':'Keep current'} →</strong></a>`).join('')}</div>
      <div class="split">${link('← Back',index?'conflict':'exchange')}${button('Cancel','cases','ghost')}</div>`
  }
  const screens={
    bundle:`<h2>Customer Portal.atomy</h2><p>4 saved cases · 2 blocks</p>
      <p>Includes Login, Fill customer details and the test data these cases use.</p>
      <div><strong>2 environments</strong><p class="small">LOCAL · https://local.portal.example.test<br>SIT · https://sit.portal.example.test · https://login.example.test</p></div>
      <details><summary>Review sites and test data</summary><p>https://portal.example.test · Acme</p></details>
      <small>Saved values, personal suites, settings, archived environments, run results and unfinished work stay here.</small>
      <div class="split">${button('Cancel','cases','ghost')}${save('Download bundle',null)}</div>`,
    exchange:`<h2>Customer Portal.atomy</h2><p>500 cases follow Login. Two have compatible edits that Atomy can combine. One has a conflicting change.</p>
      <div class="split"><strong>Unchanged cases</strong>497</div><hr>
      <div class="split"><strong>Automatic combinations</strong>2</div><hr>
      <div class="split"><strong>Decisions needed</strong>${badge('1 block · 1 case','warn')}</div>
      <div><strong>Environments</strong><p class="small">SIT will be added at https://sit.portal.example.test. Atomy asks you to check it before first use.<br>LOCAL stays at https://local.portal.example.test. The bundle has https://dev.portal.example.test.</p></div>
      <p class="small">Your groups, order, suites, settings and selected environment stay as they are.</p>
      <div class="split">${button('Cancel','cases','ghost')}${save('Review changes','conflict')}</div>`,
    conflict:review(0,'Login · Block','500 cases follow Login. Your choice applies to all of them. Three pinned cases stay on their saved version.',
      ['Enter email','Enter password','','Verify Dashboard'],['Click Sign in','Click Continue']),
    caseConflict:review(1,'Check account types · Case','ACC-001 · Both versions keep the independent badge check. Choose the expected account types.',
      ['Sign in using Login','Check the administrator badge','Open account settings',''],['Expect Administrator and Standard user','Expect Administrator and Member']),
    confirmImport:`<h2>Review import</h2><p>Two cases will combine automatically. You reviewed one block and one case.</p>
      <div class="split"><strong>Login</strong>${picks[0]} · ${picks[0]==='Current'?'Sign in':'Continue'}</div>
      <small>${picks[0]==='Current'?'500 cases keep the current Login steps.':'500 cases will use the incoming Login steps.'} Three pins are unchanged.</small><hr>
      <div class="split"><strong>Check account types</strong>${picks[1]}</div>
      <small>Administrator and ${picks[1]==='Current'?'Standard user':'Member'}</small>
      <div class="split">${link('← Back','caseConflict')}<div class="flex">${button('Cancel','cases','ghost')}${save('Confirm import',null)}</div></div>`,
    staleImport:`<h2>The project changed during review</h2><p>Login has a newer version. Nothing was imported. Review the updated comparison before confirming.</p>
      <div class="split">${button('Cancel','cases','ghost')}${save('Refresh review','exchange')}</div>`
  }
  return header+`<div class="container narrow exchange">${back('Back to cases','cases')}<h1 class="space">${id==='bundle'?'Export project bundle':'Import project bundle'}</h1>
    <section class="sheet stack pad">${screens[id]}</section></div>`
}

function row(i,id) {
  const missing=id.startsWith('missing') && i<2
  const stale=id==='lastStale' && i===0
  const open=id==='lastPassed'?i===1:stale||['expanded','readyExpanded','missingExpanded'].includes(id) && i===expandedIndex
  const latest=id==='ready'||id==='readyExpanded'
  const toggle=missing?(open?'missing':'missingExpanded'):latest?(open?'ready':'readyExpanded'):(open?'cases':'expanded')
  const status=missing?`${link('Needs 2 values',toggle)} · v${i?1:3}`:`Ready · v${latest?1:stale?4:[3,1,2,1][i]}`
  return `<div class="row ${checked.has(i)||open?'selected':''}">
    <input type="checkbox" data-index="${i}" aria-label="Select ${cases[i]}" ${checked.has(i)?'checked':''}>
    <span class="id">${latest?caseId:ids[i]}</span><strong class="grow">${cases[i]}</strong>
    <span class="status ${id.startsWith('missing')?'value-status':''}">${status}</span>
    <span class="result" title="${!i&&!latest?failure:'Last run'}">${latest?badge("Not run"):[stale?badge('Failed · v3 ⓘ'):badge('Failed ⓘ','bad'),badge('Passed','good'),badge('Passed','good'),badge('Not run')][i]}</span>
    ${button(icon('run')+' Run',missing?null:latest?'passed':i===0?'result':null,'compact')}${button(icon(open?'up':'down'),toggle,'compact ghost',(open?'Collapse ':'Expand ')+cases[i])}</div>
    ${open?`<div class="expanded stack">${missing?valueSummary('repairRow'):''}<div class="flex">${button('Edit',!i&&!latest?(missing?'missingEditor':'edit'):null,'primary compact')}${button('Rename',null,'ghost compact')}${button('Move to group',null,'ghost compact')}<span class="grow"></span>${link('Revisions',null)}${link('Run history',null)}</div>${lastRun(i,latest)}</div>`:''}`
}
function group(name,index,id) {
  return `<section class="sheet space"><div class="group split"><div class="flex">${icon('down')} ${name} <small>2 cases</small></div>${link('Run group',null)}</div>${row(index,id)}${row(index+1,id)}</section>`
}
function environmentDialog(id) {
  const form=`${field('Name','LOCAL')}${field('Base URL','https://local.portal.example.test')}`
  const dialogs={
    environmentMenu:`<h2>Environment</h2><div class="split"><strong>LOCAL</strong>${badge('Selected','good')}</div>
      <div class="split">${link('SIT','cases')}<small>https://sit.portal.example.test</small></div><hr>${link('Manage environments','environments')}`,
    environmentFirst:`<h2>Where does this project run?</h2>${form}<div class="split">${button('Cancel','start','ghost')}${save('Save and continue','idle')}</div>`,
    environmentSite:`<h2>Add site</h2>${field('Site','https://login.example.test')}<strong>Used in</strong>
      ${['All environments','LOCAL','SIT'].map(name=>`<label class="flex"><input type="checkbox" checked> ${name}</label>`).join('')}
      <div class="split">${button('Cancel','environments','ghost')}${save('Add site','environments')}</div>`,
    environmentRemove:`<h2>Remove SIT?</h2><p>SIT leaves the environment list. Its results stay readable and you can restore it later.</p>
      <label class="flex"><input type="checkbox"> Permanently delete</label>
      <div class="split">${button('Cancel','environments','ghost')}${save('Archive','environments')}</div>`
  }
  return dialogs[id]?dialog(dialogs[id]):''
}
function environments() {
  return header+`<div class="container narrow">${back('Back to cases','cases')}<h1 class="space">Environments</h1>
    <section class="sheet">${[['LOCAL','https://local.portal.example.test'],['SIT','https://sit.portal.example.test']].map(([name,url],i)=>`
      <div class="row"><div class="grow"><strong>${name}</strong><small>${url}</small></div>${i?'':badge('Selected','good')}${button('Edit','environmentFirst','ghost compact')}${button('Remove','environmentRemove','ghost compact')}</div>`).join('')}</section>
    <div class="flex space">${save('Add environment','environmentFirst')}</div>
    <h2 class="space">Other sites</h2><p class="small">Add a site only if your tests leave the base URL, for example to sign in.</p>
    <section class="sheet space"><div class="row"><div class="grow"><strong>https://login.example.test</strong><small>All environments</small></div>${button('Edit','environmentSite','ghost compact')}${button('Remove',null,'ghost compact')}</div></section>
    <div class="flex space">${button('Add site','environmentSite')}</div></div>`
}
function project(id) {
  const tab=['blocks','suites'].includes(id)?id:'cases'
  const counts=id==='start'||id==='environmentFirst'?[0,0,0]:id.startsWith('ready')?[1,Number(stagedLogin)+Number(stagedOptions),0]:[4,2,1]
  let body=`<div class="split"><input class="search" aria-label="Search cases" placeholder="Search cases…"><div class="flex">${button('New group',null,'ghost')}${button(icon('run')+' Run all',null)}</div></div>
    ${group('Accounts',0,id)}${group('Customers',2,id)}<div id="selection"></div>`
  if(id==='start'||id==='environmentFirst') body='<section class="sheet pad"><h3>No cases yet</h3><p class="small">Open the browser to record your first case.</p></section>'
  if(id.startsWith('ready')) body=`<section class="sheet"><div class="group split">Accounts ${link('Run group','passed')}</div>${row(0,id)}</section><div id="selection"></div>`
  if(id==='blocks'||id==='suites') body=`<section class="sheet">${(id==='blocks'?['Login','Fill customer details']:['Release smoke tests']).map((item,i)=>`
    <div class="row"><strong class="grow">${item}</strong><span class="small">${id==='blocks'?['1 step · Used by 3 cases','2 steps · Used by 1 case'][i]:savedSuite.length+(savedSuite.length===1?' case':' cases')}</span>
    ${button('Edit',id==='blocks'?null:'editSuite','compact')}${id==='suites'?button(icon('run')+' Run',null,'compact'):''}</div>`).join('')}</section>`
  const menu = id==='menu'?dialog(`<h2>Customer Portal</h2>${link('Saved values','vault')} ${link('Run history',null)} ${link('Import project bundle','exchange')} ${link('Export project bundle','bundle')}<span>Datasets</span><span style="color:#ab3234">Delete project</span>${button('Close','cases')}`):environmentDialog(id)
  return header+`<div class="container">${back('Back to projects','projects')}<div class="split" style="margin-top:12px">
    <h1>Customer Portal</h1>${button('Project '+icon('down'),'menu','ghost')}</div>
    ${id==='start'||id==='environmentFirst'?environmentBar():environmentBar('LOCAL','https://local.portal.example.test')}
    <nav class="tabs">${['Cases','Blocks','Suites'].map((t,i)=>`<a href="#${t.toLowerCase()}" class="${tab===t.toLowerCase()?'active':''}">${t} <span>${counts[i]}</span></a>`).join('')}</nav>${body}</div>${menu}`
}
function selection() {
  const host=document.querySelector('#selection')
  if(!host) return
  const filter=(document.querySelector('.search')?.value||'').toLowerCase()
  let hidden=0
  document.querySelectorAll('[data-index]').forEach(input=>{
    const i=Number(input.dataset.index)
    const row=input.closest('.row')
    row.classList.toggle('selected',input.checked)
    row.style.display=(cases[i]+' '+ids[i]).toLowerCase().includes(filter)?'':'none'
    if(row.nextElementSibling?.classList.contains('expanded')) row.nextElementSibling.style.display=row.style.display
    if(input.checked && row.style.display) hidden++
  })
  host.innerHTML=checked.size?`<div class="bar flex"><strong class="grow">${checked.size} selected${hidden?' · '+hidden+' hidden':''}</strong>
    ${button('Review selection','selection','ghost')}${button('Run selected','runSelection')}${save('Save as suite','suite')}<button class="ghost" id="clear">Clear</button></div>`:''
}
function editor(id) {
  const missing=id==='missingEditor'||id==='repair'
  const issue=id==='wording'
  const inspecting=id==='inspect'
  return header+`<div class="container">${back('Back to cases',missing?'missingExpanded':'expanded')}
    <div class="split space"><h1>Check account types</h1><div class="flex">${button('Undo',null,'ghost')}${button('Redo',null,'ghost')}${save('Save',issue?null:'cases')}</div></div>
    ${missing?`<div class="space">${valueSummary('repair')}</div>`:''}
    <div class="cols editor"><section class="sheet">
    <div class="group split">Steps ${button('Insert step '+icon('down'),'insert','compact')}</div>
    <div class="row">${icon('right')} 1 <strong class="grow">Login</strong>${badge('Block · 1 step')}</div>
    <div class="row ${issue||inspecting?'':'selected'}">${icon('down')} 2 <strong>Check available account types</strong></div>
    <div class="row"><span class="id">2.1</span>Open account settings</div>
    <div class="row ${issue||inspecting?'selected':''}"><span class="id">2.2</span>${link('Check available options','inspect')}</div>
    <div class="row">${button('Move up',null,'compact')}${button('Move down',null,'compact')}${button('Step actions '+icon('down'),'actions','compact ghost')}</div></section>
    <section class="sheet stack pad"><div class="split"><h2>Properties</h2>${badge(issue||inspecting?'Check 2.2':'Step 2')}</div>
    ${inspecting?`<strong>Account type · Dropdown</strong>${select('Comparison','Contains exactly')}
      <label class="check"><input type="checkbox" checked>Administrator</label>
      <label class="check"><input type="checkbox" checked>Standard user</label>
      <label class="check"><input type="checkbox">Require matching order</label>
      ${field('Instruction','Check the two available account types.')}`:
    issue?`${field('Instruction','Check the two available account types.')}<div class="notice warn stack"><strong>You edited the expected options.</strong><p>Suggested wording<br>Check that the only available option is Administrator.</p>
    ${save('Confirm wording',null)}<div class="split">${link('Keep wording',null)}${link('Reset wording',null)}</div></div>`:
    `${field('Instruction','Check available account types.')}<label>Expected result<textarea rows="2">The only options are Administrator and Standard user.</textarea></label>${field('Screenshot caption','Account type options')}`}</section></div></div>`
}
function secondary(id) {
  const bodies={
    passed:`<div class="split"><h2>Check account types</h2>${badge('Passed','good')}</div><small>${caseId} · v1 · 2 of 2 steps complete</small>
      <div class="row"><strong class="grow">1　Sign in with an administrator account</strong>${badge('Passed','good')}</div>
      <div class="row"><strong class="grow">2　Check available account types</strong>${badge('Passed','good')}</div>
      <div class="split">${link('View evidence',null)}${button('Back to cases','cases')}</div>`,
    shared:`<div class="split"><h2>Register a customer</h2>${badge('Follow latest')}</div><div class="cols">
      <div><div class="row">1　Open registration</div><div class="row">2　Fill customer details</div>
      <div class="row small">　2.1　Enter contact details</div><div class="row selected">　2.2　Enter billing address</div><div class="row">3　Submit registration</div><div class="row">4　Verify confirmation</div></div>
      <div class="stack pad"><strong>Enter billing address</strong><small>Part of Fill customer details · 14 cases</small>
      ${button('Edit shared block',null)}${button('Detach from block',null)}</div></div>`,
    impact:`<h2>Save changes to Login?</h2><p>34 cases follow the latest version and will use this change.</p><p>3 cases stay pinned to an earlier version.</p>
      ${link('View affected cases',null)}<hr><div class="split">${button('Cancel',null,'ghost')}${save('Save',null)}</div>`,
    settings:`<h2>Browser</h2><p class="small">Applies across projects. Recording and setup always open a visible window.</p>
      ${select('Browser','Chromium (bundled)','Google Chrome')}<small>Recording and both replay modes supported</small>
      <div class="cols">${field('Viewport width','1280')}${field('Viewport height','720')}</div>${select('Replay','Headed','Headless')}
      <div class="split">${button('Refresh browsers',null,'ghost')}${save('Save settings','projects')}</div>`,
    vault:`<h2>Customer Portal</h2>${['Admin email','Admin password'].map(name=>`<div class="split"><strong>${name}</strong><span class="small">portal.example.test</span>${button('Manage',name==='Admin password'?'locked':null)}</div>`).join('')}`,
    locked:`<h2>Saved values are locked</h2><p>Authenticate to manage Admin password for Customer Portal.</p><div class="split">${button('Cancel','vault')}${save('Authenticate',null)}</div>`,
    result:`<div class="split"><h2>Check account types</h2>${badge('Failed','bad')}</div><small>ACC-001 · v3 · Step 2 · Check available options</small><hr>
      <div class="cols"><div><strong>Expected</strong><p>Administrator, Standard user</p></div><div><strong>Observed</strong><p>Administrator, Standard user, Guest</p></div></div>
      <p class="notice bad">Unexpected option “Guest”</p><div class="split">${button('Export this run',null,'ghost')}${save('Edit failing step','inspect')}</div>`,

  }
  return header+`<div class="container narrow">${back(id==='settings'?'Projects':'Customer Portal',id==='settings'?'projects':'cases')}<h1 class="space">${views[id]}</h1><section class="sheet stack pad">${bodies[id]}</section></div>`
}
function portal(id) {
  const login = ['idle','recording','value','password','bind'].includes(id)
  const settings = ['oneStep','account','options','checked','captured','second','finishSecond','unfinished','stop','retry','saved','complete'].includes(id)
  return `<div class="portal"><header>Customer Portal</header><article>
    ${id==='standalone'?`<h1>Customer details</h1><p>Contact details and billing address</p>`:
    id==='data'?`<h1>Customer search</h1>${field('City','Toronto')}`:
    login?`<div class="stack" style="max-width:380px"><h1>Sign in</h1><label>Email<input data-pick="value" autocomplete="off"></label><label>Password<input type="password" data-pick="password" autocomplete="off"></label>${button('Sign in',id==='recording'?'dashboard':null,'login')}</div>`:
    settings?`<div class="stack" style="max-width:390px"><h1>Account settings</h1>${select('Account type','Administrator','Standard user')}</div>`:
    `<h1 data-pick="check" class="${id==='check'||id==='visible'?'picked':''}">Dashboard</h1><p>Signed in as an administrator</p>
      <div class="space flex">${button('Account settings',id==='next'?'account':null)}${button('Sign out',null,'ghost')}</div>`}</article></div>`
}
function recorder(id) {
  const strip = (contents,to) => `<div class="strip">${contents}<div class="edge">${button(icon('left'),to,'ghost compact','Expand recorder')}</div></div>`
  const mode='<span class="mode">Case</span>'
  const captureTo={verified:'live',checked:'captured'}
  const reviewTo={live:'step',captured:'second'}
  const stopTo={captured:'unfinished',complete:'stop'}
  const stripStates=['recording','dashboard','verified','live','next','account','checked','captured','paused','complete']
  if(id==='idle'||id==='saved') return portal(id)+strip(button('Case '+icon('down'),null,'ghost')+save('Record',id==='idle'?'recording':null),null)+
    (id==='saved'?`<div class="sheet pad stack" style="position:fixed;right:24px;top:88px"><strong>Check account types · v1 saved</strong>${stagedLogin?'<small>Login · v1 saved to Blocks</small>':''}${stagedOptions?'<small>Account options · v1 saved to Blocks</small>':''}${button('View in Cases','ready')}</div>`:'')
  if(stripStates.includes(id)) {
    const saveStep=['next','complete'].includes(id)?'<button disabled>Save Step</button>':save('Save Step',reviewTo[id])
    const actions=mode+button('Stop',stopTo[id],'ghost')+button(icon('camera')+' Take Screenshot',captureTo[id],'ghost')+saveStep
    const feedback=['live','captured'].includes(id)?`<div class="capture sheet">
      <div class="thumbnail" aria-hidden="true"><b>Customer Portal</b><strong>${id==='live'?'Dashboard':'Account settings'}</strong></div>
      <div><strong>Check with screenshot added</strong><small>${id==='live'?'Dashboard after sign-in':'Account type options'}</small></div>
      ${button('Dismiss',null,'compact ghost')}</div>`:''
    return portal(id)+feedback+strip(id==='paused'?mode+save('Resume','live')+button('Stop',null,'ghost'):actions,id==='live'?'timeline':null)
  }
  const step = id==='step'||id==='block'
  const stop = id==='stop'||id==='retry'||id==='oneStep'
  const block = id==='block'
  const instructions=['Open the login page.','Fill the Email field.','Fill the Password field.','Sign in to the portal.']
  const lines=items=>`<div class="lines">${items.map((s,i)=>`<label class="line">${i+1}<input aria-label="Action ${i+1} instruction" value="${s}"></label>`).join('')}</div>`
  const review = (n,instruction,expected,evidence)=>`<div class="summary stack"><div class="split"><details><summary>${n} · ${instruction}</summary><small>${n===1?instructions.join(' ')+' '+headingCheck+' With a screenshot.':'Open account settings. Check the available options. With a screenshot.'}</small></details>${link('Edit',null)}</div><div>Expected · ${expected}<small>Evidence · ${evidence}</small></div></div>`
  const forms={
    value:['Save a value',`<p>Customer Portal<small>https://portal.example.test · Email</small></p>${select('Use as','Username','Sensitive value')}${field('Local name','Admin email')}<label>Value<input type="password" autocomplete="off"></label>`,'Save and fill','recording','recording'],
    password:['Save a value',`<p>Customer Portal<small>https://portal.example.test · Password</small></p>${select('Use as','Password')}${field('Local name','Admin password')}<label>Value<input type="password" autocomplete="off"></label>`,'Save and fill','recording','recording'],
    bind:['Connect saved values',`<p class="small">Record before Step 2 · Capture is off. Confirm these values to replay Login once.</p>${bindingFields()}`,'Confirm and continue',null,'missingEditor','Cancel setup'],
    visible:['Add a check',`<div class="split"><strong>Dashboard</strong>${badge('1 match','good')}</div><p class="small">Heading · Dashboard</p><div class="cols">${select('Property','Visibility','Text')}${select('Comparison','Visible')}</div><label class="check"><input type="checkbox">Take a screenshot</label><hr><strong>Check that the heading is visible.</strong><small>Timeout · 5 seconds</small>`,'Add check','verified','dashboard'],
    check:['Add a check',`<div class="split"><strong>Dashboard</strong>${badge('1 match','good')}</div><p class="small">Heading · Dashboard</p><div class="cols">${select('Property','Text','Visibility')}${select('Comparison','Equals')}</div>${field('Expected text','Dashboard')}<label class="check"><input type="checkbox" checked>Take a screenshot</label><hr><strong>Check that the heading reads “Dashboard”.</strong><small>Timeout · 5 seconds</small>`,'Add check','live','dashboard'],
    options:['Check available options',`${badge('Dropdown · Account type')}${select('Comparison','Contains exactly')}<label class="check"><input type="checkbox" checked>Administrator</label><label class="check"><input type="checkbox" checked>Standard user</label><hr><label class="check"><input type="checkbox">Require matching order</label><label class="check"><input type="checkbox" checked>Take a screenshot</label>`,'Add check','captured','account'],
    data:['Review test data',`<p>Step 2 · Enter a city</p><p class="notice warn">Decide how to use this value before saving the step.</p>${field('City','Toronto')}<small>Test data travels with the case.</small>${button('Use saved value',null)}${button('Discard this edit',null)}`,'Save as test data',null,null],
    timeline:['Recording',`<div class="split">${button('Insert',null)}${button('Pick element',null)}${button('Pause','paused')}</div><hr>
      <h3>Step 1 · In progress</h3>${instructions.map((s,i)=>`<p>${i+1}　${s}</p>`).join('')}<p>5　${headingCheck}<small>With a screenshot · Remove</small></p><hr>${button('Cancel recording',null,'ghost danger')}`,'Save Step','step',null,'Stop'],
    failed:['Login stopped',`<p class="notice bad">Action 2 · Fill Email<br>Couldn’t find Email on /dashboard.</p><p>Capture is paused. Fix the page, then resume recording.</p><small>No actions added.</small>`,'Resume',null,null,'Cancel recording'],
    second:['Save Step 2',`<small>1 action · 1 check · 1 screenshot</small>${field('Instruction','Check available account types.')}<strong>Action instructions</strong>${lines(['Open account settings.'])}${field('Expected result','Only Administrator and Standard user are available.')}${field('Screenshot caption','Account type options')}<label class="check"><input id="reuseOptions" type="checkbox">Save as Block</label><div class="cols" id="optionsBlock" hidden>${field('Block name','Account options')}${select('Start','Start on current page','Open recorded page')}</div>`,'Save Step',id==='finishSecond'?'stop':'complete',id==='finishSecond'?'unfinished':'captured'],
    unfinished:['Finish this step?',`<p>Step 2 has one action and one check with a screenshot. Step 1 is already in the draft.</p>${button('Discard these operations','oneStep','danger')}`,'Save Step','finishSecond','captured','Continue recording'],
    standalone:['Save block',`${field('Block name','Fill customer details')}${select('Start','Start on current page','Open the recorded page')}<h3>2 steps</h3><p>1　Enter contact details</p><p>2　Enter billing address</p>`,'Save',null,null,'Discard']
  }
  if(id==='finishSecond') forms[id]=forms.second
  const blockCount=Number(stagedLogin)+Number(stagedOptions && id!=='oneStep')
  const blockSummary=blockCount?' and '+blockCount+' new block'+(blockCount===1?'':'s'):''
  if(step) forms[id]=['Save Step 1',`<details class="small"><summary>4 actions · 1 check · 1 screenshot</summary><p>${headingCheck}</p><p>Screenshot · Dashboard after sign-in</p></details>
    ${field('Instruction','Sign in with an administrator account.')}
    <div class="lines"><strong class="small">Action instructions</strong>${lines(instructions)}</div>
    ${field('Expected result',headingCheck)}${field('Screenshot caption','Dashboard after sign-in')}
    <label class="check"><input id="reuse" type="checkbox" ${block?'checked':''}>Save as Block</label>
    ${block?`<div class="cols">${field('Block name','Login')}${select('Start','Open recorded page','Start on current page')}</div>`:''}`,'Save Step','next']
  if(stop) forms[id]=['Review and save',`${field('Case name',id==='oneStep'?'Check sign-in':'Check account types')}
    <div class="cols">${field('Case ID',caseId)}${select('Group','New group','Ungrouped')}</div>
    ${id==='retry'?'<div class="notice bad">ACC-001 is in use. '+link('Use ACC-003','corrected')+'</div>':''}
    <div id="newGroup">${field('New group','Accounts')}</div>
    ${review(1,'Sign in with an administrator account.',headingCheck,'Dashboard after sign-in')}
    ${id==='oneStep'?'':review(2,'Check available account types','Administrator and Standard user only.','Account type options')}
    ${id==='retry'?'':'<strong class="notice good">Ready to save 1 case'+blockSummary+'</strong>'}`,'Save',id==='oneStep'?null:'saved',id==='oneStep'?null:'complete','Resume']
  const [title,content,action,to,cancel='live',cancelLabel='Cancel']=forms[id]
  return portal(id)+`<aside class="panel"><div class="split">${brand}${badge(id==='timeline'?'Recording':id==='failed'?'Paused':id==='standalone'?'Block':step||stop||['second','finishSecond'].includes(id)?'Case · Reviewing':'Case')}<button id="fold" aria-label="Collapse panel" class="ghost compact">${icon('right')}</button><button class="return primary">${icon('left')} ${title}</button></div>
    <article class="stack"><h2>${title}</h2>${content}</article>
    <footer class="flex">${button(cancelLabel,cancel,'ghost')}${stop?button('Discard',null,'ghost danger'):''}<span class="grow"></span>
    ${id==='retry'?'<button disabled>Save</button>':save(action,to)}</footer></aside>`
}
function render() {
  const id=location.hash.slice(1)
  // The first publication and the populated library are independent story examples.
  if(id.startsWith('ready') || ['cases','selected','expanded','projects','missing','missingExpanded'].includes(id)) {
    if(firstCaseExample!==id.startsWith('ready')) { checked.clear(); filterText='' }
    firstCaseExample=id.startsWith('ready')
  }
  if(id==='readyExpanded') expandedIndex=0
  if(id==='retry') caseId='ACC-001'
  if(!id) {
    checked.clear()
    expandedIndex=0
    headingCheck='The heading reads “Dashboard”.'
    stagedLogin=true
    stagedOptions=false
    caseId='ACC-001'
    savedSuite=[0,2]
    filterText=''
  }
  document.title='Atomy · '+(views[id]||'Screen designs')
  if(['empty','projects','new'].includes(id)) screenRoot.innerHTML=projects(id)
  else if(['repair','repairRow'].includes(id)) {
    const rowRepair=id==='repairRow'
    screenRoot.innerHTML=(rowRepair?project('missingExpanded'):editor(id))+dialog(`<h2>Connect saved values</h2>${bindingFields()}
      <div class="split">${button('Cancel',rowRepair?'missingExpanded':'missingEditor','ghost')}${save('Confirm for this site',null)}</div>`)
  }
  else if(['bundle','exchange','conflict','caseConflict','confirmImport','staleImport'].includes(id)) screenRoot.innerHTML=exchange(id)
  else if(id==='environments') screenRoot.innerHTML=environments()
  else if(['start','environmentMenu','environmentFirst','environmentSite','environmentRemove','cases','lastPassed','lastStale','expanded','selected','menu','suites','blocks','ready','readyExpanded','suite','selection','runSelection','editSuite','missing','missingExpanded'].includes(id)) {
    if(id==='selected'||(id==='suite'&&!checked.size)) checked=new Set([0,2])
    if(id==='start') { checked.clear(); filterText='' }
    screenRoot.innerHTML=project(id)
    if(document.querySelector('.search')) document.querySelector('.search').value=filterText
    selection()
    let content=''
    if(id==='suite') content=`<h2>Save as suite</h2>${field('Suite name','Release smoke tests')}<strong>${checked.size} selected</strong>
      ${members(currentSelection())}<hr><div class="split">${button('Cancel','cases','ghost')}${save('Save','suites')}</div>`
    if(id==='editSuite') content=`<h2>Edit suite</h2>${field('Suite name','Release smoke tests')}
      ${cases.map((name,i)=>`<label class="check"><input type="checkbox" data-member="${i}" ${savedSuite.includes(i)?'checked':''}>${name}</label>`).join('')}
      <div class="split">${button('Cancel','suites','ghost')}${save('Save','suites')}</div>`
    if(id==='selection'||id==='runSelection') content=`<h2>${id==='selection'?'Review selection':'Run selected'}</h2><strong>${checked.size} selected</strong>
      ${members(currentSelection())}<hr><div class="split">${button('Back','cases','ghost')}${id==='selection'?button('Run selected','runSelection'):save('Run',null)}</div>`
    if(content) screenRoot.insertAdjacentHTML('beforeend',dialog(content))
  }
  else if(['edit','inspect','wording','insert','actions','missingEditor'].includes(id)) {
    screenRoot.innerHTML=editor(id)
    if(id==='insert'||id==='actions') screenRoot.insertAdjacentHTML('beforeend',dialog(id==='insert'?
      `<h2>Insert step</h2><div class="cols">${button('Record before',null)}${button('Record after',null)}${button('Add before',null)}${button('Add after',null)}</div>${link('Cancel','edit')}`:
      `<h2>Step actions</h2>${['Record over','Extract block','Duplicate step','Move to section','Delete step','Cancel'].map(t=>button(t,t==='Cancel'?'edit':null,t==='Delete step'?'danger':'')).join('')}`))
  }
  else if(['result','settings','vault','locked','shared','impact','passed'].includes(id)) screenRoot.innerHTML=secondary(id)
  else if(['complete','password','finishSecond','oneStep'].includes(id)) screenRoot.innerHTML=recorder(id)
  else if(id==='corrected') { caseId='ACC-003'; screenRoot.innerHTML=recorder('stop') }
  else screenRoot.innerHTML=Object.hasOwn(views,id)?recorder(id):guide()
  window.scrollTo(0,0)
}
window.addEventListener('hashchange',render)
document.addEventListener('keydown',e=>{
  if(e.key==='Escape'&&!document.querySelector('dialog[open]')) location.hash=''
  if(e.key==='Enter'&&location.hash==='#new') location.hash='start'
})
document.addEventListener('change',e=>{
  if(e.target.matches('[data-binding]')) {
    e.target.closest('label').nextElementSibling.hidden=e.target.selectedIndex===0
  }
  if(e.target.matches('select') && e.target.closest('label')?.firstChild.textContent==='Property') location.hash=e.target.value==='Text'?'check':'visible'
  if(e.target.id==='reuseOptions') document.querySelector('#optionsBlock').hidden=!e.target.checked
  if(e.target.matches('select') && e.target.closest('label')?.firstChild.textContent==='Group') document.querySelector('#newGroup').hidden=e.target.value!=='New group'
  if(e.target.id==='reuse') {
    const fields=[...document.querySelectorAll('article.stack input:not([type=checkbox])')].map(e=>e.value)
    history.replaceState(null,'',e.target.checked?'#block':'#step')
    render()
    document.querySelectorAll('article.stack input:not([type=checkbox])').forEach((el,i)=>{ if(i<fields.length) el.value=fields[i] })
    document.querySelector('#reuse').focus()
  }
  if(e.target.matches('[data-index]')) {
    const i=Number(e.target.dataset.index)
    if(e.target.checked) checked.add(i)
    else checked.delete(i)
    selection()
  }
})
document.addEventListener('input',e=>{
  if(e.target.matches('.search')) { filterText=e.target.value; selection() }
})
// The mock shows the chosen action after a pick. It never submits the target.
document.addEventListener('mousedown',e=>{
  if(!e.ctrlKey) return
  const target=e.target.dataset.pick
  let next
  if(location.hash==='#recording' && target) next=target
  if(location.hash==='#dashboard' && target==='check') next='visible'
  if(location.hash==='#account' && e.target.matches('select')) next='options'
  if(next) { e.preventDefault(); location.hash=next }
})
document.addEventListener('click',e=>{
  const anchor=e.target.closest('a')
  const picture=e.target.closest('[data-picture]')
  if(picture) showEvidence(picture.dataset.picture)
  if(anchor?.hasAttribute('data-pick-side')) picks[Number(anchor.dataset.pickSide)]=anchor.querySelector('h3').textContent
  if(anchor?.hash==='#verified') headingCheck=location.hash==='#visible'?'The Dashboard heading is visible.':'The heading reads “Dashboard”.'
  if(anchor?.textContent==='Save Step' && document.querySelector('#reuseOptions')) stagedOptions=document.querySelector('#reuseOptions').checked
  if(anchor?.hash==='#oneStep') stagedOptions=false
  if(anchor?.closest('.row') && ['#expanded','#readyExpanded','#missingExpanded'].includes(anchor.hash)) {
    expandedIndex=Number(anchor.closest('.row').querySelector('[data-index]').dataset.index)
    if(location.hash===anchor.hash) render()
  }
  if(anchor?.hash==='#suites' && anchor.textContent==='Save') {
    savedSuite=location.hash==='#suite'?currentSelection():
      Array.from(document.querySelectorAll('[data-member]:checked'),el=>Number(el.dataset.member))
  }
  if(anchor?.hash==='#ready') filterText=''
  if(anchor?.hash==='#projects') { checked.clear(); filterText='' }
  if(e.target.closest('#fold,.return')) document.querySelector('.panel').classList.toggle('folded')
  if(e.target.closest('[href="#next"]') && document.querySelector('#reuse')) stagedLogin=document.querySelector('#reuse').checked
  if(e.target.id==='clear') { checked.clear(); document.querySelectorAll('[data-index]').forEach(e=>{e.checked=false}); selection() }
})
render()
