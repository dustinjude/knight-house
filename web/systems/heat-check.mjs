// Playable timed nerve/bluff/dare Heat Check encounter wired directly to /api/react.
// Strictly uses h(), textContent, and replaceChildren.

import { h, avatar, personOf, moodEmoji } from './ui-kit.mjs';

const MODES = {
  bluff: {
    id: 'bluff',
    tab: '🚔 Porch Bluff',
    kicker: 'COUNTY NOISE CALL · 3+ STARS',
    title: 'Stall the Deputy at the Front Door',
    desc: 'Flashlights just swept the front bay window. Lock the needle in the green or gold sweet spot to keep it cool—slip into the red and a formal complaint hits the house.',
    goodAction: { type: 'covered_for', label: 'Covered for the house' },
    critAction: { type: 'cleaned_up', label: 'Flawless de-escalation' },
    badAction: { type: 'noise_complaint', label: 'Citation & noise complaint' },
  },
  dare: {
    id: 'dare',
    tab: '🌊 Roof & Pool Stunt',
    kicker: 'HIGH-STAKES DARE · CROWD WATCHING',
    title: 'Send It Clean off the Balcony Rail',
    desc: 'Thirty phone lights are pointed straight at you. Hit green or gold for instant Knight House legend status—miss the window and you take a hard crash.',
    goodAction: { type: 'jumped_in_pool', label: 'Clean cannonball' },
    critAction: { type: 'started_chant', label: 'Stole the whole night' },
    badAction: { type: 'climbed_on_roof', label: 'Scraped off the shingles' },
  },
  leak: {
    id: 'leak',
    tab: '📱 Receipt Interception',
    kicker: 'BURNER THREAD ALERT · DRAMA SPIKE',
    title: 'Contain the Leaked Clip Before Upload',
    desc: 'Someone has an out-of-context kitchen clip ready for campus stories. Nail the timing to squash it quietly—blow it and the receipt floods every chat.',
    goodAction: { type: 'defended', label: 'Squashed before upload' },
    critAction: { type: 'covered_for', label: 'Turned the room loyal' },
    badAction: { type: 'posted_embarrassing', label: 'Clip hit campus stories' },
  },
};

function defaultModeFor(view) {
  const heat = Number(view?.world?.houseHeat ?? 0);
  const drama = Number(view?.world?.drama ?? 0);
  if (heat >= 40) return 'bluff';
  if (drama >= 45) return 'leak';
  return 'dare';
}

function pickTargetId(view, modeId) {
  const playerId = view?.player?.id;
  const cast = (view?.cast ?? []).filter((c) => !c.isPlayer && !c.isPet);
  if (!cast.length) return null;
  if (modeId === 'bluff') {
    const k = cast.find((c) => c.id === 'kelsey');
    if (k) return k.id;
  }
  const presentIds = new Set(view?.scenario?.present ?? []);
  const present = cast.filter((c) => presentIds.has(c.id));
  const pool = present.length ? present : cast;
  if (modeId === 'leak') {
    pool.sort((a, b) => (b.rel?.tension ?? 0) - (a.rel?.tension ?? 0));
  } else {
    pool.sort((a, b) => (b.rel?.trust ?? 0) - (a.rel?.trust ?? 0));
  }
  return pool[0]?.id ?? cast.find((c) => c.id !== playerId)?.id ?? null;
}

export function openHeatCheck({ client, getView, onComplete, onClose, postTo3d, toast, mode } = {}) {
  const initialView = getView?.() ?? client?.view ?? null;
  let activeMode = mode && MODES[mode] ? mode : defaultModeFor(initialView);
  let phase = 'ready'; // 'ready' | 'resolving' | 'done'
  let pos = 18;
  let dir = 1;
  let lastTs = 0;
  let rafId = null;

  const targetId = () => pickTargetId(getView?.() ?? client?.view ?? initialView, activeMode);

  const kickerEl = h('div', { class: 'kh-hc-kicker' });
  const titleEl = h('h2', { class: 'kh-hc-title' });
  const descEl = h('p', { class: 'kh-hc-desc' });
  const targetRow = h('div', { class: 'kh-hc-target' });
  const needleEl = h('div', { class: 'kh-hc-needle' });
  const barWrap = h('div', { class: 'kh-hc-bar', attrs: { role: 'meter', 'aria-label': 'Nerve meter', 'aria-valuemin': '0', 'aria-valuemax': '100' } },
    h('div', { class: 'kh-hc-zone kh-hc-red-l' }),
    h('div', { class: 'kh-hc-zone kh-hc-green' }),
    h('div', { class: 'kh-hc-zone kh-hc-gold' }),
    h('div', { class: 'kh-hc-zone kh-hc-red-r' }),
    needleEl);
  const hintEl = h('div', { class: 'kh-hc-hint' }, 'Press Space or click Lock In inside Green (34–66) or Gold Critical (45–55)');
  const resultBox = h('div', { class: 'kh-hc-result', hidden: true });

  const lockBtn = h('button', {
    class: 'ks-btn ks-btn-primary kh-hc-lock',
    type: 'button',
    data: { action: 'lock-heat-check' },
    on: { click: () => triggerLock() },
  }, '⚡ LOCK IN');
  const doneBtn = h('button', {
    class: 'ks-btn ks-btn-small ks-btn-ghost',
    type: 'button',
    data: { action: 'close-heat-check' },
    on: { click: () => close() },
  }, 'Cancel');

  const tabBtns = Object.values(MODES).map((m) => h('button', {
    class: ['ks-cam-pill', m.id === activeMode ? 'is-on' : ''],
    type: 'button',
    data: { hcMode: m.id },
    on: {
      click: () => {
        if (phase !== 'ready') return;
        activeMode = m.id;
        renderMode();
      },
    },
  }, m.tab));

  function renderMode() {
    const m = MODES[activeMode];
    kickerEl.textContent = m.kicker;
    titleEl.textContent = m.title;
    descEl.textContent = m.desc;
    for (const btn of tabBtns) {
      btn.classList.toggle('is-on', btn.dataset.hcMode === activeMode);
      btn.disabled = phase !== 'ready';
    }
    const v = getView?.() ?? client?.view ?? initialView;
    const tid = targetId();
    if (tid && v) {
      const p = personOf(v, tid);
      targetRow.replaceChildren(
        avatar(p, { size: 28 }),
        h('span', null, 'Key witness: ', h('b', null, p.displayName ?? p.name ?? tid)));
    } else {
      targetRow.replaceChildren();
    }
  }

  function speedFor(v) {
    const stars = Math.min(5, Math.floor(Number(v?.world?.houseHeat ?? 0) / 18));
    return 115 + stars * 16; // % per second sweep
  }

  function stepAnim(ts) {
    if (phase !== 'ready') return;
    if (!lastTs) lastTs = ts;
    const dt = Math.min(0.05, (ts - lastTs) / 1000);
    lastTs = ts;
    const spd = speedFor(getView?.() ?? client?.view ?? initialView);
    pos += dir * spd * dt;
    if (pos >= 98) { pos = 98; dir = -1; }
    else if (pos <= 2) { pos = 2; dir = 1; }
    needleEl.style.left = `${pos.toFixed(1)}%`;
    barWrap.setAttribute('aria-valuenow', String(Math.round(pos)));
    rafId = requestAnimationFrame(stepAnim);
  }

  async function triggerLock() {
    if (phase !== 'ready') return;
    phase = 'resolving';
    if (rafId != null) cancelAnimationFrame(rafId);
    lockBtn.disabled = true;
    lockBtn.textContent = 'Resolving…';
    for (const btn of tabBtns) btn.disabled = true;

    const stoppedAt = Math.round(pos);
    const tier = (stoppedAt >= 45 && stoppedAt <= 55) ? 'crit'
      : (stoppedAt >= 34 && stoppedAt <= 66) ? 'good' : 'bad';
    const modeDef = MODES[activeMode];
    const picked = tier === 'crit' ? modeDef.critAction : tier === 'good' ? modeDef.goodAction : modeDef.badAction;

    const v = getView?.() ?? client?.view ?? initialView;
    const actorId = v?.player?.id;
    const tid = pickTargetId(v, activeMode);

    let reaction = null;
    if (client && actorId) {
      try {
        const res = await client.react({
          type: picked.type,
          actorId,
          ...(tid ? { targetId: tid } : {}),
        });
        reaction = res?.reaction ?? (res?.outputs ?? []).find((o) => o?.type === 'reaction' && o.reaction)?.reaction ?? null;
      } catch (err) {
        toast?.(err?.message ?? 'Could not record Heat Check.');
      }
    }

    phase = 'done';
    const won = tier !== 'bad';
    const outcomeBadge = tier === 'crit' ? 'GOLD CRITICAL · CLUTCH'
      : tier === 'good' ? 'CLEAN PASS · HELD YOUR NERVE' : 'BUSTED · HEAT SPIKED';

    const latest = getView?.() ?? client?.view ?? v;
    const sp = reaction?.speakerId ? personOf(latest, reaction.speakerId) : null;
    const chips = [];
    const addDelta = (lbl, n, upGood = true) => {
      if (!n) return;
      chips.push(h('span', { class: ['ks-react-chip', (n > 0) === upGood ? 'is-good' : 'is-bad'] }, `${lbl} ${n > 0 ? `+${n}` : n}`));
    };
    if (reaction) {
      addDelta('Trust', reaction.trustDelta, true);
      addDelta('Energy', reaction.partyEnergyDelta, true);
      addDelta('Heat', reaction.houseHeatDelta, false);
      addDelta('Drama', reaction.dramaDelta, false);
      addDelta('Rep', reaction.campusRepDelta, true);
    }

    resultBox.hidden = false;
    resultBox.className = `kh-hc-result ${won ? 'is-win' : 'is-bust'}`;
    resultBox.replaceChildren(
      h('div', { class: 'kh-hc-res-head' },
        h('strong', null, outcomeBadge),
        h('span', null, `${stoppedAt}% · ${picked.label}`)),
      reaction?.dialogue ? h('div', { class: 'kh-hc-res-quote' },
        sp ? avatar(sp, { size: 22 }) : null,
        h('span', null, `${sp?.displayName ?? 'Crew'}: “${reaction.dialogue}”${reaction.newMood ? ` ${moodEmoji(reaction.newMood)}` : ''}`)) : null,
      chips.length ? h('div', { class: 'ks-react-deltas' }, chips) : null);

    hintEl.textContent = won ? 'Live Director state updated & synced with 3D world.' : 'Watch your Wanted stars before the next call.';
    lockBtn.hidden = true;
    doneBtn.className = 'ks-btn ks-btn-primary';
    doneBtn.textContent = 'Done';
    doneBtn.focus({ preventScroll: true });

    try {
      postTo3d?.({ khDirector: 'heat_check_result', mode: activeMode, outcome: won ? 'win' : 'bust', tier });
    } catch {}
    try {
      onComplete?.({ mode: activeMode, outcome: won ? 'win' : 'bust', tier, reaction });
    } catch {}
  }

  function onKey(e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    } else if ((e.key === ' ' || e.key === 'Enter') && phase === 'ready') {
      e.preventDefault();
      triggerLock();
    }
  }

  function close() {
    if (rafId != null) cancelAnimationFrame(rafId);
    document.removeEventListener('keydown', onKey, true);
    modal.remove();
    onClose?.();
  }

  const modal = h('div', {
    class: 'kh-hc-modal',
    attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Heat Check' },
    on: { click: (ev) => { if (ev.target === modal) close(); } },
  }, h('div', { class: 'kh-hc-card' },
    h('div', { class: 'kh-hc-top' },
      h('div', null, kickerEl, titleEl),
      h('button', { class: 'ks-social-close', type: 'button', attrs: { 'aria-label': 'Close Heat Check' }, on: { click: () => close() } }, '✕')),
    h('div', { class: 'kh-hc-tabs' }, tabBtns),
    descEl,
    targetRow,
    barWrap,
    hintEl,
    resultBox,
    h('div', { class: 'kh-hc-actions' }, doneBtn, lockBtn)));

  renderMode();
  document.body.append(modal);
  document.addEventListener('keydown', onKey, true);
  rafId = requestAnimationFrame(stepAnim);
  return { el: modal, close };
}
