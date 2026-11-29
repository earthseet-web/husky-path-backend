/* Husky Path planner: conflict fixes with Undo, alternative suggestions, and what-if planning.
   Loaded after backend.js. Nothing here registers for classes: it only edits the planning draft
   (and only when the student clicks an action), or a temporary what-if scenario. */
(() => {
  const X = window.HPX;
  if (!X) return;
  const { esc } = X;
  const DAYN = { M: 'Mon', T: 'Tue', W: 'Wed', Th: 'Thu', F: 'Fri' };
  const dayList = days => {
    const n = days.map(d => DAYN[d]);
    return n.length > 1 ? `${n.slice(0, -1).join(', ')} and ${n[n.length - 1]}` : n[0] || '';
  };
  const clock = m => `${(Math.floor(m / 60) + 11) % 12 + 1}:${String(m % 60).padStart(2, '0')}`;
  const ampm = m => (m < 720 ? 'AM' : 'PM');
  const range = (s, e) => `${clock(s)}–${clock(e)} ${ampm(e)}`;
  const secShort = x => `${x.days.join('')} ${range(x.start, x.end)}`;
  const LABEL = {   // one set of status words used across this feature
    fits: 'Fits your plan', avoids: 'Avoids this conflict', pref: 'Meets your preference',
    verify: 'Prerequisite needs verification', nomatch: 'No matching section found',
    future: 'Future option — prerequisites not yet met'
  };
  const badge = (kind, text) => `<span class="pl-badge pl-${kind}">${esc(text)}</span>`;
  const isReal = code => !!(course(code) && course(code).real);
  const secsOf = code => (course(code)?.sections || []);
  const secBy = (code, letter) => secsOf(code).find(x => x.section === letter);
  const overlapOf = (a, b) => {
    if (!a || !b) return null;
    const days = a.days.filter(d => b.days.includes(d)), s = Math.max(a.start, b.start), e = Math.min(a.end, b.end);
    return days.length && s < e ? { days, s, e } : null;
  };
  const conflictText = (a, sa, b, sb, ov) =>
    `${a} section ${sa.section} conflicts with ${b} section ${sb.section} on ${dayList(ov.days)} from ${range(ov.s, ov.e)}.`;
  const dataNote = () => X.hasSectionTimes() ? `Based on ${X.SECTION_QUARTER} section data and UW catalog rules.`
    : `Section times aren't available for ${studentProfile.quarter} (we only have ${X.SECTION_QUARTER}); this is sequencing advice from UW catalog rules.`;
  const constraintsLine = (noFri = X.noFriday(), limit = Number(studentProfile.credits) || 15) =>
    `<p class="pl-constraints"><b>Your constraints:</b> ~${limit} credits · ${noFri ? 'No Friday classes' : 'Fridays OK'} · target ${esc(studentProfile.quarter)}</p>`;

  /* ---------- conflict and preference checks for any set of {code: section} ---------- */
  // assignment: {code: sectionObject}. Returns issues with exact overlaps and section fixes when one exists.
  function analyze(codes, assignment, noFri) {
    const issues = [];
    const withSec = codes.filter(c => assignment[c]);
    for (let i = 0; i < withSec.length; i++) for (let j = i + 1; j < withSec.length; j++) {
      const a = withSec[i], b = withSec[j], ov = overlapOf(assignment[a], assignment[b]);
      if (!ov) continue;
      const fixes = [];
      for (const [mv, keep] of [[a, b], [b, a]]) {
        const ok = secsOf(mv).filter(x => x.section !== assignment[mv].section
          && withSec.every(o => o === mv || !overlapOf(x, assignment[o])) && !(noFri && x.days.includes('F')));
        if (ok.length) fixes.push({ code: mv, sec: ok[0], keep });
      }
      issues.push({ type: 'conflict', a, b, text: conflictText(a, assignment[a], b, assignment[b], ov), fixes,
        none: fixes.length ? '' : `${LABEL.nomatch} in the ${X.SECTION_QUARTER} data: every section of ${a} and ${b} either overlaps${noFri ? ' or meets on Friday' : ''}. You could remove one course, choose another course, or check MyPlan for current section information.` });
    }
    if (noFri) for (const c of withSec) {
      if (!assignment[c].days.includes('F')) continue;
      const ok = secsOf(c).filter(x => !x.days.includes('F') && withSec.every(o => o === c || !overlapOf(x, assignment[o])));
      issues.push({ type: 'friday', a: c, text: `${c} section ${assignment[c].section} meets on Friday, which doesn't match your “No Friday classes” preference.`,
        fixes: ok.length ? [{ code: c, sec: ok[0] }] : [],
        none: ok.length ? '' : `${LABEL.nomatch} in the ${X.SECTION_QUARTER} data: all listed sections of ${c} meet on Friday, which conflicts with your “No Friday classes” preference. You could relax that preference, choose another course, or check MyPlan for current section information.` });
    }
    return issues;
  }
  const draftAssignment = () => Object.fromEntries(plan.filter(isReal).map(c => [c, course(c).lecture ? secBy(c, course(c).lecture.id) : null]));

  function issuesHTML(issues, actionAttr) {
    return issues.map(it => `<div class="pl-issue ${it.type === 'conflict' ? 'conflict' : 'pref'}" role="alert">
      <b>${it.type === 'conflict' ? '⚠ Time conflict' : '⚠ Preference'}</b><p>${esc(it.text)}</p>
      ${it.fixes.map(f => `<div class="pl-fix"><span>Option: switch ${esc(f.code)} to section ${esc(f.sec.section)}, ${esc(secShort(f.sec))}. ${badge('ok', it.type === 'conflict' ? 'No conflict detected' : LABEL.pref)}</span>
        <button type="button" ${actionAttr}="${esc(f.code)}|${esc(f.sec.section)}">Switch to section ${esc(f.sec.section)}</button></div>`).join('')}
      ${it.none ? `<p class="pl-none">${esc(it.none)}</p><button type="button" class="pl-link" data-alts="${esc(it.a)}">See alternatives for ${esc(it.a)}</button>${it.b ? `<button type="button" class="pl-link" data-alts="${esc(it.b)}">See alternatives for ${esc(it.b)}</button>` : ''}` : ''}
    </div>`).join('');
  }

  /* ---------- Undo for the most recent draft change ---------- */
  let lastChange = null;
  const snapshot = () => ({ plan: [...plan], chosen: { ...X.chosen } });
  function describe(before) {
    const added = plan.filter(c => !before.plan.includes(c)), removed = before.plan.filter(c => !plan.includes(c));
    const moved = plan.filter(c => before.plan.includes(c) && before.chosen[c] && X.chosen[c] && before.chosen[c] !== X.chosen[c]);
    return [...added.map(c => `added ${c}`), ...removed.map(c => `removed ${c}`),
      ...moved.map(c => `${c} section ${before.chosen[c]} → ${X.chosen[c]}`)].join(', ');
  }
  function track(fn) {   // run a draft change, then offer Undo
    const before = snapshot();
    fn();
    const label = describe(before);
    if (label) lastChange = { before, label };
    renderPlan();
    return label;
  }
  // Changes made by buttons from the original UI (Add to plan, ×, Switch section, Clear).
  document.addEventListener('click', e => {
    const t = e.target.closest('[data-add],[data-remove],[data-switch],#clearPlan');
    if (!t) return;
    const before = snapshot();
    setTimeout(() => {
      const label = describe(before);
      if (label) { lastChange = { before, label }; renderPlan(); }
    }, 0);
  }, true);
  function undo() {
    if (!lastChange) return;
    const { before, label } = lastChange;
    plan = [...before.plan];
    Object.keys(X.chosen).forEach(k => delete X.chosen[k]);
    Object.assign(X.chosen, before.chosen);
    plan.filter(isReal).forEach(c => { if (X.chosen[c]) X.setSection(course(c), X.chosen[c]); });
    lastChange = null;
    renderPlan();
    notify(`Undone: ${label}`);
  }
  const undoHTML = () => lastChange
    ? `<div class="pl-undo"><span>Last change: ${esc(lastChange.label)}</span><button type="button" data-undo>Undo</button></div>` : '';

  /* ---------- draft panel and schedule: exact conflicts, fixes, Undo, What if? ---------- */
  function draftIssues() {
    if (!X.hasSectionTimes()) return [];
    return analyze(plan.filter(isReal), draftAssignment(), X.noFriday());
  }
  const prevRenderPlan = renderPlan;
  renderPlan = function () {
    prevRenderPlan();
    const issues = draftIssues();
    const total = plan.reduce((n, code) => n + (course(code)?.credits || 0), 0);
    const ok = plan.length && !issues.length && X.hasSectionTimes() && plan.some(c => course(c)?.lecture)
      ? `<div class="pl-ok">${badge('ok', LABEL.fits)} No time conflicts${X.noFriday() ? ' and no Friday classes' : ''} in your draft.</div>` : '';
    $('planSummary').innerHTML = plan.length
      ? `<div class="plan-total">Draft total <b>${total} credits</b> · target ~${esc(studentProfile.credits)}</div>${issuesHTML(issues, 'data-fix')}${ok}` : '';
    $('planSummary').insertAdjacentHTML('beforeend', undoHTML());
    document.querySelectorAll('#planItems .plan-course').forEach(el => {
      const code = el.querySelector('[data-details]')?.dataset.details;
      if (code && isReal(code) && !el.querySelector('[data-alts]'))
        el.querySelector('.plan-item').insertAdjacentHTML('afterend', `<div class="pl-row-actions"><button type="button" data-alts="${esc(code)}">See alternatives</button><button type="button" data-whatif-try="${esc(code)}">What if?</button></div>`);
    });
  };
  const prevTimetable = renderTimetable;
  renderTimetable = function () {
    prevTimetable();
    const alerts = $('scheduleAlerts');
    alerts.querySelectorAll('.conflict').forEach(el => el.remove());
    alerts.insertAdjacentHTML('afterbegin', issuesHTML(draftIssues(), 'data-fix') + undoHTML());
  };
  // "What if?" next to the plan's Clear button and in the schedule toolbar.
  $('clearPlan').insertAdjacentHTML('beforebegin', '<button type="button" class="pl-whatif-btn" data-whatif>What if?</button>');
  $('scheduleToChat').insertAdjacentHTML('beforebegin', '<button type="button" class="secondary-action" data-whatif>What if? Try a scenario</button>');

  function applyFix(code, letter) {
    const c = course(code); if (!c) return;
    track(() => X.setSection(c, letter));
    const left = draftIssues().filter(i => i.a === code || i.b === code);
    notify(`${code} switched to section ${letter}. ${left.length ? 'Still has an issue: see the plan.' : 'No conflict detected.'}`);
  }

  /* ---------- course data from the backend ---------- */
  async function ensureCourse(code) {
    if (isReal(code)) return course(code);
    const r = await fetch(`${X.API}/courses/${encodeURIComponent(code)}`);
    if (!r.ok) throw new Error(`${code} is not in our ECE course data.`);
    const d = await r.json();
    X.upsert({ code: d.code, title: d.title, credits: d.credits === d.credits_max ? d.credits : `${d.credits}-${d.credits_max}`,
      reqLabel: d.requirement, reason: '', description: d.description, prereq_text: d.prereq_text, url: d.url,
      offered: d.offered, sections: d.sections });
    return course(code);
  }
  const post = (path, body) => fetch(`${X.API}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ profile: X.profilePayload(), ...body }) }).then(r => { if (!r.ok) throw new Error(); return r.json(); });
  const prereqBadge = o => o.prereq === 'future' ? badge('future', LABEL.future)
    : o.prereq === 'needs_verification' ? badge('verify', LABEL.verify) : badge('ok', 'Prerequisites met (based on what you entered)');
  const prereqDetail = o => [
    o.prereq === 'future' && o.missing.length ? `Missing: ${o.missing.join('; ')}` : '',
    o.grade_check?.length ? o.grade_check.map(g => `${g.code} needs ${g.min_grade} or higher (${g.why})`).join('; ') : '',
    o.recommended_prep?.length ? `Recommended preparation (not required): ${o.recommended_prep.join(', ')}` : ''
  ].filter(Boolean).map(t => `<small class="pl-detail">${esc(t)}</small>`).join('');

  /* ---------- Alternatives pop-up ---------- */
  async function openAlternatives(code) {
    openModal(`<span class="eyebrow">ALTERNATIVES</span><h2 id="modalTitle">Finding alternatives for ${esc(code)}…</h2>`, true);
    let d;
    try { await ensureCourse(code); d = await post('/alternatives', { code, plan }); }
    catch { $('modalBody').innerHTML = `<span class="eyebrow">ALTERNATIVES</span><h2 id="modalTitle">Couldn't load alternatives</h2><p class="detail-text">The Husky Path backend isn't reachable right now. Try again in a moment.</p>`; return; }
    const inPlan = plan.includes(code), noFri = X.noFriday(), times = X.hasSectionTimes();
    const assign = draftAssignment();
    const others = plan.filter(c => c !== code && assign[c]);
    const clashWith = sec => others.filter(o => overlapOf(sec, assign[o]));
    // 1. Equivalent sections of the same course
    const current = inPlan ? course(code)?.lecture?.id : null;
    const secRows = !times ? `<p class="pl-none">${esc(dataNote())}</p>`
      : !d.course.sections.length ? `<p class="pl-none">${LABEL.nomatch}: ${esc(code)} has no ${X.SECTION_QUARTER} section in our data. Check MyPlan.</p>`
      : d.course.sections.map(sec => {
        const clash = clashWith(sec), fri = sec.days.includes('F');
        const tags = [clash.length ? badge('bad', `Conflicts with ${clash.join(', ')}`) : badge('ok', others.length ? LABEL.avoids : LABEL.fits),
          noFri ? (fri ? badge('bad', 'Meets Friday') : badge('ok', LABEL.pref)) : ''].join(' ');
        const act = sec.section === current ? '<span class="pl-current">Current section</span>'
          : inPlan ? `<button type="button" data-fix="${esc(code)}|${esc(sec.section)}">Switch to section ${esc(sec.section)}</button>`
          : `<button type="button" data-addsec="${esc(code)}|${esc(sec.section)}">Add with section ${esc(sec.section)}</button>`;
        return `<li><div><b>Section ${esc(sec.section)}</b> · ${esc(secShort(sec))} · ${esc(sec.instructor)} · SLN ${esc(sec.sln)}<div>${tags}</div></div>${act}</li>`;
      }).join('');
    const noSecFits = times && d.course.sections.length && d.course.sections.every(sec => clashWith(sec).length || (noFri && sec.days.includes('F')));
    // 2. Courses that meet the same requirement (ECE "or" rules only)
    const altCards = d.alternatives.map(a => {
      let fit = '';
      if (a.prereq !== 'future') {
        if (!times) fit = badge('info', `No ${studentProfile.quarter} section times`);
        else if (!a.sections.length) fit = badge('bad', `${LABEL.nomatch} (no ${X.SECTION_QUARTER} section in our data)`);
        else {
          const good = a.sections.find(sec => !clashWith(sec).length && !(noFri && sec.days.includes('F')));
          fit = good ? `${badge('ok', others.length ? LABEL.avoids : LABEL.fits)}${noFri ? ' ' + badge('ok', LABEL.pref) : ''} <small class="pl-detail">Section ${esc(good.section)}: ${esc(secShort(good))}</small>`
            : badge('bad', `${LABEL.nomatch}: every section ${noFri ? 'conflicts or meets Friday' : 'conflicts with your plan'}`);
        }
      }
      const actions = a.prereq === 'future' ? '<small class="pl-detail">Shown for future planning only.</small>'
        : `${inPlan ? `<button type="button" data-alt-replace="${esc(code)}|${esc(a.code)}">Replace ${esc(code)} with ${esc(a.code)}</button><button type="button" class="secondary-action" data-alt-add="${esc(a.code)}">Add as well (keeps ${esc(code)})</button>`
          : `<button type="button" data-alt-add="${esc(a.code)}">Add to plan</button>`}<button type="button" class="pl-link" data-whatif-swap="${esc(code)}|${esc(a.code)}">Try in a what-if plan</button>`;
      return `<article class="pl-alt"><div class="pl-alt-head"><b>${esc(a.code)} · ${esc(a.title)}</b><span>${esc(a.credits)} credits</span></div>
        <div class="pl-kind">${a.kind === 'future' ? 'Future option' : 'Requirement alternative'} · counts toward ${esc(a.requirement)}</div>
        <div>${prereqBadge(a)} ${fit}</div>${prereqDetail(a)}
        <p class="pl-why">Why: the UW ECE requirement lists ${esc(a.code)} as an “or” option for this requirement, so it can count instead of ${esc(code)}.</p>
        <div class="pl-actions">${actions}</div></article>`;
    }).join('');
    const offered = course(code)?.offered;
    $('modalBody').innerHTML = `<span class="eyebrow">ALTERNATIVES · ${esc(d.course.requirement)}</span>
      <h2 id="modalTitle">Alternatives for ${esc(code)} · ${esc(d.course.title)}</h2>${constraintsLine()}
      <div class="pl-self">${prereqBadge(d.course)} ${inPlan ? badge('info', 'In your draft') : badge('info', 'Not in your draft')}${prereqDetail(d.course)}</div>
      <h3 class="pl-h">Other sections of ${esc(code)} <small>Equivalent section · same course</small></h3><ul class="pl-secs">${secRows}</ul>
      ${noSecFits ? `<p class="pl-none">${LABEL.nomatch} for ${esc(code)} that ${noFri ? 'avoids Friday and ' : ''}fits your other courses. The limiting constraint is ${noFri && d.course.sections.every(s => s.days.includes('F')) ? 'your “No Friday classes” preference' : 'the times of ' + esc(others.join(', '))}.</p>` : ''}
      <h3 class="pl-h">Courses that meet the same requirement <small>Requirement alternative · from UW ECE “or” rules</small></h3>
      ${altCards || `<p class="pl-none">No other course meets this requirement in our data${d.requirements.length ? '' : ` (${esc(code)} isn't a listed ECE requirement)`}. Other courses are not substitutes unless the requirement rules list them.</p>`}
      <h3 class="pl-h">Sequencing suggestion <small>Later quarter</small></h3>
      <p class="detail-text">You could take ${esc(code)} in a later quarter instead${offered ? `; it is usually offered ${esc(quartersText(offered))} (catalog pattern, not confirmed)` : ''}. Check prerequisites that depend on it before moving it.</p>
      <p class="disclaimer">${esc(dataNote())} Nothing here registers you for a class; it only changes your planning draft when you choose an action.</p>`;
  }
  const quartersText = code => (code || '').match(/Sp|A|W|S/g)?.map(q => ({ A: 'Autumn', W: 'Winter', Sp: 'Spring', S: 'Summer' })[q]).join(', ') || '';

  async function addAlt(code, letter) {
    await ensureCourse(code);
    const label = track(() => {
      if (!plan.includes(code)) plan = [...plan, code];
      if (letter) X.setSection(course(code), letter); else X.autoPick(course(code));
    });
    closeModal();
    notify(label ? `Planning draft: ${label}. Not registered.` : `${code} is already in your draft.`);
  }
  async function replaceAlt(orig, alt) {
    await ensureCourse(alt);
    const label = track(() => { plan = plan.map(c => (c === orig ? alt : c)).filter((c, i, a) => a.indexOf(c) === i); X.autoPick(course(alt)); });
    closeModal();
    notify(`Planning draft: ${label}. Not registered.`);
  }

  /* ---------- What-if scenario ---------- */
  let scen = null;   // { base: snapshot of the draft, plan: [], chosen: {}, noFri, limit }
  const panel = document.createElement('div');
  panel.id = 'whatifPanel'; panel.className = 'pl-panel hidden';
  panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-modal', 'true'); panel.setAttribute('aria-labelledby', 'whatifTitle');
  document.body.appendChild(panel);
  let allCodes = [];
  fetch(`${X.API}/courses`).then(r => r.json()).then(d => { allCodes = (d.courses || []).map(c => `${c.code} · ${c.title}`); }).catch(() => {});

  const sameDraft = a => a && a.plan.join() === plan.join() && plan.every(c => a.chosen[c] === X.chosen[c]);
  function newScenario() {
    const base = snapshot();
    scen = { base, plan: [...base.plan], chosen: { ...base.chosen }, noFri: X.noFriday(), limit: Number(studentProfile.credits) || 15, stale: false };
  }
  function scenAssignment() {
    if (!X.hasSectionTimes()) return {};
    return Object.fromEntries(scen.plan.filter(isReal).map(c => [c, secBy(c, scen.chosen[c]) || null]));
  }
  function scenPick(code) {   // choose a section for the scenario: no overlap, honour the scenario's Friday rule
    const secs = secsOf(code); if (!secs.length) return;
    const assign = scenAssignment();
    const order = [...secs].sort((a, b) => (scen.noFri && a.days.includes('F')) - (scen.noFri && b.days.includes('F')));
    const good = order.find(x => Object.entries(assign).every(([o, s]) => o === code || !overlapOf(x, s))) || order[0];
    scen.chosen[code] = good.section;
  }
  function openWhatIf() {
    if (!scen) newScenario();
    else scen.stale = !sameDraft(scen.base);
    panel.classList.remove('hidden');
    document.body.classList.add('pl-panel-open');
    renderWhatIf();
    panel.querySelector('#whatifTitle')?.focus();
  }
  function closeWhatIf() { panel.classList.add('hidden'); document.body.classList.remove('pl-panel-open'); }

  const credits = codes => codes.reduce((n, c) => n + (course(c)?.credits || 0), 0);
  let compareSeq = 0;
  function renderWhatIf(confirming = false) {
    const times = X.hasSectionTimes();
    const draftList = scen.base.plan, assign = scenAssignment();
    const removed = draftList.filter(c => !scen.plan.includes(c)), added = scen.plan.filter(c => !draftList.includes(c));
    const moved = scen.plan.filter(c => draftList.includes(c) && times && scen.base.chosen[c] && scen.chosen[c] && scen.base.chosen[c] !== scen.chosen[c]);
    const issues = times ? analyze(scen.plan.filter(isReal), assign, scen.noFri) : [];
    const total = credits(scen.plan), before = credits(draftList);
    const row = (c, sec, editable) => {
      const co = course(c);
      const secTxt = !times ? `No ${esc(studentProfile.quarter)} section times` : sec ? `Section ${esc(sec.section)} · ${esc(secShort(sec))}` : `No ${X.SECTION_QUARTER} section in our data`;
      const select = editable && times && secsOf(c).length > 1
        ? `<select aria-label="Section for ${esc(c)}" data-scen-sec="${esc(c)}">${secsOf(c).map(x => `<option value="${esc(x.section)}" ${x.section === scen.chosen[c] ? 'selected' : ''}>Section ${esc(x.section)} · ${esc(secShort(x))}</option>`).join('')}</select>` : `<small>${secTxt}</small>`;
      return `<li><div><b>${esc(c)}</b> <span>${esc(co?.title || '')}</span> <em>${esc(co?.creditsText || co?.credits || '?')} cr</em></div>${select}${editable ? `<button type="button" class="pl-x" data-scen-remove="${esc(c)}" aria-label="Remove ${esc(c)} from scenario">×</button>` : ''}</li>`;
    };
    const draftAssign = Object.fromEntries(draftList.filter(isReal).map(c => [c, times ? secBy(c, scen.base.chosen[c]) : null]));
    const changes = [...removed.map(c => `Remove ${c}`), ...added.map(c => `Add ${c}`),
      ...moved.map(c => `Move ${c} from section ${scen.base.chosen[c]} to section ${scen.chosen[c]}`)];
    panel.innerHTML = `<div class="pl-panel-inner">
      <div class="pl-panel-head"><div><span class="eyebrow">WHAT-IF SCENARIO · NOT YOUR SAVED PLAN</span>
        <h2 id="whatifTitle" tabindex="-1">Try a plan without changing your draft</h2>
        <p class="pl-temp">Scenarios are temporary: they are cleared when you refresh the page. Nothing is registered.</p></div>
        <button type="button" class="close" data-scen-close aria-label="Close what-if scenario">×</button></div>
      ${scen.stale ? `<div class="pl-stale" role="status"><b>Your draft changed after this scenario started.</b> <button type="button" data-scen-refresh>Refresh from current draft</button><button type="button" class="secondary-action" data-scen-keep>Keep the earlier snapshot</button></div>` : ''}
      <div class="pl-scen-constraints"><b>Scenario constraints</b>
        <label><input type="checkbox" data-scen-nofri ${scen.noFri ? 'checked' : ''}> No Friday classes</label>
        <label>Credit limit <input type="number" min="1" max="25" value="${scen.limit}" data-scen-limit></label>
        <small>Your saved preferences: ~${esc(studentProfile.credits)} credits · ${X.noFriday() ? 'No Friday classes' : 'Fridays OK'} · ${esc(studentProfile.quarter)}. Changing these here only affects the scenario.</small></div>
      <div class="pl-cols">
        <section><h3>Current draft <small>${before} credits</small></h3><ul class="pl-list">${draftList.length ? draftList.map(c => row(c, draftAssign[c], false)).join('') : '<li class="pl-empty">Your draft is empty.</li>'}</ul></section>
        <section class="pl-scen"><h3>What-if scenario <small>${total} credits</small></h3><ul class="pl-list">${scen.plan.length ? scen.plan.map(c => row(c, assign[c], true)).join('') : '<li class="pl-empty">No courses in this scenario yet.</li>'}</ul>
          <form class="pl-add" data-scen-add-form><label for="scenAdd">Add a course to the scenario</label><div><input id="scenAdd" list="scenCodes" placeholder="e.g. CSE 122" autocomplete="off"><datalist id="scenCodes">${allCodes.map(c => `<option value="${esc(c)}">`).join('')}</datalist><button type="submit">Add</button></div><small class="pl-add-msg" role="status"></small></form></section>
      </div>
      <section class="pl-summary"><h3>Scenario changes</h3><ul>
        ${changes.length ? changes.map(t => `<li>${esc(t)}</li>`).join('') : '<li>No changes from your current draft yet.</li>'}
        <li>Credits change from ${before} to ${total} ${total > scen.limit ? badge('bad', `Over your ${scen.limit}-credit limit`) : badge('ok', `Within your ${scen.limit}-credit limit`)}</li>
        ${!times ? `<li>${esc(dataNote())}</li>` : issues.length ? '' : `<li>${badge('ok', 'No schedule conflicts detected')}${scen.noFri ? ' ' + badge('ok', LABEL.pref) : ''}</li>`}
        <li class="pl-req-loading" id="scenReq">Checking ECE requirements and prerequisites…</li></ul>
        ${issuesHTML(issues, 'data-scen-fix')}
        <p class="disclaimer">${esc(dataNote())} Requirement changes compare the two plans using UW ECE requirement groups; a course only counts for the group the rules list it in.</p></section>
      ${confirming ? `<div class="pl-confirm" role="alertdialog" aria-labelledby="confirmTitle"><b id="confirmTitle">Apply this scenario to your draft?</b>
          <p>This replaces your current draft with the scenario: ${esc(changes.join('; ') || 'no course changes')}. Credits ${before} → ${total}. You can undo it afterwards. Nothing is registered.</p>
          <button type="button" class="primary" data-scen-apply-yes>Yes, apply to draft</button><button type="button" class="secondary-action" data-scen-apply-no>Cancel</button></div>`
        : `<div class="pl-panel-actions"><button type="button" class="secondary-action" data-scen-reset>Start over</button><button type="button" class="secondary-action" data-scen-close>Keep editing later</button><button type="button" class="primary" data-scen-apply ${changes.length ? '' : 'disabled'}>Apply scenario to draft</button></div>`}
    </div>`;
    const seq = ++compareSeq;
    post('/compare', { draft: draftList, scenario: scen.plan }).then(r => {
      if (seq !== compareSeq || !$('scenReq')) return;
      const grp = g => (/^ECE/.test(g) ? g : `ECE ${g}`);
      const req = r.requirement_changes.map(ch => ch.change === 'advanced'
        ? `<li>${esc(grp(ch.group))} · ${esc(ch.label)}: ${badge('ok', 'advanced')} by ${esc(ch.by.join(', '))}</li>`
        : `<li>${esc(grp(ch.group))} · ${esc(ch.label)}: ${badge('bad', 'no longer advanced')} still needs ${esc(ch.label)}</li>`).join('');
      const pre = r.scenario.courses.filter(c => !c.already_taken).map(c => `<li>${esc(c.code)}: ${prereqBadge(c)}${prereqDetail(c)}</li>`).join('');
      const taken = r.scenario.courses.filter(c => c.already_taken).map(c => `<li>${esc(c.code)}: ${badge('bad', 'Already completed or in progress')}</li>`).join('');
      $('scenReq').outerHTML = (req || '<li>Requirement progress: same as your current draft.</li>') + pre + taken;
    }).catch(() => { if ($('scenReq')) $('scenReq').textContent = 'Requirement check unavailable (backend not reachable).'; });
  }

  async function scenAdd(raw) {
    const code = (raw || '').split('·')[0].trim().toUpperCase().replace(/\s+/g, ' ');
    const msg = panel.querySelector('.pl-add-msg');
    if (!code) return;
    try { await ensureCourse(code); }
    catch (e) { if (msg) msg.textContent = e.message; return; }
    if (!scen.plan.includes(code)) { scen.plan.push(code); scenPick(code); }
    renderWhatIf();
  }

  /* ---------- clicks ---------- */
  document.addEventListener('click', e => {
    const t = e.target.closest('button'); if (!t) return;
    const d = t.dataset;
    if ('undo' in d) undo();
    else if (d.fix) { const [c, s] = d.fix.split('|'); applyFix(c, s); if (!$('modal').classList.contains('hidden')) closeModal(); }
    else if (d.alts) openAlternatives(d.alts);
    else if (d.addsec) { const [c, s] = d.addsec.split('|'); addAlt(c, s); }
    else if (d.altAdd) addAlt(d.altAdd);
    else if (d.altReplace) { const [o, a] = d.altReplace.split('|'); replaceAlt(o, a); }
    else if ('whatif' in d) openWhatIf();
    else if (d.whatifTry) { if (!$('modal').classList.contains('hidden')) closeModal(); openWhatIf(); }
    else if (d.whatifSwap) {
      const [o, a] = d.whatifSwap.split('|');
      closeModal();
      if (!scen || !sameDraft(scen.base)) newScenario();
      ensureCourse(a).then(() => {
        scen.plan = scen.plan.includes(o) ? scen.plan.map(c => (c === o ? a : c)) : [...scen.plan, a];
        scen.plan = scen.plan.filter((c, i, arr) => arr.indexOf(c) === i);
        scenPick(a); openWhatIf();
      });
    }
    else if ('scenClose' in d) closeWhatIf();
    else if ('scenRemove' in d) { scen.plan = scen.plan.filter(c => c !== d.scenRemove); renderWhatIf(); }
    else if (d.scenFix) { const [c, s] = d.scenFix.split('|'); scen.chosen[c] = s; renderWhatIf(); }
    else if ('scenReset' in d) { newScenario(); renderWhatIf(); notify('Scenario reset to your current draft'); }
    else if ('scenRefresh' in d) { newScenario(); renderWhatIf(); }
    else if ('scenKeep' in d) { scen.stale = false; scen.base = snapshot(); renderWhatIf(); }   // keep the scenario, compare it with today's draft
    else if ('scenApply' in d) renderWhatIf(true);
    else if ('scenApplyNo' in d) renderWhatIf();
    else if ('scenApplyYes' in d) {
      const label = track(() => {
        plan = [...scen.plan];
        scen.plan.filter(isReal).forEach(c => { if (scen.chosen[c] && X.hasSectionTimes()) X.setSection(course(c), scen.chosen[c]); });
      });
      scen = null;
      closeWhatIf();
      notify(label ? `Scenario applied to your draft (${label}). Undo is in the plan panel. Nothing is registered.` : 'Your draft already matched the scenario.');
    }
  });
  panel.addEventListener('change', e => {
    const t = e.target;
    if (t.dataset.scenSec) { scen.chosen[t.dataset.scenSec] = t.value; renderWhatIf(); }
    else if ('scenNofri' in t.dataset) { scen.noFri = t.checked; renderWhatIf(); }
    else if ('scenLimit' in t.dataset) { scen.limit = Math.max(1, Math.min(25, Number(t.value) || 15)); renderWhatIf(); }
  });
  panel.addEventListener('submit', e => {
    if (!e.target.matches('[data-scen-add-form]')) return;
    e.preventDefault(); scenAdd(panel.querySelector('#scenAdd').value);
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !panel.classList.contains('hidden') && $('modal').classList.contains('hidden')) closeWhatIf();
  });

  // "See alternatives" on real course cards in the chat.
  const prevCard = cardHTML;
  cardHTML = function (card) {
    const html = prevCard(card);
    return isReal(card.code) ? html.replace(/(<button data-details="[^"]*">View details<\/button>)/, `$1<button data-alts="${esc(card.code)}">See alternatives</button>`) : html;
  };
  renderPlan();
})();
